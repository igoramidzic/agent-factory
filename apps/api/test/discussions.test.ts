import { randomUUID } from "node:crypto";
import { loadEnv, type ReviewDetail } from "@af/core";
import { migrate } from "@af/db";
import { hasTestDatabase } from "@af/db/testing";
import { afterEach, describe, expect, it } from "vitest";
import { key, reviewFixture } from "./review-fixture";

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0)) await close();
});
async function setup(discussionActions = true) {
  const f = await reviewFixture(undefined, { discussionActions });
  cleanup.push(() => f.close());
  const { client } = f.author;
  const detail = () => client.reviewDetail(key);
  const send = client.discussionAction.bind(client);
  const writes = () => f.calls.filter((c) => c.method !== "GET");
  return { ...f, detail, send, writes, d: f.state.discussion };
}
function target(detail: ReviewDetail) {
  const thread = detail.discussions.threads[0]!;
  return {
    actor: 2,
    pin: detail.pin!,
    requestId: randomUUID(),
    thread: { id: thread.id, version: thread.version! },
  };
}
describe.skipIf(!hasTestDatabase)("personal GitLab discussion actions", () => {
  it("upgrades 0026, posts once and changes only one thread", async () => {
    const { detail, send, writes, models, reader, db, d } = await setup();
    await db.pool.query(
      "DROP TABLE discussion_actions; DELETE FROM schema_migrations WHERE version='0027_discussion_actions'",
    );
    expect(await migrate(db.pool)).toEqual(["0027_discussion_actions"]);
    const initial = await detail();
    expect(initial.discussionActions).toEqual({
      actor: 2,
      login: "bob",
      canResolve: true,
      pending: [],
    });
    expect((await reader.client.reviewDetail(key)).discussionActions).toBeUndefined();
    expect(writes()).toEqual([]);
    const request = {
      ...target(initial),
      action: "reply" as const,
      body: "I checked discounts as well.",
    };
    const [a, b] = await Promise.all([send(request), send(request)]);
    expect([a.status, b.status]).toContain("confirmed");
    expect(a.requestId).toBe(b.requestId);
    expect(await send(request)).toMatchObject({ status: "confirmed", requestId: a.requestId });
    await expect(send({ ...request, body: "Different reply" })).rejects.toMatchObject({
      status: 409,
    });
    await expect(
      reader.client.discussionAction({ ...key, action: "check", requestId: a.requestId }),
    ).rejects.toMatchObject({ status: 404 });
    expect(d.replies).toMatchObject([{ body: request.body, author: { id: 2 } }]);
    const after = await detail();
    expect(after.discussions.threads[0]?.notes.at(-1)?.body).toEqual(request.body);
    expect(await send({ ...target(after), action: "resolve" })).toMatchObject({
      status: "confirmed",
    });
    const resolved = await detail();
    expect(resolved.discussions.threads.map((t) => t.unresolved)).toEqual([
      false,
      true,
      true,
      true,
    ]);
    await expect(send({ ...target(resolved), action: "resolve" })).rejects.toMatchObject({
      status: 409,
    });
    expect(await send({ ...target(resolved), action: "reopen" })).toMatchObject({
      status: "confirmed",
    });
    expect((await detail()).discussions.threads[0]?.unresolved).toBe(true);
    expect(writes().map((c) => c.method)).toEqual(["POST", "PUT", "PUT"]);
    expect(
      writes().every((c) => c.authorization === "Bearer personal2" && c.redirect === "error"),
    ).toBe(true);
    const audit = (await db.pool.query("SELECT * FROM discussion_actions")).rows;
    expect(audit).toHaveLength(3);
    expect(JSON.stringify(audit)).not.toContain(request.body);
    expect((await send({ ...target(await detail()), action: "resolve" })).status).toBe("confirmed");
    expect(d.resolved).toBe(true);
    expect(models.requests).toHaveLength(0);
    expect((await db.pool.query("SELECT FROM tasks")).rowCount).toBe(0);
  });
  it("reconciles lost acknowledgements and blocks retries while delivery is ambiguous", async () => {
    const { send, detail, writes, d } = await setup();
    const request = {
      ...target(await detail()),
      action: "reply" as const,
      body: "Testing in isolation.",
    };
    d.transport = "lost";
    expect((await send(request)).status).toBe("confirmed");
    expect((await send({ ...target(await detail()), action: "resolve" })).status).toBe("confirmed");
    d.transport = "absent";
    const reopen = { ...target(await detail()), action: "reopen" as const };
    const uncertain = await send(reopen);
    expect(uncertain.status).toBe("uncertain");
    expect((await detail()).discussionActions?.pending).toEqual([uncertain]);
    expect(await send(reopen)).toEqual(uncertain);
    await expect(send({ ...reopen, requestId: randomUUID() })).rejects.toMatchObject({
      status: 409,
    });
    d.resolved = false;
    expect((await send({ ...key, action: "check", requestId: reopen.requestId })).status).toBe(
      "confirmed",
    );
    expect((await detail()).discussionActions?.pending).toEqual([]);
    expect(writes()).toHaveLength(3);
  });
  it("requires the current linked identity, public text, a current thread, access and writable project", async () => {
    const { detail, send, writes, reader, d, state, db } = await setup();
    const initial = await detail();
    const request = { ...target(initial), action: "reply" as const, body: "Looks good" };
    for (const body of ["hi\n /merge", "password=deliberatelyprivate", "\u200B/disclose"])
      await expect(send({ ...request, body })).rejects.toMatchObject({ status: 400 });
    await expect(
      send({ ...request, thread: { ...request.thread, id: "../abc" } }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(reader.client.discussionAction(request)).rejects.toMatchObject({ status: 403 });
    await expect(reader.client.discussionAction({ ...request, actor: 1 })).rejects.toMatchObject({
      status: 403,
    });
    d.changed = true;
    await expect(send(request)).rejects.toMatchObject({ status: 409 });
    d.changed = false;
    d.outdated = true;
    await expect(send(request)).rejects.toMatchObject({ status: 409 });
    d.outdated = false;
    d.removed = true;
    await expect(send(request)).rejects.toMatchObject({ status: 403 });
    d.removed = false;
    state.moveOn = "/discussions/abc";
    await expect(send(request)).rejects.toMatchObject({ status: 409 });
    state.target = "main";
    state.role = 10;
    await expect(send(request)).rejects.toMatchObject({ status: 403 });
    state.role = 20;
    await db.pool.query("UPDATE repos SET read_only=true");
    await expect(send(request)).rejects.toMatchObject({ status: 403 });
    await db.pool.query("UPDATE repos SET read_only=false");
    state.access = false;
    await expect(send(request)).rejects.toMatchObject({ status: 403 });
    state.access = true;
    expect(writes()).toHaveLength(0);
    d.transport = "rejected";
    const rejected = await send(request);
    expect(rejected.status).toBe("rejected");
    expect(JSON.stringify(rejected)).not.toContain("private reason");
    expect(await send(request)).toEqual(rejected);
    expect(writes()).toHaveLength(1);
  });
  it("keeps read-only review available by default", async () => {
    expect(loadEnv({}).AF_GITLAB_DISCUSSIONS).toBe(false);
    const { detail, send, writes, author, state } = await setup(false);
    const current = await detail();
    expect(current.discussionActions).toBeUndefined();
    const direct = await author.client.reviewDetail({ ...key, thread: "tax" });
    expect(direct.discussions.threads.map((t) => t.id)).toEqual(["abc", "tax"]);
    state.access = false;
    await expect(author.client.reviewDetail({ ...key, thread: "tax" })).rejects.toMatchObject({
      status: 403,
    });
    state.access = true;
    await expect(send({ ...target(current), action: "resolve" })).rejects.toMatchObject({
      status: 403,
    });
    expect(writes()).toHaveLength(0);
  });
});
