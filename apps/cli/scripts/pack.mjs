// Builds the publishable npm package in apps/cli/npm: the bundled CLI and a
// package.json of its own. The workspace package stays private; this is what
// `npm publish` sends.
//
//   AF_DEFAULT_API_URL=https://your-api.example pnpm --filter @af/cli run pack
//   npm publish apps/cli/npm
//
// AF_NPM_NAME overrides the package name (default: agent-factory-cli).

import { execFileSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const apiUrl = process.env.AF_DEFAULT_API_URL;
if (!apiUrl || !/^https:\/\//.test(apiUrl)) {
  console.error(
    "Set AF_DEFAULT_API_URL to the https address of your API: it is what the published `af` talks to by default.",
  );
  process.exit(2);
}

execFileSync("pnpm", ["exec", "tsup"], { cwd: root, stdio: "inherit", env: process.env });

const { version } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const name = process.env.AF_NPM_NAME || "agent-factory-cli";
const out = join(root, "npm");
rmSync(out, { recursive: true, force: true });
mkdirSync(out);
copyFileSync(join(root, "dist", "main.js"), join(out, "af.js"));
chmodSync(join(out, "af.js"), 0o755);
writeFileSync(
  join(out, "package.json"),
  `${JSON.stringify(
    {
      name,
      version,
      description: "Agent Factory: hand coding tasks to background agents that open pull requests.",
      type: "module",
      bin: { af: "af.js" },
      files: ["af.js", "README.md"],
      engines: { node: ">=22.12" },
      license: "UNLICENSED",
    },
    null,
    2,
  )}\n`,
);
writeFileSync(
  join(out, "README.md"),
  `# ${name}

The \`af\` command for Agent Factory at ${apiUrl}.

\`\`\`sh
npx ${name}
\`\`\`

The first time, it asks you to press Enter, signs you in with GitHub in your browser,
and has you choose which repositories it may work on. Then describe a change and it
opens a pull request.

Or install it once and use \`af\`:

\`\`\`sh
npm install -g ${name}
af
\`\`\`
`,
);
console.log(`\n${name}@${version} is in ${out}, talking to ${apiUrl}.`);
console.log(`Publish it with: npm publish ${out}`);
