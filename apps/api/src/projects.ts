/** A person's projects, also in the two shapes that clients from before projects know. */

import {
  deleteProjectQuerySchema,
  ROUTES,
  saveChatProjectSchema,
  saveEnvironmentSchema,
  saveProjectSchema,
  type Project,
  type WorkspaceEnvironment,
} from "@af/core";
import type { FastifyInstance } from "fastify";
import type { Catalog } from "./catalog";
import { idParams, parse, userOf } from "./http";
import type { Service } from "./service";

export function registerProjects(
  api: FastifyInstance,
  { store }: Pick<Service, "store">,
  catalog: Catalog,
) {
  api.get(ROUTES.projects, (request) => store.projects(userOf(request)));
  api.post(ROUTES.projects, async (request) => {
    const user = userOf(request);
    const body = parse(saveProjectSchema, request.body);
    return store.saveProject(user, body, await catalog.forProject(user, body.repositories));
  });
  for (const path of ["/projects/:id", "/environments/:id"])
    api.delete(path, async (request) => {
      const { id } = parse(idParams, request.params);
      const { version } = parse(deleteProjectQuerySchema, request.query);
      await store.deleteProject(userOf(request), id, version);
      return { ok: true };
    });

  // Older clients refuse a project without repositories, and any field they do not know.
  const environment = (project: Project): WorkspaceEnvironment => {
    const { id, name, version, profile, repositories, instructions } = project;
    return { id, name, version, profile, repositories, ...(instructions && { instructions }) };
  };
  api.get("/environments", async (request) =>
    (await store.projects(userOf(request)))
      .filter((project) => project.repositories.length)
      .map(environment),
  );
  api.post("/environments", async (request) => {
    const user = userOf(request);
    const body = parse(saveEnvironmentSchema, request.body);
    const repos = await catalog.forProject(user, body.repositories);
    return environment(await store.saveProject(user, body, repos));
  });

  api.get("/chat-projects", async (request) => ({
    projects: await store.chatProjects(userOf(request)),
  }));
  api.post("/chat-projects", (request) =>
    store.saveChatProject(userOf(request), parse(saveChatProjectSchema, request.body)),
  );
  api.delete("/chat-projects/:id", async (request) => {
    await store.deleteChatProject(userOf(request), parse(idParams, request.params).id);
    return { ok: true };
  });
}
