/** The pull and merge requests of a chat. */
import type { ChatRequestDto, Draft } from "@af/core/api-contract";

/** What still needs someone comes first. Within a state, the newest push does. */
const ORDER = ["open", "merged", "closed", null];
export const byState = (requests: readonly ChatRequestDto[]) =>
  requests.toSorted((a, b) => ORDER.indexOf(a.state) - ORDER.indexOf(b.state));

export const isOf = (draft: Draft | undefined, { url }: Pick<ChatRequestDto, "url">) =>
  draft?.published?.link?.url === url;

/**
 * The chat's requests, with the ones its drafts were published to. Those are known before the
 * list says so, and where no host is asked at all.
 */
export function withPublished(
  requests: readonly ChatRequestDto[],
  drafts: readonly (Draft | undefined)[],
): ChatRequestDto[] {
  const missing = drafts.flatMap((draft): ChatRequestDto[] => {
    const published = draft?.published;
    const link = published?.link;
    if (!link || requests.some(({ url }) => url === link.url)) return [];
    return [
      {
        chatId: draft!.id,
        provider: draft!.base.provider === "gitlab" ? "gitlab" : "github",
        repository: published.repository,
        number: link.number,
        url: link.url,
        title: published.request?.title.replace(/^Draft: /, "") ?? null,
        state: null,
        draft: false,
        checks: null,
        additions: null,
        deletions: null,
      },
    ];
  });
  return [...missing, ...byState(requests)];
}
