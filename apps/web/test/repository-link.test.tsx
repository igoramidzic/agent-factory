import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { RepositoryLink } from "../src/components/repository-link";
import { taskRepoUrl, taskTarget } from "../src/lib/format";

it("uses the picker path and opens the project in a separate tab", () => {
  const label = taskTarget({ tla: "gitlab-12345678", repo: "tools", repoSlug: "org/Team/tools" });
  expect(label).toBe("org/Team/tools");
  const html = renderToStaticMarkup(
    <RepositoryLink label={label!} url="https://gitlab.example.test/org/Team/tools" />,
  );
  expect(html).toContain('href="https://gitlab.example.test/org/Team/tools"');
  expect(html).toContain('target="_blank"');
});

it("falls back to plain text for older tasks and local repositories", () => {
  expect(taskTarget({ tla: "DEV", repo: "tools", repoSlug: null })).toBe("DEV/tools");
  expect(taskTarget({ tla: "DEV", repo: "tools", repoSlug: "~/code/tools" })).toBe("DEV/tools");
  expect(renderToStaticMarkup(<RepositoryLink label="DEV/tools" url={undefined} />)).not.toContain(
    "href",
  );
});

it("uses a clean project link for HTTPS clone URLs on older servers", () => {
  const task = {
    tla: "DEV",
    repo: "tools",
    repoSlug: "https://user:pass@git.example.test/org/tools.git?token=value",
  };
  expect(taskTarget(task)).toBe("org/tools");
  expect(taskRepoUrl(task)).toBe("https://git.example.test/org/tools");
  expect(taskRepoUrl({ ...task, repoUrl: null })).toBeNull();
});
