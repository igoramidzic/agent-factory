import { notice } from "@/lib/notice";

export async function copyText(value: string, what: string) {
  try {
    await navigator.clipboard.writeText(value);
    notice.success(what + " copied", "copy");
  } catch {
    notice.error("Could not copy " + what.toLowerCase(), "copy");
  }
}
