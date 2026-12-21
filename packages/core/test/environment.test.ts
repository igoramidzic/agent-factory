import { afterEach, describe, expect, it } from "vitest";
import type { Sandbox } from "../src/ports/sandbox";
import { parseJsonc, resolveEnvironment } from "../src/pipeline/environment";
import { planVerification } from "../src/pipeline/verify";
import { LocalSandboxProvider } from "../src/testing";
import type { Repo } from "../src/domain";

const provider = new LocalSandboxProvider();
const open: Sandbox[] = [];

/** A sandbox holding a committed repository with these files. */
async function repoWith(files: Record<string, string>): Promise<Sandbox> {
  const sandbox = await provider.create();
  open.push(sandbox);
  for (const [file, content] of Object.entries(files)) await sandbox.writeFile(file, content);
  const commit = await sandbox.exec(
    "git init -q . && git add -A && git -c user.name=t -c user.email=t@example.com commit -qm init",
  );
  expect(commit.exitCode, commit.stderr).toBe(0);
  return sandbox;
}

afterEach(async () => {
  await Promise.all(open.splice(0).map((sandbox) => sandbox.destroy()));
});

const repo = { name: "r", slug: "o/r" } as Repo;

describe("parseJsonc", () => {
  it("accepts comments and trailing commas, and leaves strings alone", () => {
    expect(
      parseJsonc(`{
        // a comment
        "image": "https://example.com/a//b", /* inline */
        "list": [1, 2,],
        "text": "a, }",
      }`),
    ).toEqual({ image: "https://example.com/a//b", list: [1, 2], text: "a, }" });
  });
});

describe("resolveEnvironment", () => {
  it("is the default when the repository declares nothing", async () => {
    const sandbox = await repoWith({ "README.md": "hi" });
    expect(await resolveEnvironment(sandbox)).toEqual({ source: "default", notes: [] });
  });

  it("takes an image from .agent-factory.yml", async () => {
    const sandbox = await repoWith({ ".agent-factory.yml": "image: rust:1.82-bookworm\n" });
    expect(await resolveEnvironment(sandbox)).toEqual({
      source: "repo-file",
      image: "rust:1.82-bookworm",
      notes: [],
    });
  });

  it("says that it does not build a Dockerfile", async () => {
    const named = await resolveEnvironment(
      await repoWith({ ".agent-factory.yml": "dockerfile: ci/env/Dockerfile\n" }),
    );
    expect(named.source).toBe("default");
    expect(named.notes.join(" ")).toContain("ci/env/Dockerfile is not built here");

    const devcontainer = await resolveEnvironment(
      await repoWith({
        ".devcontainer/devcontainer.json": `{ "build": { "dockerfile": "Dockerfile" } }`,
      }),
    );
    expect(devcontainer.source).toBe("default");
    expect(devcontainer.notes.join(" ")).toContain("Dockerfile is not built here");
  });

  it("uses a dev container's image", async () => {
    const sandbox = await repoWith({
      ".devcontainer/devcontainer.json": `{ "image": "mcr.microsoft.com/devcontainers/rust:1", }`,
    });
    expect(await resolveEnvironment(sandbox)).toMatchObject({
      source: "devcontainer",
      image: "mcr.microsoft.com/devcontainers/rust:1",
    });
  });

  it("does not use a dev container that needs features, and says so", async () => {
    const sandbox = await repoWith({
      ".devcontainer/devcontainer.json": `{ "image": "debian", "features": { "ghcr.io/devcontainers/features/node:1": {} } }`,
    });
    const plan = await resolveEnvironment(sandbox);
    expect(plan.source).toBe("default");
    expect(plan.notes.join(" ")).toContain("features");
  });

  it("prefers .agent-factory.yml to a dev container", async () => {
    const sandbox = await repoWith({
      ".agent-factory.yml": "image: python:3.12\n",
      ".devcontainer/devcontainer.json": `{ "image": "debian" }`,
    });
    expect((await resolveEnvironment(sandbox)).image).toBe("python:3.12");
  });
});

describe("planVerification", () => {
  it("installs a pinned Rust toolchain and runs format, lint and tests", async () => {
    const sandbox = await repoWith({
      "Cargo.toml": '[package]\nname = "x"\nversion = "0.1.0"\n',
      "rust-toolchain.toml": '[toolchain]\nchannel = "1.100"\n',
    });
    const plan = await planVerification(sandbox, repo);
    expect(plan.setup[0]).toContain("rustup toolchain install");
    expect(plan.setup).toContain("cargo fetch");
    expect(plan.verify).toEqual([
      "cargo fmt --all --check",
      "cargo clippy --all-targets -- -D warnings",
      "cargo test",
    ]);
  });

  it("asks mise for the versions a repository pins", async () => {
    const sandbox = await repoWith({ ".nvmrc": "20\n", "package.json": "{}" });
    const plan = await planVerification(sandbox, repo);
    expect(plan.setup[0]).toContain("mise install");
    // Version tools come before dependency installs, which need them.
    expect(plan.setup.at(-1)).toContain("npm install");
  });

  it("plans .NET and Python projects", async () => {
    const dotnet = await planVerification(
      await repoWith({ "App.sln": "", "global.json": "{}" }),
      repo,
    );
    expect(dotnet.setup.at(-1)).toBe("dotnet restore");
    expect(dotnet.verify).toEqual(["dotnet build --no-restore", "dotnet test --no-build"]);

    const python = await planVerification(
      await repoWith({
        "pyproject.toml": '[project]\nname = "x"\n[tool.ruff]\n[tool.pytest.ini_options]\n',
        "uv.lock": "",
      }),
      repo,
    );
    expect(python.setup).toEqual([
      "uv sync --all-extras --dev",
      "uv run python -I -c 'import pytest' >/dev/null 2>&1 || uv pip install pytest",
    ]);
    expect(python.verify).toEqual(["uv run ruff check .", "uv run python -m pytest -q"]);
  });

  it("installs test extras and fills in missing pytest in the same virtual environment", async () => {
    const sandbox = await repoWith({
      "pyproject.toml": '[project.optional-dependencies]\ntest = ["pytest==8.3.5"]',
    });
    const plan = await planVerification(sandbox, repo);
    const python = '"$HOME/.af-venv"/bin/python';
    expect(plan.setup[0]).toContain("-e '.[dev,test]'");
    expect(plan.setup.at(-1)).toBe(
      `${python} -I -c 'import pytest' >/dev/null 2>&1 || ${python} -m pip install -q pytest`,
    );
    expect(plan.verify).toEqual([`${python} -m pytest -q`]);
  });

  it("uses Poetry for a tests directory even without a declared pytest dependency", async () => {
    const sandbox = await repoWith({ "poetry.lock": "", "tests/test_example.py": "" });
    const plan = await planVerification(sandbox, repo);
    expect(plan.setup.at(-1)).toContain("|| poetry run python -m pip install -q pytest");
    expect(plan.verify).toEqual(["poetry run python -m pytest -q"]);
  });

  it("respects explicit setup and verification overrides", async () => {
    const sandbox = await repoWith({
      "requirements-dev.txt": "pytest",
      ".agent-factory.yml": "verify: [make test]",
    });
    const plan = await planVerification(sandbox, repo);
    expect(plan.setup).toHaveLength(1);
    expect(plan.setup[0]).toContain("-r requirements-dev.txt");
    expect(plan.verify).toEqual(["make test"]);
    expect((await planVerification(sandbox, { ...repo, setup: [] })).setup).toEqual([]);
  });

  it("lets trusted catalog commands win over the repository's own file", async () => {
    const sandbox = await repoWith({
      "requirements-dev.txt": "pytest",
      ".agent-factory.yml": 'verify: ["true"]\nsetup: ["true"]\n',
    });
    const plan = await planVerification(sandbox, { ...repo, verify: ["make test"] });
    expect(plan.source).toBe("catalog");
    expect(plan.verify).toEqual(["make test"]);
    expect(plan.setup.join(" ")).toContain("-r requirements-dev.txt");
    expect(plan.setup).not.toContain("true");
  });

  it("ignores a repository file of the wrong shape and detects commands instead", async () => {
    const sandbox = await repoWith({
      "requirements-dev.txt": "pytest",
      ".agent-factory.yml": "verify: make test\n",
    });
    const plan = await planVerification(sandbox, repo);
    expect(plan.source).not.toBe("repo-file");
    expect(plan.verify).toHaveLength(1);
    expect(plan.verify[0]).toContain("-m pytest -q");
  });
});

describe("offline preparation paths", () => {
  it("keeps private npm and Yarn setup offline without changing explicit commands", async () => {
    const box = await repoWith({ "package.json": "{}", ".node-version": "24" });
    const plan = async () => (await planVerification(box, repo, "private")).setup;
    expect(await plan()).toEqual([
      "npm install --offline --ignore-scripts --no-audit --no-fund --package-lock=false",
    ]);
    await box.writeFile("package-lock.json", "{}");
    expect(await plan()).toEqual(["npm ci --offline --ignore-scripts --no-audit --no-fund"]);
    await box.writeFile("yarn.lock", "");
    const [yarn] = await plan();
    expect(yarn).toContain("yarn install --frozen-lockfile --offline --ignore-scripts");
    expect(yarn).toContain(
      "YARN_ENABLE_NETWORK=0 YARN_ENABLE_SCRIPTS=false yarn install --immutable --mode=skip-builds",
    );
    expect(yarn).not.toContain("npm install -g");
    await box.writeFile(".agent-factory.yml", "setup: [npm ci]");
    expect(await plan()).toEqual(["npm ci"]);
    expect(
      (await planVerification(box, { ...repo, setup: ["make setup"] }, "private")).setup,
    ).toEqual(["make setup"]);
  });

  it("keeps private Python tools and dependencies in the prepared checkout", async () => {
    const box = await repoWith({
      "pyproject.toml": "[project]\nname = 'offline'\n[tool.ruff]\n",
      ".python-version": "3.12",
      "requirements.txt": "example-pkg==1.2",
      "requirements-dev.txt": "pytest==8.3.5",
    });
    const plan = await planVerification(box, repo, "private");
    expect(plan.setup[0]).toContain("python -m venv --system-site-packages .venv");
    expect(plan.setup[0]).toContain("-r requirements.txt");
    expect(plan.setup[0]).toContain("-r requirements-dev.txt");
    expect(plan.setup[0]).toContain("-e '.[dev,test]'");
    expect(plan.setup.join(" ")).not.toMatch(/HOME|mise|--upgrade/);
    expect(plan.setup.join(" ").match(/pip install --no-index/g)).toHaveLength(4);
    expect(plan.verify).toEqual([
      ".venv/bin/python -m ruff check .",
      ".venv/bin/python -m pytest -q",
    ]);
  });

  it("skips editable installs for tool configuration and rejects a checked-in virtual environment", async () => {
    const box = await repoWith({
      "pyproject.toml": "[tool.pytest.ini_options]\n",
      ".venv/collision": "existing",
    });
    const plan = await planVerification(box, repo, "private");
    expect(plan.setup[0]).not.toContain("pip install");
    expect((await box.exec(plan.setup[0]!)).exitCode).not.toBe(0);
  });

  it.each([
    ["uv.lock", "uv sync --offline --frozen"],
    ["poetry.lock", "POETRY_VIRTUALENVS_IN_PROJECT=true poetry install"],
  ])("uses preinstalled tools for private %s projects", async (lock, setup) => {
    const box = await repoWith({ [lock]: "", "tests/test_sample.py": "" });
    const plan = await planVerification(box, repo, "private");
    expect(plan.setup[0]).toContain(setup);
    expect(plan.setup[0]).not.toContain("pip install");
    expect(plan.verify).toEqual([".venv/bin/python -m pytest -q"]);
  });

  it("restores private NuGet packages to the project volume using an image source when available", async () => {
    const box = await repoWith({ "App.csproj": "", "global.json": "{}" });
    const plan = await planVerification(box, repo, "private");
    expect(plan.setup).toHaveLength(1);
    expect(plan.setup[0]).toContain(
      'dotnet restore --source /opt/nuget --packages "$PWD/.af-nuget"',
    );
    const vb = await planVerification(await repoWith({ "Sample.vbproj": "" }), repo, "private");
    expect(vb).toEqual(plan);
    expect(plan.verify).toEqual(["dotnet build --no-restore", "dotnet test --no-build"]);
  });
});
