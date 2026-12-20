// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { Link, MemoryRouter, Route, Routes } from "react-router";
import { expect, it, vi } from "vitest";
import { Composer, ComposerDock } from "../src/components/composer-dock";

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
        footer={<button type="submit">Send</button>}
      />
      <Link to={name === "New chat" ? "/chat" : "/"}>Go</Link>
    </main>
  );
}

it("carries one chat box between pages and slides the setup card away", async () => {
  const user = userEvent.setup();
  const sent = vi.fn<(page?: string) => void>();
  render(
    <MemoryRouter>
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
      </ComposerDock>
    </MemoryRouter>,
  );
  const box = screen.getByRole("textbox", { name: "New chat box" });
  // The box sits where the page put it.
  expect(screen.getByRole("main").contains(box)).toBe(true);
  const setup = screen.getByText("Project").closest("[inert]");
  expect(setup).toBeNull();

  await user.click(screen.getByRole("link", { name: "Go" }));
  await screen.findByRole("heading", { name: "Chat" });
  // Not another box: the same one, now named for the chat and inside its page.
  expect(screen.getByRole("textbox", { name: "Chat box" })).toBe(box);
  expect(screen.getByRole("main").contains(box)).toBe(true);
  // The card stays only while it slides away, out of reach.
  expect(screen.getByText("Project").closest("[inert]")).not.toBeNull();

  // Enter on an empty box sends nothing; with words it goes to this page.
  await user.type(box, "{Enter}");
  expect(sent).not.toHaveBeenCalled();
  await user.type(box, "Hello{Enter}");
  expect(sent).toHaveBeenCalledWith("chat");
});
