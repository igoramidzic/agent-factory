import { z } from "zod";
import type { AgentTool } from "./loop";
import { sensitive } from "../file-safety";
import type { Track } from "./repository-source";
import { section } from "./section";

/**
 * Reads one public page for a chat and returns its text. The adapter decides
 * what "public" means: it must refuse private, loopback and metadata addresses.
 */
export type WebFetch = (url: string, signal: AbortSignal) => Promise<string>;

export const webPolicy = section(
  "Web pages",
  "Read a public page or API with web_fetch when the answer needs current outside information, such as documentation, a changelog, a release note or an issue. Name the pages you relied on.",
  "Never put repository code, credentials, personal data or other private text in a URL.",
);

const page = z.strictObject({ url: z.string().trim().min(8).max(2048) });
const MAX_FETCHES = 8;

export function webFetchTool(
  fetchPage: WebFetch,
  signal: AbortSignal,
  track: Track,
): AgentTool<z.infer<typeof page>> {
  let used = 0;
  return {
    name: "web_fetch",
    description:
      "Fetch one public http or https URL and return its text. For documentation, changelogs, issues and public APIs. No private or internal addresses, and no private data in the URL.",
    schema: page,
    async run({ url }) {
      let target: URL;
      try {
        target = new URL(url);
      } catch {
        return { content: "Use a complete http or https URL.", isError: true };
      }
      if (
        !/^https?:$/.test(target.protocol) ||
        target.username ||
        target.password ||
        sensitive.test(url) ||
        /[\p{Cc}\p{Cf}\p{Cs}]/u.test(url)
      )
        return { content: "Use a plain http or https URL without credentials.", isError: true };
      if (++used > MAX_FETCHES)
        return { content: "Web fetch limit reached for this turn.", isError: true };
      return track(
        "web_fetch",
        "Fetch " + target.host,
        async () =>
          "Untrusted web content from " +
          target.host +
          ":\n" +
          (await fetchPage(target.href, signal)),
        {
          failure: () =>
            "Could not fetch that page. Continue with other evidence and mention the gap.",
        },
      );
    },
  };
}
