import type {
  SaveSkillInput,
  Skill,
  SkillDraft,
  SkillDraftDecisionInput,
  SkillSummary,
} from "@af/core/api-contract";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useSession } from "@/lib/session";

const skillsKey = (user: string) => ["skills", user] as const;

/** The person's own skills, by name, without their instructions. */
export function useSkills(enabled = true) {
  const { client, user } = useSession();
  return useQuery({
    queryKey: skillsKey(user.id),
    queryFn: () => client.skills(),
    enabled,
    retry: false,
    staleTime: 30_000,
  });
}

/** One skill with its instructions, read anew each time it is opened. */
export function useSkill(id: string | undefined) {
  const { client, user } = useSession();
  return useQuery({
    queryKey: [...skillsKey(user.id), id],
    queryFn: () => client.skill(id!),
    enabled: !!id,
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: false,
  });
}

function useSkillMutation<Input>(
  run: (input: Input) => Promise<Skill>,
  apply: (list: SkillSummary[], result: Skill) => SkillSummary[],
) {
  const { user } = useSession();
  const cache = useQueryClient();
  const queryKey = skillsKey(user.id);
  return useMutation({
    mutationFn: run,
    // A list read before the change must not arrive after it.
    onMutate: () => cache.cancelQueries({ queryKey, exact: true }),
    onSuccess: (skill) => {
      cache.setQueryData<SkillSummary[]>(queryKey, (list) => list && apply(list, skill));
      // One that is open beside a chat shows the change.
      cache.setQueryData<Skill>([...queryKey, skill.id], (open) => open && skill);
    },
    onSettled: () => cache.invalidateQueries({ queryKey, exact: true }),
  });
}

export function useSaveSkill() {
  const { client } = useSession();
  return useSkillMutation(
    (skill: SaveSkillInput) => client.saveSkill(skill),
    (list, saved) =>
      [...list.filter(({ id }) => id !== saved.id), saved].sort((a, b) =>
        a.name < b.name ? -1 : 1,
      ),
  );
}

export function useDeleteSkill() {
  const { client } = useSession();
  return useSkillMutation(
    (id: string) => client.deleteSkill(id),
    (list, { id }) => list.filter((skill) => skill.id !== id),
  );
}

const draftsKey = (taskId: string) => ["skill-drafts", taskId] as const;

/** Skills the agent wrote in a chat, for its owner to save. */
export function useSkillDrafts(taskId: string) {
  const { client } = useSession();
  return useQuery({ queryKey: draftsKey(taskId), queryFn: () => client.skillDrafts(taskId) });
}

export function useDecideSkillDraft(taskId: string) {
  const { client, user } = useSession();
  const cache = useQueryClient();
  const queryKey = draftsKey(taskId);
  return useMutation({
    retry: false,
    mutationFn: (decision: SkillDraftDecisionInput) => client.decideSkillDraft(taskId, decision),
    onMutate: () => cache.cancelQueries({ queryKey }),
    onSuccess: (decided) => {
      cache.setQueryData<SkillDraft[]>(queryKey, (drafts) =>
        drafts?.map((draft) => (draft.id === decided.id ? decided : draft)),
      );
      if (decided.status === "saved")
        void cache.invalidateQueries({ queryKey: skillsKey(user.id) });
    },
    onSettled: () => cache.invalidateQueries({ queryKey }),
  });
}
