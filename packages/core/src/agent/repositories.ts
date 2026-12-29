import { inFolder } from "../pipeline/shared-checkout";
import type { Edits } from "../pipeline/drafts";
import type { ExecutionCommand } from "../api-contract";
import type { ExecutionReceipt } from "../ports/execution";
import type { OpenPlace } from "./repository";
import { section } from "./section";

/** What the model is told of a chat with several repositories. `works`: this turn may change them. */
export function repositoriesPolicy(places: OpenPlace[], { works }: { works: boolean }) {
  const [a, b] = places.map(({ folder }) => folder);
  return section(
    "Several repositories",
    `This chat holds several repositories, side by side in one folder. Every path starts with the folder of its repository, such as ${a}/README.md: when you read, search, edit, set cwd, name a file in your answer or cite it. An empty path, or cwd ".", is the folder that holds them all, so a search there covers every one.`,
    "They are equals. None is the main one. Work out from the request, the conversation and the code which of them it is about. When it fits several, such as a question about the tests, cover each of them.",
    works
      ? "You can change files and run commands in all of them, so never call one read-only, and do the whole of a change that spans several."
      : "Changing them or running commands there needs a turn that allows it, so explain that if asked now.",
    works &&
      places.some(({ drafts }) => drafts?.readOnly) &&
      'Where "push" is "no access", the user cannot push. Do the work there all the same, and say in your answer that its changes stay in this chat until they have access.',
    works &&
      `Send one edit batch for ${a} and another for ${b}: a batch changes files of one repository. Each has a private draft of its own.`,
    "Each repository is published on its own, as its own pull or merge request.",
  );
}

/**
 * The repositories as the model is told of them, each turn anew: where they are pinned and what
 * the chat changed in them. Names and paths are data.
 */
export const placeFacts = (places: OpenPlace[]) =>
  places.map(({ folder, name, revision, drafts }) => ({
    folder,
    repository: name,
    ...(drafts?.readOnly && { push: "no access" }),
    revision,
    ...(drafts?.current?.files.length && { draft: drafts.current.files.map(({ path }) => path) }),
    ...(drafts?.start && { startedFrom: drafts.start.files.map(({ path }) => path) }),
    ...(drafts?.recovery && { interruptedEdit: true }),
  }));

/** What the model asked for, with each file as it names it. */
export function requested({ edit, operation, place }: ExecutionReceipt): Edits | ExecutionCommand {
  if (!edit || !place) return edit ?? operation;
  const at = (path: string) => inFolder(place.folder, path);
  return {
    edits: edit.edits.map((one) => ({
      ...one,
      path: at(one.path),
      ...(one.action === "rename" && one.new_text && { new_text: at(one.new_text) }),
    })),
  };
}

/** A command or an edit from before the chat had several repositories, as it is called now. */
export function placed(receipt: ExecutionReceipt, places: OpenPlace[]): ExecutionReceipt {
  const { operation } = receipt;
  const at = receipt.place
    ? undefined
    : places.find(({ id, folder }) => folder && id === receipt.repository);
  if (!at) return receipt;
  const cwd = inFolder(at.folder, operation.cwd === "." ? "" : operation.cwd);
  return {
    ...receipt,
    place: { repository: at.id!, folder: at.folder },
    operation: { ...operation, cwd },
  };
}
