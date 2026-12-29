// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { stretches } from "../src/web/components/bars";
import { Change, ShareChange } from "../src/web/components/change";
import { durationTicks } from "../src/web/lib/scale";
import { timeOf } from "../src/web/lib/periods";

afterEach(cleanup);
const [SECOND, MINUTE, HOUR] = [1000, 60_000, 3_600_000];

describe("the axis of a time", () => {
  it("has round times up to the highest", () => {
    expect(durationTicks(0)).toEqual([0, SECOND]);
    expect(durationTicks(350)).toEqual([0, 100, 200, 300, 400]);
    expect(durationTicks(95 * SECOND)).toEqual([0, 30, 60, 90, 120].map((at) => at * SECOND));
    expect(durationTicks(5 * MINUTE)).toEqual([0, 2, 4, 6].map((at) => at * MINUTE));
    // Beyond days there is no list of steps any more.
    expect(durationTicks(200 * HOUR)).toEqual([0, 72, 144, 216].map((at) => at * HOUR));
  });
});

describe("a line", () => {
  it("breaks where nothing was measured", () => {
    const runs = stretches([null, 5, 6, null, 7, null]);
    expect(runs.map((run) => run.map(({ index, value }) => [index, value]))).toEqual([
      [
        [1, 5],
        [2, 6],
      ],
      [[4, 7]],
    ]);
    expect(stretches([])).toEqual([]);
  });
});

describe("the time of a report", () => {
  it("is the usual one where the address has none, or one that does not exist", () => {
    expect(timeOf({ get: () => undefined }, "4w")).toMatchObject({ last: 28, unit: "day" });
    expect(timeOf({ get: () => "9y" }, "12w")).toMatchObject({ last: 12, unit: "week" });
    expect(timeOf({ get: () => "7d" }, "12w")).toMatchObject({ last: 7, unit: "day" });
  });
});

describe("a number against the one before", () => {
  const said = (now: number | null, before: number | null) => {
    const { container } = render(<Change now={now} before={before} />);
    return container.textContent;
  };

  it("says by how much it changed", () => {
    expect(said(150, 100)).toBe("Up 50% from 100");
    expect(said(50, 100)).toBe("Down 50% from 100");
    expect(said(100, 100)).toBe("As much as before");
    expect(said(900, 100)).toBe("Up from 100");
    expect(said(5, 0)).toBe("None in the time before");
    expect(said(0, 0)).toBe("");
    expect(said(null, 4)).toBe("");
  });

  it("calls a share better or worse only where that is more than chance", () => {
    const before = { count: 40, of: 100 };
    render(<ShareChange now={{ count: 4, of: 100 }} before={before} better="down" />);
    expect(screen.getByText("Down from 40%").className).toContain("positive");
    cleanup();
    render(<ShareChange now={{ count: 4, of: 100 }} before={before} better="up" />);
    expect(screen.getByText("Down from 40%").className).toContain("negative");
    cleanup();
    render(<ShareChange now={{ count: 3, of: 10 }} before={before} better="up" />);
    expect(screen.getByText("40% before, too close to tell").className).toBe("block");
  });
});
