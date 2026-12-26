import { ROUTES, saveSkillSchema, sensitive, type SaveSkill, type Skill } from "@af/core";
import type { FastifyInstance } from "fastify";
import { HttpError } from "./errors";
import { idParams, parse, userOf } from "./http";
import type { Service } from "./service";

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
  { store, ownTask }: Pick<Service, "store" | "ownTask">,
) {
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
    store.skills.read(userOf(request), parse(idParams, request.params).id),
  );

  api.delete("/me/skills/:id", (request) =>
    store.skills.delete(userOf(request), parse(idParams, request.params).id),
  );
}
