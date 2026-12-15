/**
 * Conventional Commits: `type(scope): subject`, e.g. `fix(worker): stop a hung runner`.
 * Checked by the commit-msg hook (.husky) and, for a range, by `pnpm commitlint --from <ref>`.
 */
export default {
  extends: ["@commitlint/config-conventional"],
  // The snapshots that carry upstream code into another copy (docs/cloud-run/08-updating.md).
  ignores: [(message) => message.startsWith("Upstream snapshot: ")],
  rules: {
    "body-max-line-length": [0],
    "footer-max-line-length": [0],
  },
};
