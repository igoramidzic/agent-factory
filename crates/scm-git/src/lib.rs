//! Source control as plain git: no hosting API, no token, no pull requests.
//!
//! The Rust port of `packages/scm-git`. It behaves the same way and the same tests
//! cover it; the worker keeps using the TypeScript adapter until it moves too.
//!
//! Everything goes through the `git` on the machine the worker runs on, with that
//! machine's own credentials (an SSH key, a credential helper). Each repository gets
//! a bare mirror in the factory's data directory:
//!
//!  - reading: the mirror fetches the remote's branches; a sandbox clones from a
//!    bundle of the mirror, so it needs neither a route to the remote nor a
//!    credential for it;
//!  - publishing: the change arrives as file contents, becomes a commit in the
//!    mirror (built in a scratch index, never a checkout) and is pushed from there.
//!
//! The task ends with the branch. If the remote answers the push with a link for
//! opening a merge request (GitLab does), it is passed along.

use std::collections::{BTreeSet, HashMap};
use std::fmt;
use std::fs;
use std::io::{Read, Write};
use std::path::{Component, Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use sha2::{Digest, Sha256};

/// What every failing operation returns: a message meant for a person.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ScmError(pub String);

impl fmt::Display for ScmError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for ScmError {}

pub type Result<T> = std::result::Result<T, ScmError>;

fn err<T>(message: impl Into<String>) -> Result<T> {
    Err(ScmError(message.into()))
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GitIdentity {
    pub name: String,
    pub email: String,
}

/// A machine's git identity, as far as it is configured.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct PartialIdentity {
    pub name: Option<String>,
    pub email: Option<String>,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum Mode {
    #[default]
    ReadWrite,
    ReadOnly,
}

#[derive(Debug, Clone, Default)]
pub struct GitScmOptions {
    /// Where the mirrors live: `<data_dir>/repos`.
    pub data_dir: PathBuf,
    /// Turns a catalog slug into a remote URL: `{slug}` is replaced, as in
    /// `git@gitlab.example.com:{slug}.git`. A slug that is already a URL or a path
    /// is used as it is.
    pub url_template: Option<String>,
    pub mode: Mode,
    /// Who the pushed commits are by. Default: this machine's git identity.
    pub author: PartialIdentity,
    /// Relative path slugs are resolved against this. Default: the working directory.
    pub base_dir: Option<PathBuf>,
    /// The git binary. Default `git`.
    pub git: Option<String>,
    /// A fetch is reused for this long instead of repeated. Default 30 s.
    pub fetch_ttl: Option<Duration>,
    /// Extra environment for every git command on a mirror: how a hosting adapter
    /// passes a token (as `GIT_CONFIG_*`), so it is never written to the mirror's
    /// configuration or shown in a command line.
    pub env: Vec<(String, String)>,
    /// Sent with every push as `--push-option`.
    pub push_options: Vec<String>,
    /// The adapter's id. Default `git`.
    pub id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RepoInfo {
    pub default_branch: String,
    pub is_private: bool,
    pub description: String,
}

/// Read-only access for a single clone. Plain git needs no headers; the
/// repository itself comes from [`GitScm::bundle`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CloneAccess {
    pub url: String,
    pub headers: Vec<(String, String)>,
}

/// Git file mode of an upserted file.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FileMode {
    Regular,
    Executable,
    Symlink,
}

impl FileMode {
    fn as_str(self) -> &'static str {
        match self {
            FileMode::Regular => "100644",
            FileMode::Executable => "100755",
            FileMode::Symlink => "120000",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FileChange {
    Upsert {
        path: String,
        content: Vec<u8>,
        mode: FileMode,
    },
    Delete {
        path: String,
    },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PublishBranchInput {
    /// The commit whose tree the changes are applied to.
    pub base_sha: String,
    pub branch: String,
    pub message: String,
    pub changes: Vec<FileChange>,
    /// `None`: a new branch cut from `base_sha`, which the factory owns and may move.
    /// `Some`: the commit is added to an existing branch, moved fast-forward only;
    /// publishing the same tree with the same parents twice is not an error.
    pub parents: Option<Vec<String>>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Published {
    pub commit_sha: String,
    /// Where a person opens a merge request, when the remote offered one.
    pub review_url: Option<String>,
}

pub const NOT_SUPPORTED: &str =
    "The git source-control adapter pushes branches and opens no pull or merge requests.";
const GIT_TIMEOUT: Duration = Duration::from_secs(15 * 60);
const FALLBACK_NAME: &str = "agent-factory";
const FALLBACK_EMAIL: &str = "agent-factory@localhost";

struct GitResult {
    exit_code: i32,
    stdout: Vec<u8>,
    stderr: String,
}

impl GitResult {
    fn stdout_trimmed(&self) -> String {
        String::from_utf8_lossy(&self.stdout).trim().to_string()
    }
}

fn run_git(
    binary: &str,
    args: &[&str],
    cwd: Option<&Path>,
    env: &[(String, String)],
    stdin: Option<&[u8]>,
) -> Result<GitResult> {
    let mut command = Command::new(binary);
    command
        .args(args)
        // Never wait on a prompt nobody can see: a missing credential is an error.
        .env("GIT_TERMINAL_PROMPT", "0")
        .envs(env.iter().map(|(k, v)| (k, v)))
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    if let Some(dir) = cwd {
        command.current_dir(dir);
    }
    let mut child = command
        .spawn()
        .map_err(|error| ScmError(format!("Could not run {binary}: {error}")))?;

    let input = stdin.map(<[u8]>::to_vec);
    let mut child_in = child.stdin.take();
    let writer = thread::spawn(move || {
        if let (Some(pipe), Some(bytes)) = (child_in.as_mut(), input) {
            // A git that exits without reading its input is not an error here.
            let _ = pipe.write_all(&bytes);
        }
        drop(child_in);
    });
    let mut out_pipe = child.stdout.take();
    let reader = thread::spawn(move || {
        let mut buffer = Vec::new();
        if let Some(pipe) = out_pipe.as_mut() {
            let _ = pipe.read_to_end(&mut buffer);
        }
        buffer
    });
    let mut err_pipe = child.stderr.take();
    let err_reader = thread::spawn(move || {
        let mut buffer = Vec::new();
        if let Some(pipe) = err_pipe.as_mut() {
            let _ = pipe.read_to_end(&mut buffer);
        }
        buffer
    });

    let deadline = Instant::now() + GIT_TIMEOUT;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break Some(status),
            Ok(None) if Instant::now() >= deadline => {
                let _ = child.kill();
                let _ = child.wait();
                break None;
            }
            Ok(None) => thread::sleep(Duration::from_millis(5)),
            Err(error) => return err(format!("Could not run {binary}: {error}")),
        }
    };
    let _ = writer.join();
    let stdout = reader.join().unwrap_or_default();
    let stderr = String::from_utf8_lossy(&err_reader.join().unwrap_or_default()).into_owned();
    Ok(GitResult {
        exit_code: status.and_then(|s| s.code()).unwrap_or(1),
        stdout,
        stderr,
    })
}

fn last_lines(text: &str) -> String {
    const MAX: usize = 1200;
    let trimmed = text.trim();
    let count = trimmed.chars().count();
    if count <= MAX {
        trimmed.to_string()
    } else {
        let tail: String = trimmed.chars().skip(count - MAX).collect();
        format!("[...] {tail}")
    }
}

/// This machine's git identity (`user.name`, `user.email`), as far as it is configured.
pub fn read_git_identity(binary: &str) -> PartialIdentity {
    let read = |key: &str| -> Option<String> {
        let result = run_git(binary, &["config", "--get", key], None, &[], None).ok()?;
        let value = result.stdout_trimmed();
        (result.exit_code == 0 && !value.is_empty()).then_some(value)
    };
    PartialIdentity {
        name: read("user.name"),
        email: read("user.email"),
    }
}

fn is_word(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '_'
}

/// True for a slug that names a remote by itself: a URL, an scp-style address, a path.
fn is_location(slug: &str) -> bool {
    // https://, ssh://, file://
    if let Some((scheme, _)) = slug.split_once("://") {
        let mut chars = scheme.chars();
        if chars.next().is_some_and(|c| c.is_ascii_alphabetic())
            && chars.all(|c| c.is_ascii_alphanumeric() || matches!(c, '+' | '.' | '-'))
        {
            return true;
        }
    }
    // git@host:group/name.git
    let host_char = |c: char| is_word(c) || c == '.' || c == '-';
    if let Some((user, rest)) = slug.split_once('@')
        && !user.is_empty()
        && user.chars().all(host_char)
    {
        let host: String = rest.chars().take_while(|&c| host_char(c)).collect();
        if !host.is_empty() && rest[host.len()..].starts_with(':') {
            return true;
        }
    }
    // /abs, ~/x, ./x, C:\x
    let mut chars = slug.chars();
    match (chars.next(), chars.next(), chars.next()) {
        (Some('/' | '~' | '.'), _, _) => true,
        (Some(drive), Some(':'), Some('\\' | '/')) => drive.is_ascii_alphabetic(),
        _ => false,
    }
}

/// `path` without `.` and with `..` applied, as Node's `path.resolve` gives it.
fn normalize(path: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for component in path.components() {
        match component {
            Component::CurDir => {}
            Component::ParentDir => {
                out.pop();
            }
            other => out.push(other.as_os_str()),
        }
    }
    out
}

/// The remote a catalog slug stands for.
pub fn resolve_remote_url(
    slug: &str,
    url_template: Option<&str>,
    base_dir: Option<&Path>,
) -> Result<String> {
    if is_location(slug) {
        if slug == "~" || slug.starts_with("~/") || slug.starts_with("~\\") {
            let home = std::env::var_os("HOME")
                .map(PathBuf::from)
                .unwrap_or_default();
            let rest = slug[1..].trim_start_matches(['/', '\\']);
            return Ok(normalize(&home.join(rest)).to_string_lossy().into_owned());
        }
        if slug.starts_with('.') {
            let base = match base_dir {
                Some(dir) => dir.to_path_buf(),
                None => std::env::current_dir().unwrap_or_default(),
            };
            return Ok(normalize(&base.join(slug)).to_string_lossy().into_owned());
        }
        return Ok(slug.to_string());
    }
    let Some(template) = url_template.filter(|t| !t.is_empty()) else {
        return err(format!(
            "Cannot tell where repository \"{slug}\" lives. Use a clone URL or a path as its slug in the catalog, or set AF_SCM_GIT_URL_TEMPLATE (for example git@gitlab.example.com:{{slug}}.git)."
        ));
    };
    if !template.contains("{slug}") {
        return err("AF_SCM_GIT_URL_TEMPLATE must contain {slug}.");
    }
    Ok(template.replacen("{slug}", slug, 1))
}

/// The page a remote offers for opening (or viewing) a merge or pull request, from
/// what it printed in answer to a push. GitLab, Bitbucket and Gitea all print one
/// on a `remote:` line.
pub fn find_review_url(push_output: &str) -> Option<String> {
    for line in push_output.split('\n') {
        let Some(rest) = line.trim().strip_prefix("remote:") else {
            continue;
        };
        if !rest.starts_with(char::is_whitespace) {
            continue;
        }
        let rest = rest.trim_start();
        if !(rest.starts_with("http://") || rest.starts_with("https://")) {
            continue;
        }
        let url: String = rest.chars().take_while(|c| !c.is_whitespace()).collect();
        let offers_review = ["merge_requests", "/pull/", "pull-requests", "/compare/"]
            .iter()
            .any(|marker| url.contains(marker));
        if offers_review {
            return Some(url);
        }
    }
    None
}

/// Operations on one mirror run one after another, by directory: every adapter in
/// this process shares them. Two git commands at once in one repository fail on
/// its locks.
fn mirror_lock(dir: &Path) -> Arc<Mutex<()>> {
    static LOCKS: OnceLock<Mutex<HashMap<PathBuf, Arc<Mutex<()>>>>> = OnceLock::new();
    let mut locks = LOCKS
        .get_or_init(Default::default)
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    locks.entry(dir.to_path_buf()).or_default().clone()
}

/// A name no other scratch file in this process or another one has.
fn unique_name() -> String {
    static COUNTER: AtomicU64 = AtomicU64::new(0);
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or_default();
    format!(
        "{}-{}-{}",
        std::process::id(),
        nanos,
        COUNTER.fetch_add(1, Ordering::Relaxed)
    )
}

#[derive(Default)]
struct MirrorState {
    ready: bool,
    fetched_at: Option<Instant>,
}

struct Mirror {
    dir: PathBuf,
    url: String,
    state: Mutex<MirrorState>,
}

pub struct GitScm {
    options: GitScmOptions,
    binary: String,
    repos_dir: PathBuf,
    fetch_ttl: Duration,
    mirrors: Mutex<HashMap<String, Arc<Mirror>>>,
    identity: OnceLock<GitIdentity>,
}

type ExtraEnv<'a> = &'a [(&'a str, String)];

impl GitScm {
    pub fn new(options: GitScmOptions) -> Self {
        GitScm {
            binary: options.git.clone().unwrap_or_else(|| "git".into()),
            repos_dir: options.data_dir.join("repos"),
            fetch_ttl: options.fetch_ttl.unwrap_or(Duration::from_secs(30)),
            mirrors: Mutex::default(),
            identity: OnceLock::new(),
            options,
        }
    }

    pub fn id(&self) -> &str {
        self.options.id.as_deref().unwrap_or("git")
    }

    /// False when configured read-only; publishing then ends in a patch.
    pub fn can_write(&self) -> bool {
        self.options.mode != Mode::ReadOnly
    }

    /// Always false: a task on plain git ends with the branch.
    pub fn opens_pull_requests(&self) -> bool {
        false
    }

    fn mirror(&self, slug: &str) -> Result<Arc<Mirror>> {
        let mut mirrors = self
            .mirrors
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Some(entry) = mirrors.get(slug) {
            return Ok(entry.clone());
        }
        let url = resolve_remote_url(
            slug,
            self.options.url_template.as_deref(),
            self.options.base_dir.as_deref(),
        )?;
        // Each run of other characters becomes one `-`, as in the TypeScript adapter.
        let mut readable = String::new();
        let mut in_run = false;
        for c in slug.chars() {
            if c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-') {
                readable.push(c);
                in_run = false;
            } else if !in_run {
                readable.push('-');
                in_run = true;
            }
        }
        let readable = readable.trim_matches('-');
        let readable = &readable[readable.len().saturating_sub(60)..];
        let readable = if readable.is_empty() {
            "repo"
        } else {
            readable
        };
        let digest = Sha256::digest(url.as_bytes());
        let hash: String = digest.iter().map(|b| format!("{b:02x}")).collect();
        let entry = Arc::new(Mirror {
            dir: self
                .repos_dir
                .join(format!("{readable}-{}.git", &hash[..10])),
            url,
            state: Mutex::default(),
        });
        mirrors.insert(slug.to_string(), entry.clone());
        Ok(entry)
    }

    /// Run `work` once everything else on this mirror is done.
    fn exclusive<T>(&self, entry: &Mirror, work: impl FnOnce() -> Result<T>) -> Result<T> {
        let lock = mirror_lock(&entry.dir);
        let _guard = lock.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        work()
    }

    fn git(
        &self,
        entry: &Mirror,
        args: &[&str],
        env: ExtraEnv<'_>,
        stdin: Option<&[u8]>,
    ) -> Result<GitResult> {
        let mut all = self.options.env.clone();
        all.extend(env.iter().map(|(k, v)| (k.to_string(), v.clone())));
        // Name the mirror rather than let git find it from the working directory:
        // with `safe.bareRepository=explicit` git refuses a bare repository it finds.
        all.push(("GIT_DIR".into(), entry.dir.to_string_lossy().into_owned()));
        run_git(&self.binary, args, Some(&entry.dir), &all, stdin)
    }

    /// Like `git`, but a non-zero exit is an error saying what was being done.
    fn must(
        &self,
        entry: &Mirror,
        what: &str,
        args: &[&str],
        env: ExtraEnv<'_>,
        stdin: Option<&[u8]>,
    ) -> Result<String> {
        let result = self.git(entry, args, env, stdin)?;
        if result.exit_code != 0 {
            let detail = last_lines(&result.stderr);
            let detail = if detail.is_empty() {
                format!("git exited {}", result.exit_code)
            } else {
                detail
            };
            return err(format!("{what} failed: {detail}"));
        }
        Ok(result.stdout_trimmed())
    }

    fn prepare(&self, entry: &Mirror) -> Result<()> {
        if entry.state.lock().map(|s| s.ready).unwrap_or(false) {
            return Ok(());
        }
        let exists = entry.dir.join("HEAD").exists();
        if !exists {
            fs::create_dir_all(&entry.dir)
                .map_err(|error| ScmError(format!("Creating the mirror failed: {error}")))?;
            self.must(
                entry,
                "Creating the mirror",
                &["init", "--quiet", "--bare"],
                &[],
                None,
            )?;
        }
        // An earlier attempt can stop between creating the mirror and adding its remote.
        let has_origin = self
            .git(entry, &["remote", "get-url", "origin"], &[], None)?
            .exit_code
            == 0;
        self.must(
            entry,
            if exists {
                "Updating the mirror"
            } else {
                "Creating the mirror"
            },
            &[
                "remote",
                if has_origin { "set-url" } else { "add" },
                "origin",
                &entry.url,
            ],
            &[],
            None,
        )?;
        // Branches only: no tags, and none of the review refs a hosting service adds.
        self.must(
            entry,
            "Configuring the mirror",
            &[
                "config",
                "remote.origin.fetch",
                "+refs/heads/*:refs/heads/*",
            ],
            &[],
            None,
        )?;
        if let Ok(mut state) = entry.state.lock() {
            state.ready = true;
        }
        Ok(())
    }

    fn fetch(&self, entry: &Mirror, force: bool) -> Result<()> {
        self.prepare(entry)?;
        let fresh = entry
            .state
            .lock()
            .ok()
            .and_then(|s| s.fetched_at)
            .is_some_and(|at| at.elapsed() < self.fetch_ttl);
        if !force && fresh {
            return Ok(());
        }
        let result = self.git(
            entry,
            &["fetch", "--quiet", "--prune", "--no-tags", "origin"],
            &[],
            None,
        )?;
        if result.exit_code != 0 {
            return err(format!(
                "Could not fetch {url}: {detail}. The worker uses this machine's git credentials; check that `git ls-remote {url}` works in a terminal.",
                url = entry.url,
                detail = last_lines(&result.stderr),
            ));
        }
        if let Ok(mut state) = entry.state.lock() {
            state.fetched_at = Some(Instant::now());
        }
        Ok(())
    }

    fn rev_parse(&self, entry: &Mirror, rev: &str) -> Result<Option<String>> {
        let result = self.git(entry, &["rev-parse", "--verify", "--quiet", rev], &[], None)?;
        let sha = result.stdout_trimmed();
        Ok((result.exit_code == 0 && !sha.is_empty()).then_some(sha))
    }

    fn author(&self) -> &GitIdentity {
        self.identity.get_or_init(|| {
            let configured = &self.options.author;
            let host = if configured.name.is_some() && configured.email.is_some() {
                PartialIdentity::default()
            } else {
                read_git_identity(&self.binary)
            };
            GitIdentity {
                name: configured
                    .name
                    .clone()
                    .or(host.name)
                    .unwrap_or_else(|| FALLBACK_NAME.into()),
                email: configured
                    .email
                    .clone()
                    .or(host.email)
                    .unwrap_or_else(|| FALLBACK_EMAIL.into()),
            }
        })
    }

    /// The tree of `base_sha` with the changes applied, built in an index of its own.
    fn build_tree(&self, entry: &Mirror, input: &PublishBranchInput) -> Result<String> {
        let index = entry
            .dir
            .join(format!("agent-factory-index-{}", unique_name()));
        let env = [("GIT_INDEX_FILE", index.to_string_lossy().into_owned())];
        let result = (|| {
            self.must(
                entry,
                "Reading the base commit",
                &["read-tree", &input.base_sha],
                &env,
                None,
            )?;
            let mut lines: Vec<u8> = Vec::new();
            for change in &input.changes {
                match change {
                    FileChange::Delete { path } => {
                        // Mode 0 removes the path from the index.
                        lines.extend_from_slice(
                            format!("0 {}\t{path}\0", "0".repeat(40)).as_bytes(),
                        );
                    }
                    FileChange::Upsert {
                        path,
                        content,
                        mode,
                    } => {
                        let blob = self.must(
                            entry,
                            &format!("Storing {path}"),
                            &["hash-object", "-w", "--stdin"],
                            &[],
                            Some(content),
                        )?;
                        lines.extend_from_slice(
                            format!("{} {blob}\t{path}\0", mode.as_str()).as_bytes(),
                        );
                    }
                }
            }
            if !lines.is_empty() {
                self.must(
                    entry,
                    "Staging the change",
                    &["update-index", "-z", "--index-info"],
                    &env,
                    Some(&lines),
                )?;
            }
            self.must(entry, "Writing the tree", &["write-tree"], &env, None)
        })();
        let _ = fs::remove_file(&index);
        let mut lock = index.into_os_string();
        lock.push(".lock");
        let _ = fs::remove_file(lock);
        result
    }

    pub fn get_repo(&self, slug: &str) -> Result<RepoInfo> {
        let entry = self.mirror(slug)?;
        self.exclusive(&entry, || {
            self.prepare(&entry)?;
            let listed = self.git(&entry, &["ls-remote", "--symref", "origin", "HEAD"], &[], None)?;
            if listed.exit_code != 0 {
                return err(format!(
                    "Could not reach {url}: {detail}. The worker uses this machine's git credentials; check that `git ls-remote {url}` works in a terminal.",
                    url = entry.url,
                    detail = last_lines(&listed.stderr),
                ));
            }
            let mut default_branch = String::from_utf8_lossy(&listed.stdout)
                .lines()
                .find_map(|line| {
                    let rest = line.strip_prefix("ref: refs/heads/")?;
                    let (branch, tail) = rest.split_once(char::is_whitespace)?;
                    (!branch.is_empty() && tail.trim_start() == "HEAD")
                        .then(|| branch.to_string())
                });
            if default_branch.is_none() {
                // A remote that does not say which branch HEAD is: take the usual names.
                self.fetch(&entry, false)?;
                for candidate in ["main", "master", "develop"] {
                    if self
                        .rev_parse(&entry, &format!("refs/heads/{candidate}^{{commit}}"))?
                        .is_some()
                    {
                        default_branch = Some(candidate.to_string());
                        break;
                    }
                }
            }
            let Some(default_branch) = default_branch else {
                return err(format!(
                    "{} does not say what its default branch is. Set defaultBranch for the repository in the catalog.",
                    entry.url
                ));
            };
            Ok(RepoInfo {
                default_branch,
                is_private: true,
                description: String::new(),
            })
        })
    }

    /// The branch's head commit, or `None` when the branch does not exist.
    pub fn get_branch_head(&self, slug: &str, branch: &str) -> Result<Option<String>> {
        let entry = self.mirror(slug)?;
        self.exclusive(&entry, || {
            self.fetch(&entry, true)?;
            self.rev_parse(&entry, &format!("refs/heads/{branch}^{{commit}}"))
        })
    }

    pub fn get_clone_access(&self, slug: &str) -> Result<CloneAccess> {
        let entry = self.mirror(slug)?;
        Ok(CloneAccess {
            url: entry.url.clone(),
            headers: Vec::new(),
        })
    }

    /// The repository as a git bundle holding every branch, for a sandbox that
    /// cannot reach or authenticate to the remote itself.
    pub fn bundle(&self, slug: &str) -> Result<Vec<u8>> {
        let entry = self.mirror(slug)?;
        self.exclusive(&entry, || {
            self.fetch(&entry, false)?;
            let file = entry
                .dir
                .join(format!("agent-factory-{}.bundle", unique_name()));
            let file_arg = file.to_string_lossy().into_owned();
            let result = self
                .must(
                    &entry,
                    "Bundling the repository",
                    &["bundle", "create", "--quiet", &file_arg, "--branches"],
                    &[],
                    None,
                )
                .and_then(|_| {
                    fs::read(&file).map_err(|error| {
                        ScmError(format!("Bundling the repository failed: {error}"))
                    })
                });
            let _ = fs::remove_file(&file);
            result
        })
    }

    pub fn publish_branch(&self, slug: &str, input: &PublishBranchInput) -> Result<Published> {
        let entry = self.mirror(slug)?;
        self.exclusive(&entry, || {
            if !self.can_write() {
                return err("The git source-control adapter is in read-only mode.");
            }
            self.prepare(&entry)?;
            let parents = input
                .parents
                .clone()
                .unwrap_or_else(|| vec![input.base_sha.clone()]);
            // The base, and the branch head a follow-up builds on, must be in the mirror.
            let mut seen = BTreeSet::new();
            for sha in std::iter::once(&input.base_sha).chain(parents.iter()) {
                if !seen.insert(sha) {
                    continue;
                }
                let rev = format!("{sha}^{{commit}}");
                if self.rev_parse(&entry, &rev)?.is_none() {
                    self.fetch(&entry, true)?;
                }
                if self.rev_parse(&entry, &rev)?.is_none() {
                    let short: String = sha.chars().take(12).collect();
                    return err(format!("Commit {short} is not on the remote any more."));
                }
            }

            let tree = self.build_tree(&entry, input)?;
            let who = self.author();
            let mut args = vec!["commit-tree", tree.as_str()];
            for parent in &parents {
                args.extend(["-p", parent.as_str()]);
            }
            let message = if input.message.ends_with('\n') {
                input.message.clone()
            } else {
                format!("{}\n", input.message)
            };
            let commit_sha = self.must(
                &entry,
                "Creating the commit",
                &args,
                &[
                    ("GIT_AUTHOR_NAME", who.name.clone()),
                    ("GIT_AUTHOR_EMAIL", who.email.clone()),
                    ("GIT_COMMITTER_NAME", who.name.clone()),
                    ("GIT_COMMITTER_EMAIL", who.email.clone()),
                ],
                Some(message.as_bytes()),
            )?;

            let reference = format!("refs/heads/{}", input.branch);
            let refspec = format!("{commit_sha}:{reference}");
            // A branch the factory cut is the factory's to move. One it adds to is
            // moved fast-forward only, which is what a plain push already insists on.
            let mut push_args = vec!["push"];
            if input.parents.is_none() {
                push_args.push("--force");
            }
            for option in &self.options.push_options {
                push_args.extend(["--push-option", option.as_str()]);
            }
            push_args.extend(["origin", refspec.as_str()]);
            let push = self.git(&entry, &push_args, &[], None)?;
            if push.exit_code != 0 {
                if input.parents.is_some() {
                    // Rejected: either someone pushed in between, or this very commit's
                    // content is already there from an earlier attempt.
                    self.fetch(&entry, true)?;
                    if let Some(current) =
                        self.rev_parse(&entry, &format!("{reference}^{{commit}}"))?
                    {
                        let same_tree = self
                            .rev_parse(&entry, &format!("{current}^{{tree}}"))?
                            .as_deref()
                            == Some(tree.as_str());
                        let line = self.must(
                            &entry,
                            "Reading the branch",
                            &["rev-list", "--parents", "-n", "1", &current],
                            &[],
                            None,
                        )?;
                        let expected = std::iter::once(current.as_str())
                            .chain(parents.iter().map(String::as_str))
                            .collect::<Vec<_>>()
                            .join(" ");
                        if same_tree && line == expected {
                            return Ok(Published {
                                commit_sha: current,
                                review_url: None,
                            });
                        }
                    }
                }
                return err(format!(
                    "Pushing {} to {} was refused: {}",
                    input.branch,
                    entry.url,
                    last_lines(&push.stderr)
                ));
            }
            // Keep the mirror in step, so the next clone has the branch without a fetch.
            self.git(&entry, &["update-ref", &reference, &commit_sha], &[], None)?;
            Ok(Published {
                commit_sha,
                review_url: find_review_url(&push.stderr),
            })
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn uses_urls_and_paths_as_they_are() {
        for slug in [
            "https://git.example.com/a/b.git",
            "git@git.example.com:a/b.git",
            "/srv/repos/b",
        ] {
            assert_eq!(resolve_remote_url(slug, None, None).unwrap(), slug);
        }
        assert_eq!(
            resolve_remote_url("./b", None, Some(Path::new("/work"))).unwrap(),
            "/work/b"
        );
        assert_eq!(
            resolve_remote_url("../b", None, Some(Path::new("/work/x"))).unwrap(),
            "/work/b"
        );
    }

    #[test]
    fn fills_a_template_for_anything_else() {
        assert_eq!(
            resolve_remote_url(
                "group/sub/name",
                Some("git@gitlab.example.com:{slug}.git"),
                None
            )
            .unwrap(),
            "git@gitlab.example.com:group/sub/name.git"
        );
        let error = resolve_remote_url("a", Some("git@host:x.git"), None).unwrap_err();
        assert!(error.0.contains("must contain {slug}"));
    }

    #[test]
    fn says_what_to_do_when_it_cannot_tell() {
        let error = resolve_remote_url("group/name", None, None).unwrap_err();
        assert!(error.0.contains("AF_SCM_GIT_URL_TEMPLATE"), "{error}");
    }

    #[test]
    fn tells_locations_from_slugs() {
        assert!(is_location("ssh://host/x"));
        assert!(is_location("file:///tmp/x"));
        assert!(is_location("C:\\repos\\x"));
        assert!(is_location("~/x"));
        assert!(!is_location("group/name"));
        assert!(!is_location("user@host/no-colon"));
        assert!(!is_location("1http://x"));
    }

    #[test]
    fn finds_the_page_gitlab_offers_for_a_new_branch() {
        let output = [
            "remote: ",
            "remote: To create a merge request for agent-factory/1234, visit:        ",
            "remote:   https://gitlab.example.com/group/app/-/merge_requests/new?merge_request%5Bsource_branch%5D=agent-factory%2F1234        ",
            "remote: ",
            "To gitlab.example.com:group/app.git",
            " * [new branch]      abc -> agent-factory/1234",
        ]
        .join("\n");
        assert_eq!(
            find_review_url(&output).as_deref(),
            Some(
                "https://gitlab.example.com/group/app/-/merge_requests/new?merge_request%5Bsource_branch%5D=agent-factory%2F1234"
            )
        );
    }

    #[test]
    fn finds_nothing_when_the_remote_offered_nothing() {
        assert_eq!(find_review_url("To /tmp/x\n * [new branch] a -> b"), None);
        assert_eq!(
            find_review_url("remote: see https://example.com/docs"),
            None
        );
    }

    #[test]
    fn keeps_the_end_of_long_output() {
        let long = "x".repeat(1300);
        let kept = last_lines(&long);
        assert!(kept.starts_with("[...] "));
        assert_eq!(kept.len(), 1200 + "[...] ".len());
    }
}
