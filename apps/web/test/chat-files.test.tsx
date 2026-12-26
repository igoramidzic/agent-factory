// @vitest-environment jsdom
import { ApiError, type AgentFactoryClient } from "@af/client/browser";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { strToU8, zipSync } from "fflate";
import { Route, Routes } from "react-router";
import { expect, it, vi } from "vitest";
import { ComposerDock, ComposerForm } from "../src/components/composer-dock";
import { SentFiles } from "../src/components/chat-files";
import type { ChatFiles } from "../src/hooks/use-chat-files";
import { prepareFile } from "../src/lib/chat-files";
import { TasksPage } from "../src/pages/tasks";
import { TaskPage } from "../src/pages/task";
import { renderPage } from "./render";
import { taskDetail } from "./task-detail";

const text = new File(["First line\nSecond line"], "brief.md", { type: "text/plain" });
const button = (name: string) => screen.getByRole("button", { name });
const transfer = (...files: File[]) => ({ dataTransfer: { files, types: ["Files"] } });
const ticket = (id: string) => ({ id, expiresAt: new Date(Date.now() + 3600000).toISOString() });
function slowUpload() {
  let resolve!: (value: ReturnType<typeof ticket>) => void;
  const promise = new Promise<ReturnType<typeof ticket>>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function setup(
  images = true,
  messageFiles?: AgentFactoryClient["messageFiles"],
  prompt = "Compare these",
  followUp = "One more",
) {
  const task = taskDetail({
    workflow: "conversation",
    prompt,
    status: "completed",
    chat: { autoSelectAvailable: true, repositories: [], execute: false, edit: false, images },
  });
  const create = vi.fn<AgentFactoryClient["createConversation"]>(async () => task);
  const follow = vi.fn<AgentFactoryClient["sendMessage"]>(async () => task);
  const upload = vi.fn<AgentFactoryClient["uploadChatFile"]>(async (file) =>
    ticket(file.name + "-id"),
  );
  const discard = vi.fn<AgentFactoryClient["discardChatUpload"]>(async () => {});
  const user = userEvent.setup();
  const { unmount } = renderPage(
    <ComposerDock>
      <main>
        <Routes>
          <Route path="/" element={<TasksPage />} />
          <Route path="/c/:id" element={<TaskPage />} />
        </Routes>
      </main>
    </ComposerDock>,
    {
      path: "*",
      client: {
        catalog: async () => ({
          tlas: [],
          workspaceEnvironments: true,
          projects: true,
          chatWorkspace: true,
          autoSelectAvailable: true,
          chatModes: true,
          taskModels: { default: "model", available: ["model"] },
          imageModels: images ? ["model"] : [],
        }),
        projects: async () => [],
        createConversation: create,
        sendMessage: follow,
        uploadChatFile: upload,
        discardChatUpload: discard,
        getTask: async () => task,
        messageFiles:
          messageFiles ??
          (async (id, seq) => {
            expect(id).toBe(task.id);
            return seq === 1
              ? [
                  { kind: "text", name: "brief.md", text: "First line\nSecond line" },
                  { kind: "text", name: "rows.csv", text: "line,item" },
                ]
              : [{ kind: "image", name: "plan.png", png: "AAAA" }];
          }),
        listEvents: async () => ({
          events: [
            {
              type: "task.created",
              payload: { fileCount: 2 },
              seq: 1,
              taskId: task.id,
              createdAt: task.createdAt,
            },
            {
              type: "user.message",
              payload: { text: followUp, fileCount: 1 },
              seq: 2,
              taskId: task.id,
              createdAt: task.createdAt,
            },
          ],
        }),
        async *streamEvents() {
          yield* [];
        },
      },
    },
  );
  await screen.findByRole("button", { name: "No project" });
  return {
    user,
    create,
    follow,
    upload,
    discard,
    unmount,
    input: screen.getByRole("textbox"),
    picker: screen.getByLabelText("Choose files"),
  };
}

it("drops on the page, previews and removes files, and keeps sent content out of the draft", async () => {
  const { user, create, follow, input, picker, upload, discard } = await setup();
  const heading = screen.getByRole("heading");
  fireEvent.dragEnter(heading, { dataTransfer: { types: ["text/plain"] } });
  expect(screen.queryByText("Drop files to attach")).toBeNull();
  const drag = transfer(text);
  fireEvent.dragEnter(heading, drag);
  expect(fireEvent.dragOver(heading, drag)).toBe(false);
  // The frame is laid over the page, which holds it only for as long as it shows.
  const page = screen.getByText("Drop files to attach").closest("[role=status]")!.parentElement!
    .parentElement!;
  expect(page.style.position).toBe("relative");
  fireEvent.dragLeave(heading);
  expect(screen.queryByText("Drop files to attach")).toBeNull();
  expect(page.style.position).toBe("");
  fireEvent.dragEnter(heading, drag);
  expect(fireEvent.drop(heading, drag)).toBe(false);
  await screen.findByRole("button", { name: "Remove brief.md" });
  expect(button("Preview brief.md").textContent).toContain("First line");
  expect(screen.queryByText("Drop files to attach")).toBeNull();
  await user.click(button("Preview brief.md"));
  expect(screen.getByRole("dialog").textContent).toContain("First line\nSecond line");
  await user.keyboard("{Escape}");
  const csv = new File(["line,item"], "rows.csv");
  await user.upload(picker, [csv, new File(["const a = 1"], "a.ts")]);
  await user.click(await screen.findByRole("button", { name: "Remove a.ts" }));
  expect(discard).toHaveBeenCalledWith("a.ts-id");
  expect(upload.mock.calls.map(([file]) => file)).toEqual([
    { kind: "text", name: "brief.md", text: "First line\nSecond line" },
    { kind: "text", name: "rows.csv", text: "line,item" },
    { kind: "text", name: "a.ts", text: "const a = 1" },
  ]);
  await user.type(input, "Compare these");
  expect(JSON.stringify(localStorage)).not.toMatch(/brief.md|First line|line,item/);
  create.mockRejectedValueOnce(new Error("Connection lost"));
  await user.keyboard("{Enter}");
  await screen.findByText("Connection lost");
  expect(input).toHaveProperty("value", "Compare these");
  await user.click(button("Send message"));
  const doc = await screen.findByRole("button", { name: "Preview brief.md" });
  const image = await screen.findByRole("button", { name: "Preview plan.png" });
  expect(doc.textContent).toContain("First line");
  expect(image.querySelector("img")?.src).toBe("data:image/png;base64,AAAA");
  expect(
    doc.compareDocumentPosition(screen.getByText("Compare these")) &
      Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  expect(
    image.compareDocumentPosition(screen.getByText("One more")) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  expect(screen.queryByText(/^\d files?$/)).toBeNull();
  expect(screen.queryByRole("button", { name: "Remove brief.md" })).toBeNull();
  await user.click(doc);
  expect(screen.getByRole("dialog").textContent).toContain("First line\nSecond line");
  await user.keyboard("{Escape}");
  await user.click(image);
  expect(screen.getByRole("img", { name: "plan.png" }).getAttribute("src")).toBe(
    "data:image/png;base64,AAAA",
  );
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("list", { name: "Attachments" })).toBeNull();
  expect(create.mock.calls[0]).toEqual(create.mock.calls[1]);
  expect(upload).toHaveBeenCalledTimes(3);
  expect(discard).toHaveBeenCalledTimes(1);
  expect(create.mock.calls[0]![0].turn).toEqual({
    intent: "ask",
    attachment: { kind: "uploads", ids: ["brief.md-id", "rows.csv-id"] },
  });

  // The same portal now lives under a different page. Drop on the history.
  fireEvent.drop(screen.getByText("One more"), { dataTransfer: { files: [csv] } });
  await screen.findByRole("button", { name: "Remove rows.csv" });
  await user.type(screen.getByRole("textbox"), "Find totals{Enter}");
  await waitFor(() => expect(follow).toHaveBeenCalledTimes(1));
  expect(follow.mock.calls[0]![1].turn).toEqual({
    intent: "ask",
    attachment: { kind: "uploads", ids: ["rows.csv-id"] },
  });
  await waitFor(() => expect(screen.queryByRole("list", { name: "Attachments" })).toBeNull());
  expect(screen.getAllByRole("list", { name: "Sent attachments" })).toHaveLength(2);
});

it("sends files without a message and shows them without an empty box", async () => {
  const { user, create, follow, picker, input } = await setup(true, undefined, "", "");
  expect(button("Send message")).toHaveProperty("disabled", true);
  await user.upload(picker, text);
  await screen.findByRole("button", { name: "Remove brief.md" });
  expect(button("Send message")).toHaveProperty("disabled", false);
  await user.type(input, "{Enter}");
  await waitFor(() => expect(create).toHaveBeenCalledOnce());
  expect(create.mock.calls[0]![0]).toMatchObject({
    prompt: "",
    turn: { attachment: { kind: "uploads", ids: ["brief.md-id"] } },
  });
  await screen.findByRole("button", { name: "Preview plan.png" });
  const lists = screen.getAllByRole("list", { name: "Sent attachments" });
  expect(lists).toHaveLength(2);
  for (const list of lists) {
    const message = list.closest(".group\\/message")!;
    expect(message.querySelector("p, .bg-card.px-4")).toBeNull();
  }
  expect(screen.queryByRole("button", { name: "Copy message" })).toBeNull();

  await user.upload(screen.getByLabelText("Choose files"), text);
  await screen.findByRole("button", { name: "Remove brief.md" });
  await user.type(screen.getByRole("textbox"), "{Enter}");
  await waitFor(() => expect(follow).toHaveBeenCalledOnce());
  expect(follow.mock.calls[0]![1]).toMatchObject({
    text: "",
    turn: { attachment: { kind: "uploads", ids: ["brief.md-id"] } },
  });
});

it("prepares two photos concurrently and starts the next while earlier uploads are pending", async () => {
  const { user, picker, upload, input, create } = await setup();
  const { image } = mockImage();
  const pending: (() => void)[] = [];
  const decode = vi.fn(
    () =>
      new Promise<typeof image>((resolve) => {
        pending.push(() => resolve(image));
      }),
  );
  vi.stubGlobal("createImageBitmap", decode);
  const slow = slowUpload();
  upload.mockReturnValueOnce(slow.promise);
  await user.upload(
    picker,
    ["a", "b", "c"].map((name) => new File(["pixels"], name + ".jpg")),
  );
  expect(decode).toHaveBeenCalledTimes(2);
  pending[1]!();
  await waitFor(() => expect(decode).toHaveBeenCalledTimes(3));
  expect(upload.mock.calls[0]![0].name).toBe("b.jpg");
  pending[2]!();
  pending[0]!();
  await waitFor(() => expect(upload).toHaveBeenCalledTimes(3));
  await user.type(input, "Describe these{Enter}");
  expect(create).not.toHaveBeenCalled();
  slow.resolve(ticket("b.jpg-id"));
  await waitFor(() => expect(create).toHaveBeenCalledOnce());
  expect(create.mock.calls[0]![0].turn?.attachment).toEqual({
    kind: "uploads",
    ids: ["a.jpg-id", "b.jpg-id", "c.jpg-id"],
  });
});

it("starts uploads before Send, keeps previews usable and waits for all files in selection order", async () => {
  const { user, create, upload, picker, input } = await setup();
  const slow = slowUpload();
  upload.mockReturnValueOnce(slow.promise);
  await user.upload(picker, [text, new File(["second"], "second.txt")]);
  await screen.findByRole("button", { name: "Remove second.txt" });
  expect(upload).toHaveBeenCalledTimes(2);
  screen.getByText("Uploading…");
  await user.click(button("Preview brief.md"));
  await user.keyboard("{Escape}");
  await user.type(input, "Summarize{Enter}");
  expect(create).not.toHaveBeenCalled();
  slow.resolve(ticket("first"));
  await waitFor(() => expect(create).toHaveBeenCalledOnce());
  expect(create.mock.calls[0]![0].turn?.attachment).toEqual({
    kind: "uploads",
    ids: ["first", "second.txt-id"],
  });
  expect(JSON.stringify(create.mock.calls)).not.toContain("First line");
});

it("aborts cancelled uploads, discards late responses and clears unsent files on navigation", async () => {
  const { user, picker, input, upload, create, discard, unmount } = await setup();
  const slow = slowUpload();
  upload.mockReturnValueOnce(slow.promise);
  await user.upload(picker, text);
  await screen.findByText("Uploading…");
  await user.type(input, "Read it{Enter}");
  await user.click(button("Cancel brief.md"));
  expect(upload.mock.calls[0]![1]?.aborted).toBe(true);
  slow.resolve(ticket("cancelled"));
  await waitFor(() => expect(discard).toHaveBeenCalledWith("cancelled"));
  expect(create).not.toHaveBeenCalled();
  await user.upload(picker, text);
  await screen.findByRole("button", { name: "Remove brief.md" });
  unmount();
  expect(discard).toHaveBeenCalledWith("brief.md-id");
});

it("preserves the draft and retries a failed or expired upload without sending a partial message", async () => {
  const { user, picker, input, upload, create } = await setup();
  upload
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce({ ...ticket("old"), expiresAt: new Date(0).toISOString() });
  await user.type(input, "Read this");
  await user.upload(picker, text);
  await screen.findByText(/Upload failed/);
  expect(button("Send message")).toHaveProperty("disabled", true);
  await user.click(button("Retry upload"));
  await screen.findByText(/Upload expired/);
  expect(create).not.toHaveBeenCalled();
  await user.click(button("Retry upload"));
  await waitFor(() => expect(button("Send message")).toHaveProperty("disabled", false));
  expect(input).toHaveProperty("value", "Read this");
  await user.click(button("Send message"));
  await waitFor(() => expect(create).toHaveBeenCalledOnce());
  expect(create.mock.calls[0]![0].turn?.attachment).toEqual({
    kind: "uploads",
    ids: ["brief.md-id"],
  });
});

it("loads previews near the viewport and retries a failed read without resending", async () => {
  const user = userEvent.setup();
  let show!: () => void;
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
        show = () => callback([{ isIntersecting: true }]);
      }
      observe() {}
      disconnect() {}
    },
  );
  const messageFiles = vi
    .fn<AgentFactoryClient["messageFiles"]>()
    .mockRejectedValueOnce(new Error("Offline"))
    .mockResolvedValueOnce([{ kind: "text", name: "note.pdf", text: "Pages" }]);
  renderPage(<SentFiles taskId="chat" seq={13} count={1} />, { client: { messageFiles } });
  expect(messageFiles).not.toHaveBeenCalled();
  expect(screen.getByRole("list", { name: "Sent attachments" }).getAttribute("aria-busy")).toBe(
    "true",
  );
  show();
  await user.click(await screen.findByRole("button", { name: "Retry attachment previews" }));
  await screen.findByRole("button", { name: "Preview note.pdf" });
  expect(messageFiles).toHaveBeenLastCalledWith("chat", 13);
  expect(messageFiles).toHaveBeenCalledTimes(2);
});

it("handles an older message without saved previews", async () => {
  renderPage(<SentFiles taskId="chat" seq={10} count={1} />, {
    client: {
      messageFiles: async () => {
        throw new ApiError(404, "not_found", "Missing");
      },
    },
  });
  await screen.findByText("Attachment preview unavailable");
});

it("blocks an incomplete send and lets the user cancel, correct and reselect files", async () => {
  const { user, input, create, picker } = await setup();
  await user.type(input, "Read");
  const click = vi.spyOn(picker, "click");
  await user.click(button("Attach files"));
  expect(click).toHaveBeenCalledOnce();
  let finish!: (data: ArrayBuffer) => void;
  const load = new Promise<ArrayBuffer>((resolve) => {
    finish = resolve;
  });
  const slow = new File(["late"], "slow.txt");
  vi.spyOn(slow, "arrayBuffer").mockReturnValue(load);
  await user.upload(picker, slow);
  expect(button("Send message")).toHaveProperty("disabled", true);
  await user.type(input, "{Enter}");
  expect(create).not.toHaveBeenCalled();
  await user.click(button("Cancel slow.txt"));
  finish(await text.arrayBuffer());
  await user.upload(picker, new File(["\u0000"], "binary.zip"));
  await screen.findByText(/binary data/);
  expect(screen.queryByText("slow.txt")).toBeNull();
  expect(button("Send message")).toHaveProperty("disabled", true);
  await user.click(button("Remove binary.zip"));
  fireEvent.drop(input, transfer(...Array<File>(7).fill(text)));
  screen.getByText(/up to 6 files/);
  await user.click(button("Dismiss file warning"));
  await user.upload(picker, text);
  await user.click(await screen.findByRole("button", { name: "Remove brief.md" }));
  await user.upload(picker, text);
  await screen.findByRole("button", { name: "Remove brief.md" });
  expect(button("Send message")).toHaveProperty("disabled", false);
});

function mockImage() {
  const image = { width: 3200, height: 1600, close: vi.fn() };
  vi.stubGlobal("createImageBitmap", async () => image);
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    drawImage: vi.fn(),
  } as unknown as CanvasRenderingContext2D);
  const encode = vi
    .spyOn(HTMLCanvasElement.prototype, "toDataURL")
    .mockReturnValueOnce("data:image/png;base64," + "A".repeat(2000004))
    .mockReturnValue("data:image/png;base64,AAAA");
  return { image, encode };
}

it("pastes an image as normalized pixels with a reviewable preview", async () => {
  const { user, create, input, upload } = await setup();
  const { image, encode } = mockImage();
  const file = new File(["image"], "drawing.jpg", { type: "image/jpeg" });
  fireEvent.paste(input, { clipboardData: { files: [file] } });
  await screen.findByRole("button", { name: "Remove drawing.jpg" });
  expect(button("Preview drawing.jpg").textContent).toBe(file.name);
  expect(button("Preview drawing.jpg").querySelector("img")?.src).toBe(
    "data:image/png;base64,AAAA",
  );
  expect(image.close).toHaveBeenCalledOnce();
  expect(encode).toHaveBeenCalledTimes(2);
  await user.click(button("Preview drawing.jpg"));
  expect(screen.getByRole("img", { name: file.name }).getAttribute("src")).toBe(
    "data:image/png;base64,AAAA",
  );
  await user.keyboard("{Escape}");
  await user.type(input, "Explain{Enter}");
  await waitFor(() => expect(create).toHaveBeenCalledOnce());
  expect(create.mock.calls[0]![0].turn?.attachment).toEqual({
    kind: "uploads",
    ids: ["drawing.jpg-id"],
  });
  expect(upload.mock.calls[0]![0]).toEqual({ kind: "image", name: file.name, png: "AAAA" });
});

const paste = (input: HTMLElement, value: string) =>
  fireEvent.paste(input, { clipboardData: { files: [], getData: () => value } });

it("attaches long pasted text, cleans it and leaves the message for the user's words", async () => {
  const { user, create, input, upload } = await setup();
  // A canceled event means the browser won't also insert the text.
  expect(paste(input, "a".repeat(1999))).toBe(true);
  expect(screen.queryByRole("list", { name: "Attachments" })).toBeNull();
  expect(paste(input, "a".repeat(2000))).toBe(false);
  await screen.findByRole("button", { name: "Remove Pasted text.txt" });
  const log = "error line\n".repeat(500);
  expect(paste(input, "\ufeff" + log.replaceAll("\n", "\r\n") + "\u200b")).toBe(false);
  await screen.findByRole("button", { name: "Remove Pasted text 2.txt" });
  expect(upload.mock.calls[1]![0]).toEqual({ kind: "text", name: "Pasted text 2.txt", text: log });
  expect(input).toHaveProperty("value", "");
  expect(document.activeElement).toBe(input);
  await user.click(button("Remove Pasted text.txt"));
  await user.click(button("Preview Pasted text 2.txt"));
  expect(screen.getByRole("dialog").textContent).toContain(log);
  await user.keyboard("{Escape}");
  await user.type(input, "Explain{Enter}");
  await waitFor(() => expect(create).toHaveBeenCalledOnce());
  expect(create.mock.calls[0]![0]).toMatchObject({
    prompt: "Explain",
    turn: {
      attachment: {
        kind: "uploads",
        ids: ["Pasted text 2.txt-id"],
      },
    },
  });
});

it("keeps long text in the message for a plain paste, but only that one", async () => {
  const { input } = await setup();
  const long = "a".repeat(5000);
  fireEvent.keyDown(input, { key: "V", metaKey: true, shiftKey: true });
  expect(paste(input, long)).toBe(true);
  expect(paste(input, long)).toBe(false);
  await screen.findByRole("button", { name: "Remove Pasted text.txt" });
});

it("moves pasted text into the message to edit, but only when it fits", async () => {
  const { user, input, picker } = await setup();
  const move = (name: string) => button("Move " + name + " into the message");
  await user.type(input, "Explain");
  const long = "line\n".repeat(500);
  paste(input, long);
  await user.click(await screen.findByRole("button", { name: /^Move Pasted text.txt/ }));
  expect(input).toHaveProperty("value", "Explain\n\n" + long);
  expect(input).toHaveProperty("selectionStart", ("Explain\n\n" + long).length);
  expect(document.activeElement).toBe(input);
  expect(screen.queryByRole("list", { name: "Attachments" })).toBeNull();
  paste(input, "a".repeat(19_000));
  await screen.findByRole("button", { name: "Remove Pasted text.txt" });
  expect(move("Pasted text.txt")).toHaveProperty("disabled", true);
  // Files chosen from disk stay files.
  await user.upload(picker, text);
  await screen.findByRole("button", { name: "Remove brief.md" });
  expect(screen.queryByRole("button", { name: /^Move brief.md/ })).toBeNull();
});

it("pastes inline while files can't be sent, unless the message would be cut short", () => {
  const addText = vi.fn();
  const attachments: ChatFiles = {
    entries: [],
    add: vi.fn(),
    addText,
    restricted: true,
    remove: vi.fn(),
    clear: vi.fn(),
    dismiss: undefined,
    problem: undefined,
    blocked: false,
    waitForUploads: async () => undefined,
    retry: undefined,
  };
  renderPage(
    <ComposerForm
      name="Send"
      label="Message"
      placeholder=""
      value="Steer"
      onChange={vi.fn()}
      onSend={vi.fn()}
      attachments={attachments}
      setup={<input aria-label="Search" />}
      footer={null}
    />,
  );
  const input = screen.getByRole("textbox", { name: "Message" });
  expect(paste(input, "a".repeat(19_995))).toBe(true);
  expect(paste(screen.getByLabelText("Search"), "a".repeat(20_000))).toBe(true);
  expect(addText).not.toHaveBeenCalled();
  expect(paste(input, "a".repeat(19_996))).toBe(false);
  expect(addText).toHaveBeenCalledOnce();
});

it("keeps images visible for an incompatible model and never sends just the prompt", async () => {
  const { user, create, input } = await setup(false);
  mockImage();
  fireEvent.drop(input, transfer(new File(["x"], "screen.png")));
  await screen.findByText(/model that accepts images/);
  await user.type(input, "Read{Enter}");
  expect(create).not.toHaveBeenCalled();
  await user.click(button("Remove screen.png"));
  expect(button("Send message")).toHaveProperty("disabled", false);
});

const prepare = (file: File) => prepareFile(file, new AbortController().signal);

it("prepares a large .HEIC photo without a MIME type using native image support", async () => {
  const { image } = mockImage();
  const file = new File([new Uint8Array(2_200_000)], "photo.HEIC");
  await expect(prepare(file)).resolves.toEqual({ kind: "image", name: file.name, png: "AAAA" });
  expect(image.close).toHaveBeenCalledOnce();
});

it("decodes HEIF locally when the browser can't and previews the same PNG it sends", async () => {
  const { user, create, input, upload } = await setup();
  const { image, encode } = mockImage();
  vi.stubGlobal("createImageBitmap", vi.fn().mockRejectedValue(new Error("Unsupported")));
  const heicTo = vi.fn().mockResolvedValue(image);
  vi.doMock("heic-to/csp", () => ({ heicTo }));
  try {
    const photo = new File(["image"], "photo", { type: "image/heif" });
    fireEvent.drop(input, transfer(photo));
    await screen.findByRole("button", { name: "Remove photo" });
    expect(heicTo).toHaveBeenCalledWith({ blob: photo, type: "bitmap" });
    expect(encode).toHaveBeenCalledTimes(2);
    expect(image.close).toHaveBeenCalledOnce();
    expect(button("Preview photo").querySelector("img")?.src).toBe("data:image/png;base64,AAAA");
    await user.type(input, "Describe this{Enter}");
    await waitFor(() => expect(create).toHaveBeenCalledOnce());
    expect(create.mock.calls[0]![0].turn?.attachment).toEqual({
      kind: "uploads",
      ids: ["photo-id"],
    });
    expect(upload.mock.calls[0]![0]).toEqual({ kind: "image", name: photo.name, png: "AAAA" });
    heicTo.mockRejectedValueOnce(new Error("Damaged photo"));
    await expect(prepare(new File([new Uint8Array(250000)], "broken.heif"))).rejects.toThrow(
      /image/i,
    );
  } finally {
    vi.doUnmock("heic-to/csp");
  }
});

it("extracts only document text from Word, ignoring relationships and formatting", async () => {
  const bytes = zipSync({
    "word/document.xml": strToU8(
      '<w:document xmlns:w="urn:word"><w:body><w:p><w:r><w:t>A &amp; B</w:t></w:r><w:t>!</w:t></w:p><w:p><w:t>Next</w:t><w:tab/><w:t>line</w:t><w:br/><w:t>end</w:t></w:p></w:body></w:document>',
    ),
    "word/other.xml": strToU8("ignored"),
  });
  await expect(prepare(new File([bytes], "plan.docx"))).resolves.toEqual({
    kind: "text",
    name: "plan.docx",
    text: "A & B!\nNext\tline\nend",
  });
});

it("keeps user-selected filenames and credential examples intact", async () => {
  const example = "password=example-only\nAuthorization: Bearer example-only";
  await expect(prepare(new File([example], ".env.example"))).resolves.toEqual({
    kind: "text",
    name: ".env.example",
    text: example,
  });
});

it.each([
  [new File([], "empty"), /empty/],
  [new File(["example"], ".."), /simple name/],
  [new File(["example"], "dir\\config.ini"), /simple name/],
  [new File([new Uint8Array([255, 0])], "test.exe"), /UTF-8/],
  [new File([" ".repeat(50)], "spaces"), /no text/],
  [new File(["A".repeat(48001)], "long.log"), /shorter/],
  [new File(["A".repeat(200000)], "large.log"), /shorter/],
  [new File(["text"], "a\u200b.txt"), /simple name/],
  [new File([new Uint8Array(11 * 1024 * 1024)], "photo.png"), /10 MB/],
  [new File(["bad image"], "broken.png"), /image/],
])(
  "rejects invalid files without truncating or misrepresenting them (%#)",
  async (file, message) => {
    await expect(prepare(file)).rejects.toThrow(message);
  },
);

it("shows the rendered first page before and after sending a PDF to a text-only model", async () => {
  const pdf = {
    kind: "text" as const,
    name: "overview.pdf",
    text: "Cover \nDetails",
    firstPagePng: "AAAA",
  };
  const { user, create, picker, input, upload } = await setup(false, async (id, seq) =>
    seq === 1
      ? [pdf, { kind: "text", name: "notes.md", text: "Notes" }]
      : [{ kind: "text", name: "earlier.pdf", text: "Earlier text" }],
  );
  const render = vi.fn(() => ({ promise: Promise.resolve(), cancel: vi.fn() }));
  const getPage = vi.fn(async (n: number) => ({
    getViewport: ({ scale }: { scale: number }) => ({ width: 600 * scale, height: 800 * scale }),
    render,
    getTextContent: async () => ({ items: [{ str: n === 1 ? "Cover" : "Details" }] }),
    cleanup: vi.fn(),
  }));
  const task = { promise: Promise.resolve({ numPages: 2, getPage }), destroy: vi.fn() };
  vi.doMock("pdfjs-dist", () => ({ getDocument: () => task, GlobalWorkerOptions: {} }));
  try {
    mockImage();
    await user.upload(picker, new File(["pdf"], pdf.name, { type: "application/pdf" }));
    await screen.findByRole("button", { name: "Remove overview.pdf" });
    expect(render).toHaveBeenCalledOnce();
    expect(getPage.mock.calls).toEqual([[1], [2]]);
    expect(task.destroy).toHaveBeenCalledOnce();
    const checkPreview = async () => {
      const card = button("Preview overview.pdf");
      expect(card.querySelector("img")?.src).toBe("data:image/png;base64,AAAA");
      expect(card.textContent).toBe(pdf.name);
      await user.click(card);
      expect(screen.getByRole("img", { name: "Page 1 of overview.pdf" }).getAttribute("src")).toBe(
        "data:image/png;base64,AAAA",
      );
      await user.click(screen.getByRole("tab", { name: "Extracted text" }));
      expect(screen.getByRole("tabpanel").textContent).toBe(pdf.text);
      await user.keyboard("{Escape}");
    };
    await checkPreview();
    await user.type(input, "Review this{Enter}");
    await screen.findByRole("button", { name: "Preview earlier.pdf" });
    expect(upload.mock.calls[0]![0]).toEqual(pdf);
    expect(create.mock.calls[0]![0].turn?.attachment).toEqual({
      kind: "uploads",
      ids: ["overview.pdf-id"],
    });
    expect(button("Preview earlier.pdf").textContent).toContain("Earlier text");
    await checkPreview();
  } finally {
    vi.doUnmock("pdfjs-dist");
  }
});

it("extracts PDF text in page order and closes the worker on empty or oversized documents", async () => {
  const destroy = vi.fn();
  const getPage = vi.fn(async (page: number) => ({
    getViewport: () => ({ width: 600, height: 800 }),
    render: () => ({
      promise: Promise.reject(new Error("Rendering unavailable")),
      cancel: vi.fn(),
    }),
    getTextContent: async () => ({
      items: [{ str: "Page " + page, hasEOL: true }, { str: "Access token: not confirmed." }],
    }),
    cleanup: vi.fn(),
  }));
  const task = { promise: Promise.resolve({ numPages: 2, getPage }), destroy };
  vi.doMock("pdfjs-dist", () => ({ getDocument: () => task, GlobalWorkerOptions: {} }));
  try {
    const file = new File(["data"], "data.pdf");
    await expect(prepare(file)).resolves.toMatchObject({
      kind: "text",
      text: "Page 1\nAccess token: not confirmed. \nPage 2\nAccess token: not confirmed.",
    });
    task.promise = Promise.resolve({ numPages: 0, getPage });
    await expect(prepare(file)).rejects.toThrow(/scanned/);
    task.promise = Promise.resolve({ numPages: 101, getPage });
    await expect(prepare(file)).rejects.toThrow(/100 pages/);
    expect(destroy).toHaveBeenCalledTimes(3);
  } finally {
    vi.doUnmock("pdfjs-dist");
  }
});
