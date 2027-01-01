/** What a state is shown as. The words themselves are beside what they are about. */

import type { LucideIcon } from "lucide-react";

export type Tone = "good" | "bad" | "warn" | "busy" | "quiet";

export interface Word {
  label: string;
  icon: LucideIcon;
  tone: Tone;
  /** What it means, where the label alone does not say it. */
  text?: string;
}
