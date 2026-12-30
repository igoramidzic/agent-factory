import { notice } from "@/lib/notice";

export const copyText = (value: string, what: string) =>
  copying(what, () => navigator.clipboard.writeText(value));

/** Says whether something was copied by what `write` does. */
export async function copying(what: string, write: () => Promise<void>) {
  try {
    await write();
    notice.success(what + " copied", "copy");
  } catch {
    notice.error("Could not copy " + what.toLowerCase(), "copy");
  }
}
