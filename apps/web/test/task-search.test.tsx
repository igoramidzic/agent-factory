import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router";
import { expect, it } from "vitest";
import { TaskSearch } from "../src/components/task-search";

function toolbarSearch(path: string) {
  return renderToStaticMarkup(
    <MemoryRouter initialEntries={[path]}>
      <TaskSearch />
    </MemoryRouter>,
  );
}

it("restores the toolbar search from a filtered task list link", () => {
  const html = toolbarSearch("/tasks?filter=active&q=export+orders&scope=mine");
  expect(html).toContain('aria-label="Search tasks"');
  expect(html).toContain('value="export orders"');
});

it("keeps the task list search out of other toolbars", () => {
  expect(toolbarSearch("/tasks/123")).toBe("");
  expect(toolbarSearch("/containers")).toBe("");
});
