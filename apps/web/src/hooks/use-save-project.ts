import type { Project } from "@af/core/api-contract";
import { useQueryClient } from "@tanstack/react-query";
import { resolveRepositories } from "@/components/chat-repositories";
import { projectsKey } from "@/hooks/use-projects";
import type { ProjectValues } from "@/lib/projects";
import { useSession } from "@/lib/session";
import { CATALOG } from "@/hooks/use-workspace";

const byName = (a: Project, b: Project) => a.name.localeCompare(b.name);

/** Creates a project, or replaces `project`, and shows the result wherever projects are listed. */
export function useSaveProject() {
  const { client, user } = useSession();
  const cache = useQueryClient();
  return async (values: ProjectValues, project?: Pick<Project, "id" | "version">) => {
    const queryKey = projectsKey(user.id);
    try {
      const { current, refs } = await resolveRepositories(client, values.choices);
      cache.setQueryData(CATALOG, current);
      const instructions = values.instructions.trim();
      const saved = await client.saveProject({
        ...(project && { id: project.id, version: project.version }),
        name: values.name.trim(),
        profile: values.profile,
        repositories: refs,
        ...(instructions && { instructions }),
      });
      cache.setQueryData<Project[]>(queryKey, (prev = []) =>
        [...prev.filter((entry) => entry.id !== saved.id), saved].sort(byName),
      );
      return saved;
    } finally {
      // After a refused save too: the project may have changed or gone.
      void cache.invalidateQueries({ queryKey });
    }
  };
}
