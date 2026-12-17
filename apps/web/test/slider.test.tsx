// @vitest-environment jsdom
import { fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { expect, it, vi } from "vitest";
import { Slider } from "../src/components/ui/slider";
import "./dom";

function Harness({ onChange }: { onChange: (step: number) => void }) {
  const [value, setValue] = useState(0);
  return (
    <Slider
      label="Level"
      max={4}
      value={value}
      onChange={(step) => {
        onChange(step);
        setValue(step);
      }}
    />
  );
}

it("follows the pointer freely and snaps to the nearest step on release", () => {
  // Radix only follows moves while it holds the pointer.
  Element.prototype.hasPointerCapture = () => true;
  const onChange = vi.fn();
  const { container } = render(<Harness onChange={onChange} />);
  const root = container.querySelector<HTMLElement>("[data-slot=slider]")!;
  root.getBoundingClientRect = () => ({ left: 0, width: 400, top: 0, height: 36 }) as DOMRect;
  const thumb = screen.getByRole("slider", { name: "Level" });

  fireEvent.pointerDown(root, { pointerId: 1, clientX: 0, button: 0 });
  fireEvent.pointerMove(root, { pointerId: 1, clientX: 140 });
  // Between steps 1 and 2: shown where the pointer is, valued at the nearest step.
  expect(root.hasAttribute("data-dragging")).toBe(true);
  expect(thumb.getAttribute("aria-valuenow")).toBe("1");
  expect(onChange).toHaveBeenLastCalledWith(1);
  fireEvent.pointerMove(root, { pointerId: 1, clientX: 260 });
  expect(onChange).toHaveBeenLastCalledWith(3);
  fireEvent.pointerUp(root, { pointerId: 1, clientX: 260 });
  expect(root.hasAttribute("data-dragging")).toBe(false);
  expect(thumb.getAttribute("aria-valuenow")).toBe("3");
  expect(onChange).toHaveBeenCalledTimes(2);
});

it("moves whole steps from the keyboard", () => {
  const onChange = vi.fn();
  render(<Harness onChange={onChange} />);
  const thumb = screen.getByRole("slider", { name: "Level" });
  fireEvent.keyDown(thumb, { key: "ArrowRight" });
  fireEvent.keyDown(thumb, { key: "End" });
  fireEvent.keyDown(thumb, { key: "ArrowRight" });
  fireEvent.keyDown(thumb, { key: "Home" });
  expect(onChange.mock.calls).toEqual([[1], [4], [0]]);
  expect(thumb.getAttribute("aria-valuenow")).toBe("0");
});
