import { expect, it, vi } from "vitest";
import type { ExecOptions, Sandbox } from "../src/ports/sandbox";
import { createGitFixture, LocalSandboxProvider } from "../src/testing";
import { detectTestServices } from "../src/pipeline/test-services";

const signal = new AbortController().signal;
const postgres = "services:\n  db:\n    image: postgres:17\n";
const redis = "services: {cache: {image: redis:7}}";
const node = JSON.stringify({ dependencies: { pg: "^8", ioredis: "^5" } });

function fixture(files: Record<string, string>) {
  const blobs = Object.entries(files).map(([path, text], i) => ({
    path,
    text,
    size: Buffer.byteLength(text),
    id: i.toString(16).padStart(64, "0"),
  }));
  const tree = blobs
    .map(({ id, path, size }) => "100644 blob " + id + "   " + size + "\t" + path + "\0")
    .join("");
  const output = (stdout: string) => ({ exitCode: 0, timedOut: false, stderr: "", stdout });
  const exec = vi.fn(async (command: string, options: ExecOptions = {}) => {
    if (command.includes("ls-tree")) return output(tree);
    if (
      command !== "git --no-replace-objects cat-file --batch" ||
      typeof options.stdin !== "string"
    )
      throw Error("Unexpected read");
    const requested = options.stdin.trim().split("\n");
    return output(
      requested
        .map((id) => {
          const { size, text } = blobs.find((blob) => blob.id === id)!;
          return id + " blob " + size + "\n" + text + "\n";
        })
        .join(""),
    );
  });
  const box: Sandbox = {
    id: "test",
    workdir: "/workspace",
    exec,
    readFile: vi.fn(),
    writeFile: vi.fn(),
    destroy: vi.fn(),
  };
  return { exec, box };
}

async function detect(files: Record<string, string>) {
  return detectTestServices(fixture(files).box, signal);
}

it("detects official Compose services from a pinned checkout even when the working tree and index change", async () => {
  const repo = await createGitFixture({
    "compose.test.yaml": postgres,
    "docker-compose.yml": "services: {db: {image: docker.io/library/postgres:16-alpine}}",
  });
  const box = await new LocalSandboxProvider().create();
  try {
    const clone = await box.exec('git clone --quiet --no-local "$SOURCE" .', {
      env: { SOURCE: repo.path },
    });
    expect(clone.exitCode).toBe(0);
    await box.writeFile("compose.test.yaml", redis);
    await box.writeFile("docker-compose.yml", redis);
    expect((await box.exec("git add -u")).exitCode).toBe(0);
    expect(await detectTestServices(box, signal)).toEqual(["postgres"]);
  } finally {
    await box.destroy();
    await repo.cleanup();
  }
});

it("accepts GitHub service images and ignores workflow actions, options, ports and env values", async () => {
  expect(
    await detect({
      ".github/workflows/test.yml": [
        "jobs:",
        "  verify:",
        "    services:",
        "      cache:",
        "        image: redis@sha256:" + "a".repeat(64),
        "        options: --privileged",
        "        env: {REDIS_PASSWORD: ignored}",
        "        ports: ['7000:6379']",
        "    steps:",
        "      - run: docker run postgres:17",
      ].join("\n"),
    }),
  ).toEqual(["redis"]);
});

it("handles GitLab CI lists and names in global, default and job services", async () => {
  expect(
    await detect({
      ".gitlab-ci.yml":
        "services: [redis:7]\ndefault:\n  services: [mysql]\ntest:\n  services:\n    - name: library/postgres:17\n      alias: arbitrary",
    }),
  ).toEqual(["postgres", "redis"]);
  expect(await detect({ ".gitlab-ci.yaml": "default:\n  services: [docker.io/redis]" })).toEqual([
    "redis",
  ]);
});

it("rejects custom images, builds, interpolations, aliases, invalid YAML and image names outside services", async () => {
  expect(
    await detect({
      "compose.yaml":
        "services:\n  redis:\n    image: company/redis\n  pg:\n    image: postgres:15\n    build: .",
      "docker-compose.yml": "services: {db: {image: 'postgres:$VERSION'}}",
      "compose.ci.yml": "services: {cache: {image: redis},",
      "compose.dev.yaml": "x-image: &pg postgres\nservices: {db: {image: *pg}}",
      ".github/workflows/test.yml": "jobs: {postgres: {container: {image: postgres}}}",
      ".gitlab-ci.yml":
        "image: redis\nservices: [redis-stack, registry.example/postgres:17, postgres:16/shell]",
    }),
  ).toEqual([]);
});

it("pairs a direct Node dependency with a test connection signal, including Agent Factory's CI convention", async () => {
  const packages = { "packages/db/package.json": node };
  expect(
    await detect({
      ...packages,
      ".github/workflows/test.yml":
        "jobs:\n  check:\n    steps:\n      - env: {TEST_DATABASE_URL: ignored}",
    }),
  ).toEqual(["postgres"]);
  expect(
    await detect({
      ...packages,
      "packages/db/test/client.test.ts": "const url = process.env.REDIS_URL;",
    }),
  ).toEqual(["redis"]);
  expect(
    await detect({
      ...packages,
      ".gitlab-ci.yml": "test:\n  variables: {TEST_REDIS_URL: ignored}",
    }),
  ).toEqual(["redis"]);
  expect(
    await detect({
      "package.json": JSON.stringify({
        devDependencies: { postgres: "^3" },
        scripts: { "test:db": "PGHOST=localhost node --test" },
      }),
    }),
  ).toEqual(["postgres"]);
});

it("recognizes Python requirements and literal project dependencies", async () => {
  expect(
    await detect({
      "requirements-dev.txt": "# psycopg2\nredis[hiredis]>=5",
      "pyproject.toml":
        '[project]\ndependencies = [\n  "psycopg[binary]>=3", # test\n  "httpx",\n]\n[build-system]\nrequires = ["wheel"]\n',
      "tests/conftest.py":
        'db = os.getenv("TEST_DATABASE_URL")\ncache = os.getenv("TEST_REDIS_URL")',
    }),
  ).toEqual(["postgres", "redis"]);
  expect(
    await detect({
      "requirements.txt": "psycopg2-binary==2.9\n# redis",
      ".env.example": "DATABASE_URL=postgresql://localhost/test\nREDIS_URL=redis://cache",
    }),
  ).toEqual(["postgres"]);
});

it("recognizes .NET PackageReference drivers paired with test settings", async () => {
  expect(
    await detect({
      "App.csproj":
        '<Project><ItemGroup><PackageReference Include="Npgsql"/></ItemGroup></Project>',
      "DatabaseTests.cs":
        'Environment.GetEnvironmentVariable("ConnectionStrings__DefaultConnection")',
    }),
  ).toEqual(["postgres"]);
  expect(
    await detect({
      "src/Web/Web.csproj":
        '<Project><ItemGroup><PackageReference Include="Npgsql.EntityFrameworkCore.PostgreSQL" Version="10.0.0"/><PackageReference Include="StackExchange.Redis"/></ItemGroup></Project>',
      "tests/Web.Tests/appsettings.Testing.json": JSON.stringify({
        ConnectionStrings: {
          Default: "Host=localhost;Port=5432;Database=test",
          Redis: "localhost:6379",
        },
      }),
    }),
  ).toEqual(["postgres", "redis"]);
});

it("ignores uncorroborated hints, indirect dependencies, comments, production settings and documentation", async () => {
  expect(
    await detect({
      "package.json": node,
      "notes.md": "TEST_DATABASE_URL",
      "docs/package.json": node,
      "examples/compose.yaml": postgres,
      "fixtures/test.py": "REDIS_HOST",
      "admin/.env": "TEST_REDIS_URL=redis://host",
      ".env.example": "DATABASE_URL=sqlite:///tmp/testing",
      ".github/workflows/test.yaml": "env: {DATABASE_URL: 'mysql://localhost/test'}",
      "src/client.ts": "process.env.DATABASE_URL",
      "test.ts": "// process.env.TEST_DATABASE_URL",
      "appsettings.json": "Host=localhost;Database=db",
      "pnpm-lock.yaml": "REDIS_PORT",
      "package-lock.json": node,
      "requirements.txt": "# asyncpg",
    }),
  ).toEqual([]);
  expect(
    await detect({
      "package.json": JSON.stringify({
        peerDependencies: { pg: "^8" },
        dependencies: { redis: false, "@types/pg": "^8" },
      }),
      "App.fsproj": '<!-- <PackageReference Include="Npgsql"/> -->',
      "docs/package.json": node,
      "package-lock.json": node,
      "pyproject.toml":
        '[project]\nname = "redis"\n[build-system]\nrequires = ["redis", "psycopg"]',
      "db.spec.ts": "process.env.TEST_DATABASE_URL || process.env.REDIS_URL",
    }),
  ).toEqual([]);
});

it("sends only bounded object IDs over stdin and prioritizes declarations", async () => {
  const { exec, box } = fixture({
    "package.json": "invalid",
    "bad\ncompose.yml": redis,
    "docs/compose.yml": redis,
    "bad/$(uname)/package.json": node,
    "compose.yml": "# " + "x".repeat(33000) + "\n" + redis,
    "compose.test.yaml": redis + "\0",
    ...Object.fromEntries(Array.from({ length: 60 }, (_, i) => ["test_" + i + ".py", "pass"])),
    "docker-compose.yml": "# 🐘\n" + postgres,
  });
  expect(await detectTestServices(box, signal)).toEqual(["postgres"]);
  expect(exec).toHaveBeenCalledTimes(2);
  expect(exec.mock.calls[1]?.[1]?.stdin).toMatch(/^(?:[0-9a-f]{64}\n){32}$/);
  expect(exec.mock.calls[1]?.[1]?.stdin).not.toMatch(/0{63}[1234]\n/);
  for (const [cmd, options] of exec.mock.calls) {
    expect(cmd).not.toMatch(/compose|uname|test_|package|docs/);
    expect(options).toMatchObject({ signal, timeoutMs: 10000 });
  }
});

it("returns no services on missing, oversized or incomplete metadata and propagates cancellation", async () => {
  expect(await detect({})).toEqual([]);
  const { box, exec } = fixture({ "compose.yml": postgres });
  const empty = { exitCode: 0, stdout: "", stderr: "", timedOut: false };
  for (const stdout of [
    "broken",
    "a".repeat(2097152) + "\0",
    "120000 blob " + "1".repeat(40) + " 3\tcompose.yml\0",
  ]) {
    exec.mockResolvedValueOnce({ ...empty, stdout });
    expect(await detectTestServices(box, signal)).toEqual([]);
  }
  const tree = await exec("ls-tree");
  for (const result of [
    { ...empty, timedOut: true },
    { ...empty, stdout: "wrong header" },
    { ...empty, stdout: "0".repeat(64) + " blob " + postgres.length + "\n" + postgres },
  ]) {
    exec.mockResolvedValueOnce(tree).mockResolvedValueOnce(result);
    expect(await detectTestServices(box, signal)).toEqual([]);
  }
  await expect(detectTestServices(box, AbortSignal.abort(Error("cancelled")))).rejects.toThrow(
    "cancelled",
  );
});
