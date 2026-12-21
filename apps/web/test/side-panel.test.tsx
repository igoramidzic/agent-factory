// @vitest-environment jsdom
import { fireEvent, render, screen } from "@testing-library/react";
import { FileDiffIcon, GitPullRequestIcon } from "lucide-react";
import { expect, it, vi } from "vitest";
import "./dom";
import { SidePanel } from "../src/components/side-panel";

function panel() {
  const onCloseTab = vi.fn();
  const onSelect = vi.fn();
  render(
    <SidePanel
      tabs={[
        { id: "changes", label: "Changes", icon: FileDiffIcon },
        { id: "requests", label: "Requests", icon: GitPullRequestIcon },
      ]}
      active="changes"
      onSelect={onSelect}
      onCloseTab={onCloseTab}
      full={false}
      onFull={vi.fn()}
      onClose={vi.fn()}
    >
      <p>Body</p>
    </SidePanel>,
  );
  return { onCloseTab, onSelect };
}

it("closes a tab on a middle click", () => {
  const { onCloseTab, onSelect } = panel();

  fireEvent(
    screen.getByRole("tab", { name: "Requests" }),
    new MouseEvent("auxclick", { bubbles: true, button: 1 }),
  );

  expect(onCloseTab).toHaveBeenCalledExactlyOnceWith("requests");
  expect(onSelect).not.toHaveBeenCalled();
});

it("leaves a tab open on a right click", () => {
  const { onCloseTab } = panel();

  fireEvent(
    screen.getByRole("tab", { name: "Requests" }),
    new MouseEvent("auxclick", { bubbles: true, button: 2 }),
  );

  expect(onCloseTab).not.toHaveBeenCalled();
});
