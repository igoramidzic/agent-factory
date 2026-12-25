import { ROUTES, saveSkillSchema, sensitive, type Skill } from "@af/core";
import type { PgStore } from "@af/db";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { HttpError } from "./errors";

const params = z.object({ id: z.uuid() });

/** A person's own skills. Nobody else can list, read or change them. */
export function registerSkills(
  api: FastifyInstance,
  options: {
    store: Pick<PgStore, "skills" | "saveSkill">;
    userOf: (request: FastifyRequest) => string;
    parse: <T>(schema: z.ZodType<T>, value: unknown) => T;
  },
) {
  const { store, userOf, parse } = options;
  api.addHook("onSend", async (_request, reply) => {
    reply.header("cache-control", "private, no-store");
  });

  api.get(ROUTES.skills, async (request) => ({ skills: await store.skills.list(userOf(request)) }));

  api.post(ROUTES.skills, async (request): Promise<Skill> => {
    const skill = parse(saveSkillSchema, request.body);
    if (sensitive.test(skill.description) || sensitive.test(skill.instructions))
      throw new HttpError(
        400,
        "invalid_request",
        "This looks like it contains a credential. A skill goes to the model whenever you use it, so keep secrets out.",
      );
    return store.saveSkill(userOf(request), skill);
  });

  api.get("/me/skills/:id", (request) =>
    store.skills.read(userOf(request), parse(params, request.params).id),
  );

  api.delete("/me/skills/:id", (request) =>
    store.skills.delete(userOf(request), parse(params, request.params).id),
  );
}
