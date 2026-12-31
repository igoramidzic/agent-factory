import type { ChatTrialDetail } from "@af/admin-api";
import type { Json } from "@/lib/api";

export type Trial = Json<ChatTrialDetail>;

/** The place that somebody was led to. A new object each time, so that the same place works twice. */
export interface Shown {
  /** Of a moment, or of a requirement. */
  id: string;
  /** The words to mark in it. */
  quote?: string;
}

/** Where a moment or a requirement is on the page. */
export const placeOf = (id: string) => `at ${id}`.replaceAll(/\s+/g, "-");
