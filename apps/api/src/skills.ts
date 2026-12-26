import {
  ROUTES,
  saveSkillSchema,
  sensitive,
  type SaveSkill,
  type Skill,
  type Task,
} from "@af/core";
import type { PgStore } from "@af/db";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { HttpError } from "./errors";

const params = z.object({ id: z.uuid() });

function refuseSecrets({ description, instructions }: SaveSkill) {
  if (sensitive.test(description) || sensitive.test(instructions))
    throw new HttpError(
      400,
      "invalid_request",
      "This looks like it contains a credential. A skill goes to the model whenever you use it, so keep secrets out.",
    );
}

/** A person's own skills. Nobody else can list, read or change them. */
export function registerSkills(
  api: FastifyInstance,
  options: {
    store: Pick<PgStore, "skills" | "saveSkill" | "skillDrafts">;
    userOf: (request: FastifyRequest) => string;
    ownTask: (request: FastifyRequest) => Promise<Task>;
    parse: <T>(schema: z.ZodType<T>, value: unknown) => T;
  },
) {
  const { store, userOf, ownTask, parse } = options;
  api.addHook("onSend", async (_request, reply) => {
    reply.header("cache-control", "private, no-store");
  });

  api.get(ROUTES.skills, async (request) => ({ skills: await store.skills.list(userOf(request)) }));

  api.post(ROUTES.skills, async (request): Promise<Skill> => {
    const skill = parse(saveSkillSchema, request.body);
    refuseSecrets(skill);
    return store.saveSkill(userOf(request), skill);
  });

  // For the answers from before a skill's text was a part of them.
  api.get("/tasks/:id/skill-drafts", async (request) =>
    store.skillDrafts.list((await ownTask(request)).id),
  );

  api.get("/me/skills/:id", (request) =>
    store.skills.read(userOf(request), parse(params, request.params).id),
  );

  api.delete("/me/skills/:id", (request) =>
    store.skills.delete(userOf(request), parse(params, request.params).id),
  );
}
