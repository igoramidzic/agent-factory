import type { RepositoryRevision } from "../api-contract";
import type { Sandbox } from "../ports/sandbox";
import { validateContent, type DraftContent } from "./drafts";
import { shellQuote } from "./shell";

// Fixed program in the isolated box. Model paths and bytes travel only via stdin.
// No repository code or setup runs in an editing copy. Check every component
// before opening, then read back exact bytes and executable bits.
const program = String.raw`
const fs = require("node:fs"),
  git = (...args) =>
    require("node:child_process")
      .execFileSync("git", ["--literal-pathspecs", ...args], { encoding: "utf8" })
      .trim();
const input = JSON.parse(fs.readFileSync(0, "utf8"));
const fail = () => {
  throw Error("Incompatible workspace");
};
const stat = (p) => fs.lstatSync(p, { throwIfNoEntry: false });
function verify(path, text, mode) {
  const parts = path.split("/");
  let dir = ".";
  for (const part of parts.slice(0, -1)) {
    dir += "/" + part;
    const info = stat(dir);
    if (info && !info.isDirectory()) fail();
  }
  const info = stat(path);
  if (text === null) {
    if (info) fail();
    return;
  }
  if (
    !info?.isFile() ||
    info.nlink !== 1 ||
    info.size !== Buffer.byteLength(text) ||
    Boolean(info.mode & 0o111) !== (mode === "100755") ||
    !fs.readFileSync(path).equals(Buffer.from(text))
  )
    fail();
}
if (git("rev-parse", "HEAD") !== input.sha) fail();
for (const f of input.files) {
  verify(f.path, f.before, f.mode);
  if (input.verifyOnly) continue;
  if (f.before !== null) fs.unlinkSync(f.path);
  if (f.after !== null) {
    fs.mkdirSync(require("node:path").dirname(f.path), { recursive: true });
    fs.writeFileSync(f.path, f.after, { flag: "wx", mode: f.mode === "100755" ? 0o755 : 0o644 });
  }
  verify(f.path, f.after, f.mode);
}
if (input.stage && input.files.length) git("add", "-f", "--", ...input.files.map((f) => f.path));
console.log(git("write-tree"));
`;
export async function materialize(
  box: Sandbox,
  base: RepositoryRevision,
  draft: DraftContent,
  signal: AbortSignal,
  mode: "restore" | "reset" | "stage" | "verify",
) {
  const data = validateContent(base, draft);
  const files =
    mode === "reset" || mode === "verify"
      ? data.files.map((f) => ({ ...f, before: f.after, after: f.before }))
      : data.files;
  const run = await box.exec("node --input-type=commonjs -e " + shellQuote(program), {
    signal,
    timeoutMs: 30000,
    stdin: JSON.stringify({
      files,
      sha: base.sha,
      stage: mode === "stage",
      verifyOnly: mode === "verify",
    }),
  });
  if (run.exitCode !== 0 || !/^[a-f0-9]{40,64}$/.test(run.stdout.trim()))
    throw new Error("Workspace mismatch");
  return run.stdout.trim();
}
