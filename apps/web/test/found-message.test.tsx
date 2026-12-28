// @vitest-environment jsdom
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useLayoutEffect, useState } from "react";
import { useNavigate, useSearchParams } from "react-router";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { foundState, useFoundMessage } from "../src/hooks/use-found-message";
import { renderPage } from "./render";

const highlights = new Map<string, Set<Range>>();
beforeEach(() => {
  vi.stubGlobal("CSS", { highlights });
  vi.stubGlobal(
    "Highlight",
    class extends Set<Range> {
      constructor(...ranges: Range[]) {
        super(ranges);
      }
    },
  );
  // jsdom lays nothing out. Each message is 100 tall, and its words are 40 into it.
  const top = (element: Element | null) => Number(element?.getAttribute("data-top") ?? 0);
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    return new DOMRect(0, top(this), 100, 100);
  });
  Range.prototype.getBoundingClientRect = function () {
    const message = this.startContainer.parentElement!.closest("[data-message]");
    return new DOMRect(0, top(message) + (message?.hasAttribute("data-cut") ? 140 : 40), 100, 20);
  };
});
afterEach(() => {
  vi.restoreAllMocks();
  highlights.clear();
});

const marked = () => [...(highlights.get("found") ?? [])].map(String);

function Chat({ showAt }: { showAt: (top: number) => void }) {
  const [scroller, setScroller] = useState<HTMLElement | null>(null);
  const [ready, setReady] = useState(false);
  const [, setSearch] = useSearchParams();
  const navigate = useNavigate();
  useFoundMessage("chat", ready, { scroller, showAt });
  useLayoutEffect(() => {
    if (scroller) Object.defineProperty(scroller, "clientHeight", { value: 200 });
  }, [scroller]);
  const find =
    (seq: number, text: string, chatId = "chat") =>
    () =>
      void navigate("/", { state: foundState({ chatId, seq, text }) });
  return (
    <>
      <button onClick={() => setReady(true)}>Load</button>
      <button onClick={find(7, "trigram index")}>Find answer</button>
      <button onClick={find(0, "hidden")}>Find cut</button>
      <button onClick={find(9, "folded")}>Find folded</button>
      <button onClick={find(7, "trigram", "other")}>Find elsewhere</button>
      <button onClick={() => setSearch({ agent: "a" }, { replace: true })}>Open agent</button>
      <div ref={setScroller}>
        {ready && (
          <>
            <div data-message={0} data-top={0} data-cut="">
              The hidden rest
            </div>
            <div data-message={7} data-top={500}>
              <span className="sr-only">Trigram index</span>
              <p>
                Add a <b>TRI</b>gram
                {"\n"}
                <i>index</i>. A trigram index is small.
              </p>
            </div>
          </>
        )}
      </div>
    </>
  );
}

function open() {
  const showAt = vi.fn();
  renderPage(<Chat showAt={showAt} />);
  const user = userEvent.setup();
  return { showAt, press: (name: string) => user.click(screen.getByRole("button", { name })) };
}

it("waits for the conversation, then shows the words and marks each place", async () => {
  const { showAt, press } = open();
  await press("Find answer");
  expect(showAt).not.toHaveBeenCalled();
  await press("Load");
  expect(showAt).toHaveBeenCalledExactlyOnceWith(490);
  expect(marked()).toEqual(["TRIgram\nindex", "trigram index"]);

  // The chat's own changes of its address leave the reader where they are.
  await press("Open agent");
  expect(showAt).toHaveBeenCalledOnce();
  expect(marked()).toEqual([]);

  // Going to it again shows it again.
  await press("Find answer");
  expect(showAt).toHaveBeenCalledTimes(2);
});

it("shows the message itself where the words are out of sight or folded away", async () => {
  const { showAt, press } = open();
  await press("Load");
  await press("Find cut");
  expect(showAt).toHaveBeenLastCalledWith(-50);
  await press("Find folded");
  expect(showAt).toHaveBeenLastCalledWith(450);
  expect(marked()).toEqual([]);
});

it("leaves a message of another chat alone", async () => {
  const { showAt, press } = open();
  await press("Load");
  await press("Find elsewhere");
  expect(showAt).not.toHaveBeenCalled();
});
