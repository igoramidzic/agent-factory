import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { type Checkout, planSetup } from "../src/pipeline/setup";

const made: string[] = [];

/** A checkout on this machine that holds these files. */
async function checkout(files: Record<string, string>): Promise<Checkout> {
  const cwd = await mkdtemp(join(tmpdir(), "af-setup-"));
  made.push(cwd);
  for (const [file, text] of Object.entries(files)) {
    await mkdir(dirname(join(cwd, file)), { recursive: true });
    await writeFile(join(cwd, file), text);
  }
  return {
    async exec(command) {
      const { status, stdout, stderr } = spawnSync("bash", ["-c", command], {
        cwd,
        encoding: "utf8",
      });
      return { exitCode: status ?? 1, stdout, stderr, timedOut: false };
    },
    readFile: (file) => readFile(join(cwd, file)),
  };
}
const plan = async (files: Record<string, string>, setup?: string[]) =>
  planSetup(await checkout(files), setup ? { setup } : {});

afterEach(async () => {
  await Promise.all(made.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("planSetup", () => {
  it("does nothing for a repository without manifests", async () => {
    expect(await plan({ "README.md": "hi", "tests/a.txt": "" })).toEqual([]);
  });

  it("installs a pinned Rust toolchain before the dependencies", async () => {
    const setup = await plan({
      "Cargo.toml": '[package]\nname = "x"\nversion = "0.1.0"\n',
      "rust-toolchain.toml": '[toolchain]\nchannel = "1.100"\n',
    });
    expect(setup[0]).toContain("rustup toolchain install");
    expect(setup.at(-1)).toBe("cargo fetch");
  });

  it("asks mise for the versions a repository pins and the tools it implies", async () => {
    const setup = await plan({ ".nvmrc": "20\n", "package.json": "{}", "go.mod": "module x" });
    expect(setup).toEqual([
      expect.stringContaining("mise install"),
      expect.stringContaining("mise use --global go@latest"),
      "npm install --no-package-lock",
    ]);
  });

  it.each([
    ["pnpm-lock.yaml", "pnpm install --frozen-lockfile"],
    ["yarn.lock", "yarn install"],
    ["package-lock.json", "npm ci"],
  ])("follows %s", async (lock, install) => {
    expect((await plan({ "package.json": "{}", [lock]: "" })).at(-1)).toContain(install);
  });

  it("restores .NET projects, also when only global.json is at the root", async () => {
    expect(await plan({ "App.sln": "" })).toEqual(["dotnet restore"]);
    expect((await plan({ "global.json": "{}" })).at(-1)).toBe("dotnet restore");
  });

  it("uses uv, and adds pytest where the project tests with it", async () => {
    const pyproject = '[project]\nname = "x"\n[tool.pytest.ini_options]\n';
    expect(await plan({ "pyproject.toml": pyproject, "uv.lock": "" })).toEqual([
      "uv sync --all-extras --dev",
      "uv run python -I -c 'import pytest' >/dev/null 2>&1 || uv pip install pytest",
    ]);
    expect(await plan({ "pyproject.toml": '[project]\nname = "x"\n', "uv.lock": "" })).toHaveLength(
      1,
    );
  });

  it("installs test extras and fills in missing pytest in the same virtual environment", async () => {
    const setup = await plan({
      "pyproject.toml": '[project.optional-dependencies]\ntest = ["pytest==8.3.5"]',
    });
    const python = '"$HOME/.af-venv"/bin/python';
    expect(setup[0]).toContain("-e '.[dev,test]'");
    expect(setup.at(-1)).toBe(
      `${python} -I -c 'import pytest' >/dev/null 2>&1 || ${python} -m pip install -q pytest`,
    );
  });

  it("uses Poetry for a tests directory even without a declared pytest dependency", async () => {
    const setup = await plan({ "poetry.lock": "", "tests/test_example.py": "" });
    expect(setup.at(-1)).toContain("|| poetry run python -m pip install -q pytest");
  });

  it("installs only the requirements files a project has", async () => {
    const [setup] = await plan({ "requirements-dev.txt": "ruff" });
    expect(setup).toContain("-r requirements-dev.txt");
    expect(setup).not.toContain("-r requirements.txt");
    expect(setup).not.toContain("-e .");
  });

  it("prefers the catalog, then the repository's own file", async () => {
    const files = { "package.json": "{}", ".agent-factory.yml": "setup: [make deps]" };
    expect(await plan(files)).toEqual(["make deps"]);
    expect(await plan(files, ["make image"])).toEqual(["make image"]);
    expect(await plan(files, [])).toEqual([]);
  });

  it.each(["image: node:24", "setup: make deps", "setup: ["])(
    "falls back to the manifests when .agent-factory.yml says %j",
    async (file) => {
      expect(await plan({ "package.json": "{}", ".agent-factory.yml": file })).toEqual([
        "npm install --no-package-lock",
      ]);
    },
  );
});
