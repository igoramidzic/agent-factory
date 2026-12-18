//! The same cases as packages/scm-git/test/git.test.ts, against real repositories
//! in temporary folders.

use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering};
use std::thread;
use std::time::Duration;

use af_scm_git::{
    FileChange, FileMode, GitScm, GitScmOptions, Mode, NOT_SUPPORTED, PartialIdentity,
    PublishBranchInput,
};

struct Fixture {
    root: PathBuf,
    origin: PathBuf,
    data_dir: PathBuf,
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

fn git(dir: &Path, args: &[&str]) -> String {
    let output = Command::new("git")
        .args(args)
        .current_dir(dir)
        .output()
        .expect("git runs");
    assert!(
        output.status.success(),
        "git {args:?} failed: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    String::from_utf8_lossy(&output.stdout).trim().to_string()
}

impl Fixture {
    fn new() -> Self {
        static COUNTER: AtomicU64 = AtomicU64::new(0);
        let root = std::env::temp_dir().join(format!(
            "af-scm-git-{}-{}",
            std::process::id(),
            COUNTER.fetch_add(1, Ordering::Relaxed)
        ));
        let _ = fs::remove_dir_all(&root);
        let origin = root.join("origin");
        fs::create_dir_all(&origin).unwrap();
        let fixture = Fixture {
            data_dir: root.join("data"),
            origin,
            root,
        };
        git(
            &fixture.origin,
            &["init", "--quiet", "--initial-branch=trunk"],
        );
        git(&fixture.origin, &["config", "user.name", "fixture"]);
        git(
            &fixture.origin,
            &["config", "user.email", "fixture@example.test"],
        );
        fixture.commit(
            &[("README.md", "hello\n"), ("src/old.txt", "old\n")],
            "first",
        );
        fixture
    }

    fn slug(&self) -> &str {
        self.origin.to_str().unwrap()
    }

    fn commit(&self, files: &[(&str, &str)], message: &str) -> String {
        for (name, content) in files {
            let path = self.origin.join(name);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, content).unwrap();
        }
        git(&self.origin, &["add", "-A"]);
        git(&self.origin, &["commit", "--quiet", "-m", message]);
        self.head()
    }

    fn head(&self) -> String {
        git(&self.origin, &["rev-parse", "HEAD"])
    }

    fn options(&self) -> GitScmOptions {
        GitScmOptions {
            data_dir: self.data_dir.clone(),
            author: PartialIdentity {
                name: Some("Factory".into()),
                email: Some("factory@example.test".into()),
            },
            fetch_ttl: Some(Duration::ZERO),
            ..Default::default()
        }
    }

    fn scm(&self) -> GitScm {
        GitScm::new(self.options())
    }

    fn hook(&self, name: &str, script: &str) {
        let hook = self.origin.join(".git/hooks").join(name);
        fs::write(&hook, script).unwrap();
        fs::set_permissions(&hook, fs::Permissions::from_mode(0o755)).unwrap();
    }
}

fn upsert(path: &str, content: &str) -> FileChange {
    FileChange::Upsert {
        path: path.into(),
        content: content.as_bytes().to_vec(),
        mode: FileMode::Regular,
    }
}

fn publish(
    base_sha: &str,
    branch: &str,
    message: &str,
    changes: Vec<FileChange>,
) -> PublishBranchInput {
    PublishBranchInput {
        base_sha: base_sha.into(),
        branch: branch.into(),
        message: message.into(),
        changes,
        parents: None,
    }
}

#[test]
fn reads_the_default_branch_and_branch_heads_through_a_mirror() {
    let fx = Fixture::new();
    let provider = fx.scm();
    assert!(!provider.opens_pull_requests());
    assert_eq!(
        provider.get_repo(fx.slug()).unwrap().default_branch,
        "trunk"
    );
    assert_eq!(
        provider.get_branch_head(fx.slug(), "trunk").unwrap(),
        Some(fx.head())
    );
    assert_eq!(provider.get_branch_head(fx.slug(), "nope").unwrap(), None);

    let next = fx.commit(&[("README.md", "changed\n")], "second");
    assert_eq!(
        provider.get_branch_head(fx.slug(), "trunk").unwrap(),
        Some(next)
    );
}

#[test]
fn recovers_when_a_remote_with_a_broken_head_gains_a_conventional_default_branch() {
    let fx = Fixture::new();
    let provider = fx.scm();
    git(&fx.origin, &["symbolic-ref", "HEAD", "refs/heads/missing"]);
    let error = provider.get_repo(fx.slug()).unwrap_err();
    assert!(error.0.contains("defaultBranch"), "{error}");
    git(&fx.origin, &["branch", "main", "trunk"]);
    assert_eq!(provider.get_repo(fx.slug()).unwrap().default_branch, "main");
}

#[test]
fn refuses_a_missing_follow_up_parent_before_publishing_anything() {
    let fx = Fixture::new();
    let provider = fx.scm();
    let mut input = publish(&fx.head(), "af/update", "Follow up", vec![]);
    input.parents = Some(vec!["f".repeat(40)]);
    let error = provider.publish_branch(fx.slug(), &input).unwrap_err();
    assert!(error.0.contains("not on the remote"), "{error}");
    assert_eq!(
        provider.get_branch_head(fx.slug(), "af/update").unwrap(),
        None
    );
}

#[test]
fn sends_the_configured_push_options_and_its_environment_with_a_push() {
    let fx = Fixture::new();
    git(
        &fx.origin,
        &["config", "receive.advertisePushOptions", "true"],
    );
    let seen = fx.root.join("seen");
    fx.hook(
        "pre-receive",
        &format!(
            "#!/bin/sh\necho \"$GIT_PUSH_OPTION_0\" > \"{}\"\n",
            seen.display()
        ),
    );
    let run = |options: GitScmOptions, branch: &str| {
        let provider = GitScm::new(options);
        let base = provider
            .get_branch_head(fx.slug(), "trunk")
            .unwrap()
            .unwrap();
        provider
            .publish_branch(
                fx.slug(),
                &publish(&base, branch, "Options", vec![upsert("a.txt", "a")]),
            )
            .unwrap();
        fs::read_to_string(&seen).unwrap().trim().to_string()
    };

    let mut with_option = fx.options();
    with_option.push_options = vec!["merge_request.create".into()];
    assert_eq!(run(with_option, "agent-factory/a"), "merge_request.create");

    // The environment reaches the git that pushes: here as configuration it reads.
    let mut with_env = fx.options();
    with_env.env = vec![
        ("GIT_CONFIG_COUNT".into(), "1".into()),
        ("GIT_CONFIG_KEY_0".into(), "push.pushOption".into()),
        ("GIT_CONFIG_VALUE_0".into(), "from-env".into()),
    ];
    assert_eq!(run(with_env, "agent-factory/b"), "from-env");
}

#[test]
fn works_where_git_only_opens_bare_repositories_named_explicitly() {
    let fx = Fixture::new();
    // As with `git config --global safe.bareRepository explicit`, for every git
    // command the adapter runs on its mirror.
    let mut options = fx.options();
    options.env = vec![
        ("GIT_CONFIG_COUNT".into(), "1".into()),
        ("GIT_CONFIG_KEY_0".into(), "safe.bareRepository".into()),
        ("GIT_CONFIG_VALUE_0".into(), "explicit".into()),
    ];
    let provider = GitScm::new(options);
    let head = fx.head();
    assert_eq!(
        provider.get_branch_head(fx.slug(), "trunk").unwrap(),
        Some(head.clone())
    );
    let published = provider
        .publish_branch(
            fx.slug(),
            &publish(
                &head,
                "agent-factory/explicit",
                "Explicit",
                vec![upsert("new.txt", "new\n")],
            ),
        )
        .unwrap();
    assert_eq!(
        git(
            &fx.origin,
            &["show", &format!("{}:new.txt", published.commit_sha)]
        ),
        "new"
    );
    assert!(!provider.bundle(fx.slug()).unwrap().is_empty());
}

#[test]
fn finishes_a_mirror_an_earlier_attempt_left_without_a_remote() {
    let fx = Fixture::new();
    fx.scm().get_branch_head(fx.slug(), "trunk").unwrap();
    let repos = fx.data_dir.join("repos");
    let mirror = fs::read_dir(&repos)
        .unwrap()
        .next()
        .unwrap()
        .unwrap()
        .path();
    let mirror_arg = mirror.to_str().unwrap();
    git(
        &repos,
        &["--git-dir", mirror_arg, "remote", "remove", "origin"],
    );

    assert_eq!(
        fx.scm().get_branch_head(fx.slug(), "trunk").unwrap(),
        Some(fx.head())
    );
}

#[test]
fn hands_the_repository_over_as_a_bundle_with_every_branch() {
    let fx = Fixture::new();
    git(&fx.origin, &["branch", "feature/x"]);
    let provider = fx.scm();
    provider.get_branch_head(fx.slug(), "trunk").unwrap();
    let access = provider.get_clone_access(fx.slug()).unwrap();
    assert_eq!(access.url, fx.slug());
    assert!(access.headers.is_empty());
    let bundle = fx.root.join("repo.bundle");
    fs::write(&bundle, provider.bundle(fx.slug()).unwrap()).unwrap();
    let clone = fx.root.join("clone");
    git(
        &fx.root,
        &[
            "clone",
            "--quiet",
            bundle.to_str().unwrap(),
            clone.to_str().unwrap(),
        ],
    );
    let listed = git(&clone, &["branch", "-r", "--format=%(refname:short)"]);
    let mut branches: Vec<&str> = listed.lines().collect();
    branches.sort();
    assert_eq!(branches, ["origin/feature/x", "origin/trunk"]);
}

#[test]
fn publishes_a_new_branch_from_file_contents_and_moves_it_when_asked_again() {
    let fx = Fixture::new();
    let provider = fx.scm();
    let base = provider
        .get_branch_head(fx.slug(), "trunk")
        .unwrap()
        .unwrap();
    let published = provider
        .publish_branch(
            fx.slug(),
            &publish(
                &base,
                "agent-factory/one",
                "Add a script\n\nBody line.",
                vec![
                    FileChange::Upsert {
                        path: "bin/run.sh".into(),
                        content: b"#!/bin/sh\n".to_vec(),
                        mode: FileMode::Executable,
                    },
                    upsert("docs/a \"quoted\" name.md", "x"),
                    FileChange::Delete {
                        path: "src/old.txt".into(),
                    },
                ],
            ),
        )
        .unwrap();
    let sha = &published.commit_sha;

    assert_eq!(&git(&fx.origin, &["rev-parse", "agent-factory/one"]), sha);
    assert_eq!(git(&fx.origin, &["rev-parse", &format!("{sha}^")]), base);
    let tree = git(&fx.origin, &["ls-tree", "-r", sha]);
    assert!(tree.contains("100755 blob"));
    assert!(tree.contains("bin/run.sh"));
    assert!(!tree.contains("src/old.txt"));
    assert!(tree.contains("README.md"));
    assert_eq!(
        git(
            &fx.origin,
            &["show", &format!("{sha}:docs/a \"quoted\" name.md")]
        ),
        "x"
    );
    assert_eq!(
        git(&fx.origin, &["log", "-1", "--format=%an <%ae>|%s|%b", sha]),
        "Factory <factory@example.test>|Add a script|Body line."
    );
    // The checkout of the remote is untouched.
    assert_eq!(
        fs::read_to_string(fx.origin.join("src/old.txt")).unwrap(),
        "old\n"
    );

    let again = provider
        .publish_branch(
            fx.slug(),
            &publish(
                &base,
                "agent-factory/one",
                "Second attempt",
                vec![upsert("only.txt", "y")],
            ),
        )
        .unwrap();
    assert_eq!(
        git(&fx.origin, &["rev-parse", "agent-factory/one"]),
        again.commit_sha
    );
    assert_eq!(
        git(
            &fx.origin,
            &["rev-parse", &format!("{}^", again.commit_sha)]
        ),
        base
    );
}

#[test]
fn adds_a_commit_to_an_existing_branch_fast_forward_only() {
    let fx = Fixture::new();
    let provider = fx.scm();
    let base = provider
        .get_branch_head(fx.slug(), "trunk")
        .unwrap()
        .unwrap();
    let first = provider
        .publish_branch(
            fx.slug(),
            &publish(
                &base,
                "agent-factory/two",
                "first",
                vec![upsert("a.txt", "1")],
            ),
        )
        .unwrap();
    let mut follow_up = publish(
        &base,
        "agent-factory/two",
        "follow-up",
        vec![upsert("a.txt", "2")],
    );
    follow_up.parents = Some(vec![first.commit_sha.clone()]);
    let second = provider.publish_branch(fx.slug(), &follow_up).unwrap();
    assert_eq!(
        git(
            &fx.origin,
            &["rev-parse", &format!("{}^", second.commit_sha)]
        ),
        first.commit_sha
    );
    assert_eq!(git(&fx.origin, &["show", "agent-factory/two:a.txt"]), "2");

    // A different message forces a different SHA even in the same second.
    // Retrying the same tree and parents must still return the published commit.
    let retry = PublishBranchInput {
        message: "retry".into(),
        ..follow_up.clone()
    };
    let repeated = provider.publish_branch(fx.slug(), &retry).unwrap();
    assert_eq!(repeated.commit_sha, second.commit_sha);

    // Someone else pushes to the branch: the stale follow-up is refused.
    git(&fx.origin, &["checkout", "--quiet", "agent-factory/two"]);
    let theirs = fx.commit(&[("theirs.txt", "t\n")], "a colleague's commit");
    git(&fx.origin, &["checkout", "--quiet", "trunk"]);
    let stale = PublishBranchInput {
        changes: vec![upsert("a.txt", "3")],
        ..follow_up
    };
    let error = provider.publish_branch(fx.slug(), &stale).unwrap_err();
    assert!(error.0.contains("refused"), "{error}");
    assert_eq!(git(&fx.origin, &["rev-parse", "agent-factory/two"]), theirs);
}

#[test]
fn passes_on_the_page_the_remote_offers_for_opening_a_merge_request() {
    let fx = Fixture::new();
    fx.hook(
        "post-receive",
        "#!/bin/sh\necho 'To create a merge request for the branch, visit:'\necho '  https://gitlab.example.test/g/app/-/merge_requests/new?merge_request%5Bsource_branch%5D=b'\n",
    );
    let provider = fx.scm();
    let base = provider
        .get_branch_head(fx.slug(), "trunk")
        .unwrap()
        .unwrap();
    let published = provider
        .publish_branch(
            fx.slug(),
            &publish(
                &base,
                "agent-factory/three",
                "x",
                vec![upsert("a.txt", "1")],
            ),
        )
        .unwrap();
    assert_eq!(
        published.review_url.as_deref(),
        Some(
            "https://gitlab.example.test/g/app/-/merge_requests/new?merge_request%5Bsource_branch%5D=b"
        )
    );
}

#[test]
fn refuses_to_publish_in_read_only_mode() {
    let fx = Fixture::new();
    let provider = GitScm::new(GitScmOptions {
        mode: Mode::ReadOnly,
        ..fx.options()
    });
    assert!(!provider.can_write());
    let base = provider
        .get_branch_head(fx.slug(), "trunk")
        .unwrap()
        .unwrap();
    let error = provider
        .publish_branch(fx.slug(), &publish(&base, "b", "m", vec![]))
        .unwrap_err();
    assert!(error.0.contains("read-only"), "{error}");
}

#[test]
fn explains_a_remote_it_cannot_reach() {
    let fx = Fixture::new();
    let missing = fx.root.join("missing");
    let error = fx.scm().get_repo(missing.to_str().unwrap()).unwrap_err();
    assert!(error.0.contains("git ls-remote"), "{error}");
}

#[test]
fn says_why_it_opens_no_merge_requests() {
    assert!(NOT_SUPPORTED.contains("opens no pull or merge requests"));
}

#[test]
fn lets_several_adapters_over_the_same_data_directory_use_a_new_mirror_at_once() {
    let fx = Fixture::new();
    let head = fx.head();
    let results: Vec<_> = thread::scope(|scope| {
        let handles: Vec<_> = (0..4)
            .map(|_| scope.spawn(|| fx.scm().get_branch_head(fx.slug(), "trunk")))
            .collect();
        handles.into_iter().map(|h| h.join().unwrap()).collect()
    });
    for result in results {
        assert_eq!(result.unwrap(), Some(head.clone()));
    }
}
