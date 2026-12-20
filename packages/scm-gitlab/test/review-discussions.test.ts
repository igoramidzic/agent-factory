import { expect, it, vi } from "vitest";
import { personalReviews } from "../src";

const pin = {
  project: 11,
  iid: 3,
  version: 4,
  head: "a".repeat(40),
  base: "b".repeat(40),
  start: "c".repeat(40),
  source: "fix",
  target: "main",
  state: "opened",
};
const url = "https://gitlab.test/nested";
const slug = "group/repo";
const route = url + "/api/v4/projects/11/merge_requests/3";
const me = { id: 7, username: "reader" };
const author = { id: 2, username: "reviewer" };

async function fixture() {
  const state = {
    role: 20,
    archived: false,
    author,
    body: "Check behavior",
    resolved: false,
    moved: false,
    edited: false,
    retarget: false,
    wrongId: false,
  };
  const transport = vi.fn<typeof fetch>(async (input) => {
    if (typeof input !== "string") throw Error("Expected GitLab URL");
    const path = input;
    if (path === url + "/api/v4/user") return Response.json(me);
    if (path === url + "/api/v4/projects/11")
      return Response.json({
        id: 11,
        web_url: url + "/" + slug,
        path_with_namespace: slug,
        archived: state.archived,
        permissions: { group_access: { access_level: state.role } },
      });
    const refs = { head_sha: pin.head, base_sha: pin.base, start_sha: pin.start };
    if (path === route)
      return Response.json({
        id: 77,
        iid: 3,
        project_id: 11,
        source_project_id: 11,
        target_project_id: 11,
        web_url: url + "/" + slug + "/-/merge_requests/3",
        author: state.author,
        sha: pin.head,
        diff_refs: refs,
        state: "opened",
        source_branch: pin.source,
        target_branch: state.retarget ? "changed" : pin.target,
      });
    if (path === route + "/versions?per_page=1")
      return Response.json([
        {
          id: 4,
          merge_request_id: 77,
          head_commit_sha: pin.head,
          base_commit_sha: pin.base,
          start_commit_sha: pin.start,
        },
      ]);
    const id = path.split("/").at(-1);
    if (path.startsWith(route + "/discussions/") && id) {
      const note = {
        id: Number(id),
        author,
        body: state.body,
        created_at: "2026-12-19T01:10:00Z",
        updated_at: state.edited ? "later" : "now",
        resolvable: true,
        resolved: state.resolved,
        position: {
          ...refs,
          head_sha: state.moved ? pin.start : pin.head,
          new_line: 5,
          new_path: "src/app.ts",
        },
      };
      return Response.json({
        id: state.wrongId ? "mismatch" : id,
        notes: [
          note,
          { ...note, id: 80, internal: true, body: "internal text" },
          { ...note, id: 81, system: true, body: "system event" },
        ],
      });
    }
    throw Error("unexpected request");
  });
  const reader = await personalReviews({ url, token: "personal", fetch: transport }, "7");
  const ref = async (id: string) => {
    const { thread } = await reader.discussion(pin, id, pin);
    return { id, version: thread.version! };
  };
  return { reader, ref, transport, state };
}

it("re-reads only the selected open threads and checks the revision again", async () => {
  const { reader, ref, transport, state } = await fixture();
  const choice = await Promise.all(["4", "2"].map(ref));
  transport.mockClear();
  const notes = await reader.selected(pin, choice);
  expect(notes.map((thread) => thread.notes.map((n) => n.id))).toEqual([[4], [2]]);
  expect(transport.mock.calls.map(([path]) => path)).toEqual([
    route + "/discussions/4",
    route + "/discussions/2",
    route + "/versions?per_page=1",
    route,
  ]);
  for (const [, options] of transport.mock.calls)
    expect(options).toMatchObject({
      method: "GET",
      redirect: "error",
      headers: { Authorization: "Bearer personal" },
    });
  expect(JSON.stringify(notes)).not.toMatch(/internal text|system event/);
  state.retarget = true;
  await expect(reader.selected(pin, choice)).rejects.toMatchObject({ status: 409 });
});

it("rejects stale, substituted, unsafe and oversized selections without partial results", async () => {
  const { reader, ref, state, transport } = await fixture();
  const initial = await ref("1");
  transport.mockClear();
  await expect(reader.selected(pin, [initial, initial])).rejects.toMatchObject({ status: 409 });
  await expect(reader.selected(pin, [{ ...initial, id: "../1" }])).rejects.toMatchObject({
    status: 409,
  });
  expect(transport).not.toHaveBeenCalled();
  for (const field of ["edited", "resolved", "wrongId"] as const) {
    state[field] = true;
    await expect(reader.selected(pin, [initial])).rejects.toMatchObject({ status: 409 });
    state[field] = false;
  }
  state.moved = true;
  await expect(reader.selected(pin, [await ref("1")])).rejects.toMatchObject({ status: 409 });
  state.moved = false;
  for (const body of ["x".repeat(4001), "password=secretvalue"]) {
    state.body = body;
    expect((await ref("1")).version).toBeUndefined();
    await expect(reader.selected(pin, [initial])).rejects.toMatchObject({ status: 409 });
  }
  state.body = "x".repeat(3999);
  await expect(
    reader.selected(pin, await Promise.all(["1", "2", "3", "4", "5", "6"].map(ref))),
  ).rejects.toMatchObject({ status: 413 });
});

it("separates permission to reply from permission to resolve and refuses changed projects", async () => {
  const { reader, state } = await fixture();
  expect(await reader.discussionAccess(pin, slug)).toEqual({
    actor: 7,
    login: "reader",
    canResolve: false,
  });
  state.author = me;
  expect((await reader.discussionAccess(pin, slug))?.canResolve).toBe(true);
  state.author = author;
  state.role = 30;
  expect((await reader.discussionAccess(pin, slug))?.canResolve).toBe(true);
  state.archived = true;
  expect(await reader.discussionAccess(pin, slug)).toBeNull();
  await expect(reader.discussionAccess(pin, "different/repo")).rejects.toMatchObject({
    status: 409,
  });
});
