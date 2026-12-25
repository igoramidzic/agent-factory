// @vitest-environment jsdom
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { renderPage } from "./render";
import { Link, Route, Routes } from "react-router";
import { expect, it, vi } from "vitest";
import { Composer, ComposerDock, type ComposerConfig } from "../src/components/composer-dock";

function Page({ name, setup, onSend }: { name: string; setup?: string; onSend: () => void }) {
  const [text, setText] = useState("");
  return (
    <main>
      <h1>{name}</h1>
      <Composer
        name={name}
        label={name + " box"}
        placeholder="Say something"
        value={text}
        onChange={setText}
        onSend={onSend}
        setup={setup && <p>{setup}</p>}
        // As the pages do: a chat under way has the slim box, with where it works below.
        slim={!setup}
        place={!setup && <p>Works in main</p>}
        footer={<button type="submit">Send</button>}
      />
      <Link to={name === "New chat" ? "/chat" : "/"}>Go</Link>
    </main>
  );
}

it("carries one chat box between pages and leaves the setup card behind", async () => {
  const user = userEvent.setup();
  const sent = vi.fn<(page?: string) => void>();
  renderPage(
    <ComposerDock>
      <Routes>
        <Route path="/" element={<Page name="New chat" setup="Project" onSend={sent} />} />
        <Route
          path="/chat"
          element={
            <Page
              name="Chat"
              onSend={() => {
                sent("chat");
              }}
            />
          }
        />
      </Routes>
    </ComposerDock>,
    { path: "*" },
  );
  const box = screen.getByRole("textbox", { name: "New chat box" });
  // The box sits where the page put it.
  expect(screen.getByRole("main").contains(box)).toBe(true);
  screen.getByText("Project");

  await user.click(screen.getByRole("link", { name: "Go" }));
  await screen.findByRole("heading", { name: "Chat" });
  // Not another box: the same one, now named for the chat and inside its page.
  expect(screen.getByRole("textbox", { name: "Chat box" })).toBe(box);
  expect(screen.getByRole("main").contains(box)).toBe(true);
  expect(screen.queryByText("Project")).toBeNull();
  screen.getByText("Works in main");

  // Enter on an empty box sends nothing; with words it goes to this page.
  await user.type(box, "{Enter}");
  expect(sent).not.toHaveBeenCalled();
  await user.type(box, "Hello{Enter}");
  expect(sent).toHaveBeenCalledWith("chat");
});

it("keeps the last chat's controls while the next chat arrives", async () => {
  const user = userEvent.setup();
  const box = (props: Partial<ComposerConfig>) => (
    <Composer
      name="Chat"
      label="Message"
      placeholder="Say something"
      value=""
      onChange={() => undefined}
      onSend={() => undefined}
      footer={<button type="button">Fast model</button>}
      {...props}
    />
  );
  renderPage(
    <ComposerDock>
      <Routes>
        <Route path="/" element={<main key="first">{box({})}</main>} />
        <Route
          path="/next"
          element={<main key="next">{box({ held: true, readOnly: true, footer: null })}</main>}
        />
        <Route
          path="/ready"
          element={
            <main key="ready">{box({ footer: <button type="button">Careful model</button> })}</main>
          }
        />
      </Routes>
      <Link to="/next">Next</Link>
      <Link to="/ready">Ready</Link>
    </ComposerDock>,
    { path: "*" },
  );
  const input = screen.getByRole("textbox", { name: "Message" });
  expect(input.className).not.toContain("placeholder:opacity-0");
  await user.click(screen.getByRole("link", { name: "Next" }));
  // Nor does it say anything until it is known what to say.
  expect(input.className).toContain("placeholder:opacity-0");
  // Shown as it was, but it belongs to the chat that was left.
  expect(screen.getByText("Fast model").closest("[inert]")).not.toBeNull();
  await user.click(screen.getByRole("link", { name: "Ready" }));
  expect(screen.getByText("Careful model").closest("[inert]")).toBeNull();
  expect(screen.queryByText("Fast model")).toBeNull();
  expect(input.className).not.toContain("placeholder:opacity-0");
  expect(screen.getByRole("textbox", { name: "Message" })).toBe(input);
});

it("keeps the context meter between chats until the next chat's is known", async () => {
  const user = userEvent.setup();
  const context = (used: number) => ({
    role: "author" as const,
    used,
    limit: 100,
    estimated: false,
    compacting: false,
    instructions: 0,
    messages: used,
    agent: 0,
    tools: 0,
  });
  const page = (key: string, props: Partial<ComposerConfig>) => (
    <main key={key}>
      <Composer
        name="Chat"
        label="Message"
        placeholder="Say something"
        value=""
        onChange={() => undefined}
        onSend={() => undefined}
        {...props}
      />
    </main>
  );
  renderPage(
    <ComposerDock>
      <Routes>
        <Route path="/" element={page("first", { context: context(20) })} />
        <Route path="/held" element={page("held", { held: true, readOnly: true })} />
        <Route path="/settling" element={page("settling", { settling: true })} />
        <Route path="/ready" element={page("ready", { context: context(60) })} />
        <Route path="/none" element={page("none", {})} />
      </Routes>
      {["held", "settling", "ready", "none"].map((to) => (
        <Link key={to} to={"/" + to}>
          {to}
        </Link>
      ))}
    </ComposerDock>,
    { path: "*" },
  );
  const meter = screen.getByLabelText(/20% used/);
  for (const to of ["held", "settling"]) {
    await user.click(screen.getByRole("link", { name: to }));
    expect(screen.getByLabelText(/20% used/)).toBe(meter);
    // Its numbers are the last chat's, so they can't be opened.
    expect(meter.closest("[inert]")).not.toBeNull();
  }
  await user.click(screen.getByRole("link", { name: "ready" }));
  // The same ring, so it moves to its new value.
  expect(screen.getByRole("button", { name: /60% used/ })).toBe(meter);
  await user.click(screen.getByRole("link", { name: "none" }));
  expect(screen.queryByLabelText(/context window/)).toBeNull();
});
