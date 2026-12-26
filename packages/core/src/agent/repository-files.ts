import type { FileCitation } from "../api-contract";
import { safePath } from "../file-safety";
import { overlay, type DraftContent } from "../pipeline/drafts";
import {
  MAX_FILE_BYTES,
  RepositoryError,
  type RepositoryAccess,
  type RepositorySnapshot,
} from "../ports/repository";
import { regular, repositoryIndex } from "./repository-index";
import { decode, validPath } from "./repository-source";

// What the app itself reads of a repository, under the same rules as the agent.

const indexOf = (
  snapshot: RepositorySnapshot,
  access: RepositoryAccess,
  signal: AbortSignal,
  draft?: DraftContent,
) =>
  repositoryIndex(
    draft ? overlay(snapshot, draft) : snapshot,
    access,
    signal,
    () => {},
    safePath,
    decode,
  );

/** The files the composer suggests: the agent's bounded, filtered tree, without any contents. */
export async function listRepositoryFiles(
  access: RepositoryAccess,
  signal: AbortSignal,
  draft?: DraftContent,
) {
  const index = indexOf(await access.open(), access, signal, draft);
  const { entries, truncated } = await index.tree("", true);
  await access.authorize();
  return {
    paths: entries
      .filter(
        (entry) => regular(entry) && (entry.size === undefined || entry.size <= MAX_FILE_BYTES),
      )
      .map((entry) => entry.path),
    truncated,
  };
}

/** A cited file, after the same path, size and content checks as read_file. */
export async function readCitedFile(
  access: RepositoryAccess,
  citation: FileCitation,
  signal: AbortSignal,
  draft?: DraftContent,
) {
  const snapshot = await access.open();
  if (snapshot.revision.sha !== citation.sha || draft?.id !== citation.draftRevision)
    throw new RepositoryError("unavailable");
  const index = indexOf(snapshot, access, signal, draft);
  const entry = await index.find(validPath(citation.path));
  if (!entry) throw new RepositoryError("missing");
  const lines = await index.lines(entry);
  if (!lines || lines.length < citation.endLine) throw new RepositoryError("range");
  await access.authorize();
  return { lines };
}
