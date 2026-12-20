// @vitest-environment jsdom
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState, type ComponentProps } from "react";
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
const radio = (name: string) => screen.getByRole<HTMLInputElement>("radio", { name });

function setup(overrides: Partial<Props> = {}) {
  const onClose = vi.fn();
  const onComplete = vi.fn();
  const onStepChange = vi.fn();
  const onAccessChange = vi.fn();
  function Host() {
    const [access, setAccess] = useState<Props["access"]>("approved");
    const [step, setStep] = useState<Props["step"]>(0);
    return (
      <EnvironmentReview
        access={access}
        step={step}
        repositories={repositories}
        onAccessChange={(value) => {
          setAccess(value);
          onAccessChange(value);
        }}
        onStepChange={(value) => {
          setStep(value);
          onStepChange(value);
        }}
        onClose={onClose}
        onComplete={onComplete}
        {...overrides}
      />
    );
  }
  renderPage(<Host />);
  return { user: userEvent.setup(), onClose, onComplete, onAccessChange, onStepChange };
}

it("changes dependency access by keyboard and preserves it across review steps", async () => {
  const { user, onAccessChange, onStepChange, onComplete } = setup();
  screen.getByRole("region", { name: "Review dependency access" });
  expect(button("Previous review step").disabled).toBe(true);
  const mirror = radio("Approved pnpm mirror");
  expect(mirror.checked).toBe(true);
  mirror.focus();
  await user.keyboard("{ArrowUp}");
  expect(onAccessChange).toHaveBeenCalledWith("offline");
  expect(radio("Offline only").checked).toBe(true);
  await user.click(button("Next review step"));
  expect(onStepChange).toHaveBeenCalledWith(1);
  expect(document.activeElement).toBe(screen.getByRole("group", { name: "Review repositories" }));
  expect(button("Next review step").disabled).toBe(true);
  screen.getByText("2 of 2");
  await user.click(button("Previous review step"));
  expect(onStepChange).toHaveBeenCalledWith(0);
  expect(document.activeElement).toBe(
    screen.getByRole("group", { name: "Review dependency access" }),
  );
  expect(radio("Offline only").checked).toBe(true);
  await user.click(radio("Approved pnpm mirror"));
  expect(onAccessChange).toHaveBeenLastCalledWith("approved");
  expect(onComplete).not.toHaveBeenCalled();
});

it("shows the primary repository and distinguishes pinned commits, missing pins and uninspected additions", () => {
  setup({ step: 1 });
  screen.getByRole("region", { name: "Review repositories" });
  const [primary, missing, added] = screen.getAllByRole("listitem");
  within(primary!).getByText("team/payments");
  within(primary!).getByText("Primary");
  expect(within(primary!).getByText("01234567").title).toBe(sha);
  within(missing!).getByText("Commit unavailable");
  within(added!).getByText("Not inspected during setup");
  expect(screen.queryAllByText(/Pinned to/)).toHaveLength(1);
});

it.each([0, 1] as const)(
  "passes the decision for step %i to the parent without navigating or submitting",
  async (step) => {
    const { user, onStepChange, onClose, onComplete } = setup({ step });
    await user.click(button("Close review"));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onComplete).not.toHaveBeenCalled();
    await user.click(button("Skip"));
    expect(onComplete).toHaveBeenLastCalledWith(true);
    await user.click(button(step === 0 ? "Next" : "Finish review"));
    expect(onComplete).toHaveBeenLastCalledWith(false);
    expect(onStepChange).not.toHaveBeenCalled();
    expect(screen.getAllByRole<HTMLButtonElement>("button").every((b) => b.type === "button")).toBe(
      true,
    );
  },
);
