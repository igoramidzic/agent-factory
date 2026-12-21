// @vitest-environment jsdom
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { type ComponentProps } from "react";
import { expect, it, vi } from "vitest";
import { EnvironmentReview } from "../src/components/environment-review";
import { renderPage } from "./render";

type Props = ComponentProps<typeof EnvironmentReview>;
const sha = "0123456789abcdef0123456789abcdef01234567";
const repositories = [
  { slug: "team/payments", primary: true, inspected: true, sha },
  { slug: "team/api", primary: false, inspected: true },
  { slug: "team/ui", primary: false, inspected: false },
];

const button = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });
function setup(overrides: Partial<Props> = {}) {
  const onClose = vi.fn();
  const onComplete = vi.fn();
  renderPage(
    <EnvironmentReview
      repositories={repositories}
      onClose={onClose}
      onComplete={onComplete}
      {...overrides}
    />,
  );
  return { user: userEvent.setup(), onClose, onComplete };
}
it("focuses repository review and omits retired network choices", () => {
  setup();
  expect(document.activeElement).toBe(screen.getByRole("group", { name: "Review repositories" }));
  expect(screen.queryByRole("radio")).toBeNull();
});

it("shows the primary repository and distinguishes pinned commits, missing pins and uninspected additions", () => {
  setup();
  screen.getByRole("region", { name: "Review repositories" });
  const [primary, missing, added] = screen.getAllByRole("listitem");
  within(primary!).getByText("team/payments");
  within(primary!).getByText("Primary");
  expect(within(primary!).getByText("01234567").title).toBe(sha);
  within(missing!).getByText("Commit unavailable");
  within(added!).getByText("Not inspected during setup");
  expect(screen.queryAllByText(/Pinned to/)).toHaveLength(1);
});

it("passes the decision to the parent without navigating or submitting", async () => {
  const { user, onClose, onComplete } = setup();
  await user.click(button("Close review"));
  expect(onClose).toHaveBeenCalledTimes(1);
  expect(onComplete).not.toHaveBeenCalled();
  await user.click(button("Skip"));
  expect(onComplete).toHaveBeenLastCalledWith(true);
  await user.click(button("Finish review"));
  expect(onComplete).toHaveBeenLastCalledWith(false);

  expect(screen.getAllByRole<HTMLButtonElement>("button").every((b) => b.type === "button")).toBe(
    true,
  );
});
