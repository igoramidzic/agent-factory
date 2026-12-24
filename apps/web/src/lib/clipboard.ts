import { toast } from "sonner";

export async function copyText(value: string, what: string) {
  try {
    await navigator.clipboard.writeText(value);
    toast.success(what + " copied");
  } catch {
    toast.error("Could not copy " + what.toLowerCase());
  }
}
