import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import pg from "pg";
import { createPool, gcpAccessToken, migrate, parseDatabaseUrl } from "../src";
import { metadataFetch } from "../src/pool";

const testDatabaseUrl = process.env.TEST_DATABASE_URL;

describe("database connections", () => {
  it("reads a socket directory, an IAM user and a database from the URL", () => {
    expect(
      parseDatabaseUrl(
        "postgres://factory%40my-project.iam@localhost/shared?host=/cloudsql/my-project:us-central1:pg-01",
      ),
    ).toEqual({
      user: "factory@my-project.iam",
      host: "/cloudsql/my-project:us-central1:pg-01",
      port: 5432,
      database: "shared",
    });
    expect(parseDatabaseUrl("postgres://af@10.0.0.5:6432/agent_factory")).toEqual({
      user: "af",
      host: "10.0.0.5",
      port: 6432,
      database: "agent_factory",
    });
    expect(() => parseDatabaseUrl("postgres://localhost/db")).toThrow(/needs a user/);
    expect(() => parseDatabaseUrl("nonsense")).toThrow(/not a URL/);
  });

  it("asks the metadata server for a token, and again only when it is about to expire", async () => {
    const calls: { url: string; flavor: string | null }[] = [];
    let lifetime = 3600;
    const fetch: typeof globalThis.fetch = async (input, init) => {
      calls.push({
        url: typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
        flavor: new Headers(init?.headers).get("Metadata-Flavor"),
      });
      return Response.json({ access_token: `token-${calls.length}`, expires_in: lifetime });
    };
    const token = gcpAccessToken(fetch);
    expect(await token()).toBe("token-1");
    expect(await token()).toBe("token-1");
    expect(calls).toHaveLength(1);
    expect(calls[0]?.flavor).toBe("Google");
    expect(calls[0]?.url).toContain("metadata.google.internal");

    lifetime = 60;
    const shortLived = gcpAccessToken(fetch);
    await shortLived();
    await shortLived();
    expect(calls).toHaveLength(3);
  });

  it("says what is wrong when there is no metadata server or no token", async () => {
    await expect(
      gcpAccessToken(async () => {
        throw new Error("getaddrinfo ENOTFOUND");
      })(),
    ).rejects.toThrow(/metadata server.*ENOTFOUND/);
    await expect(gcpAccessToken(async () => new Response("no", { status: 403 }))()).rejects.toThrow(
      /HTTP 403/,
    );
    await expect(gcpAccessToken(async () => Response.json({}))()).rejects.toThrow(
      /without an access token/,
    );
  });

  it("speaks the metadata server's own protocol", async () => {
    const server = createServer((request, response) => {
      // Without this header the real one refuses, so that no web page can get a token out of it.
      if (request.headers["metadata-flavor"] !== "Google") response.statusCode = 403;
      response.end(JSON.stringify({ access_token: "from-the-machine", expires_in: 3600 }));
    });
    await once(server.listen(0, "127.0.0.1"), "listening");
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/token`;
    const token = () => gcpAccessToken(() => metadataFetch(url))();
    expect(await token()).toBe("from-the-machine");
    server.closeAllConnections();
    await once(server.close(), "close");
    await expect(token()).rejects.toThrow(/metadata server.*ECONNREFUSED/);
  });

  it("refuses a schema name that would need quoting", () => {
    expect(() => createPool("postgres://af@localhost/db", { schema: "bad name" })).toThrow(
      /not a usable schema name/,
    );
    expect(() => createPool("postgres://af@localhost/db", { schema: "Public" })).toThrow();
  });

  it("takes the parts one by one only where there is no password to carry", () => {
    expect(() => createPool("postgres://af:af@localhost/db", { host: "/cloudsql/p:r:i" })).toThrow(
      /AF_DB_AUTH=gcp-iam/,
    );
    const pool = createPool("postgres://af:af@localhost:5432/agent_factory", {
      auth: "gcp-iam",
      host: "/cloudsql/p:r:i",
      user: "factory@p.iam",
      database: "shared",
      fetch: () => Promise.reject(new Error("not asked")),
    });
    expect(pool.options).toMatchObject({
      host: "/cloudsql/p:r:i",
      user: "factory@p.iam",
      database: "shared",
    });
  });

  it.skipIf(!testDatabaseUrl)("changes nothing on a connection that only reads", async () => {
    const pool = createPool(testDatabaseUrl!, { schema: "somewhere", readOnly: true });
    try {
      await expect(pool.query("CREATE TABLE public.mine (id int)")).rejects.toThrow(
        "read-only transaction",
      );
      const { rows } = await pool.query("SELECT current_setting('search_path') AS path");
      expect(rows).toEqual([{ path: "somewhere" }]);
    } finally {
      await pool.end();
    }
  });

  it.skipIf(!testDatabaseUrl)(
    "keeps its tables in a schema of its own, creating it on first migration",
    async () => {
      const schema = `af_schema_${Date.now()}`;
      const pool = createPool(testDatabaseUrl!, { schema });
      const admin = new pg.Client({ connectionString: testDatabaseUrl });
      await admin.connect();
      try {
        const applied = await migrate(pool);
        expect(applied.length).toBeGreaterThan(0);
        expect(await migrate(pool)).toEqual([]);
        const tables = await admin.query<{ table_name: string }>(
          "SELECT table_name FROM information_schema.tables WHERE table_schema = $1",
          [schema],
        );
        const names = tables.rows.map((row) => row.table_name);
        expect(names).toContain("schema_migrations");
        expect(names).toContain("tasks");
        expect(names).toContain("request_suggestions");
        const current = await pool.query<{ current_schema: string }>("SELECT current_schema()");
        expect(current.rows[0]?.current_schema).toBe(schema);
      } finally {
        await pool.end();
        await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
        await admin.end();
      }
    },
  );
});
