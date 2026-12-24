import { FileTextIcon } from "lucide-react";
import { useState } from "react";
import type { ChangelogNote } from "@/changelog";
import { DocumentCards, OpenDocument } from "@/components/documents";

const plan = {
  id: "00000000-0000-4000-8000-000000000000",
  name: "launch-plan.md",
  title: "Launch plan",
  version: 1,
  saved: 1,
};
const parts = [
  {
    heading: "Goals",
    pending: "Three goals with a number each",
    text: "500 teams in the first month.",
  },
  {
    heading: "Timeline",
    pending: "Dates from the release calendar",
    text: "Beta in March, launch in May.",
  },
  {
    heading: "Risks",
    pending: "What could delay the launch",
    text: "The billing change has to land first.",
  },
];

function Demo() {
  const [written, setWritten] = useState(1);
  const left = parts.length - written;
  return (
    <div className="grid grid-cols-1 gap-3 text-sm">
      <OpenDocument value={() => setWritten((count) => (count < parts.length ? count + 1 : 1))}>
        <DocumentCards documents={[{ ...plan, ...(left && { pending: left }) }]} live />
      </OpenDocument>
      <div className="grid gap-2 border bg-card p-4">
        <p className="text-lg font-semibold">Launch plan</p>
        {parts.map(({ heading, pending, text }, index) => (
          <div key={heading}>
            <p className="font-medium">{heading}</p>
            <p>
              {index < written ? (
                text
              ) : (
                <span className="shimmer text-muted-foreground">{pending}</span>
              )}
            </p>
          </div>
        ))}
      </div>
      <p className="text-xs text-muted-foreground">Select the card to write the next part.</p>
    </div>
  );
}

export const entry: ChangelogNote = {
  kind: "new",
  sequence: 3,
  icon: FileTextIcon,
  title: "Documents beside the chat",
  summary: "Ask for a report, page, table or diagram and watch it being written beside the chat.",
  points: [
    "It opens as soon as it has a title. Parts still to be written shimmer until they are filled in.",
    "Ask for changes in the chat. Every version stays available above the document.",
    "Download reports as Word, PDF or Markdown, and other documents as files.",
  ],
  Demo,
  action: { label: "New chat", to: "/" },
};
