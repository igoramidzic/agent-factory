import { WorkflowIcon } from "lucide-react";
import { Suspense } from "react";
import type { ChangelogNote } from "@/changelog";
import { Diagram } from "@/components/documents";

const shop = JSON.stringify({
  groups: [{ id: "service", label: "Shop service" }],
  parts: [
    { id: "browser", label: "Browser", kind: "client", note: "Where the customer orders." },
    { id: "sign-in", label: "Sign-in check", kind: "service", group: "service" },
    { id: "orders", label: "Orders", kind: "service", group: "service" },
    { id: "database", label: "Database", kind: "database", note: "Keeps every order." },
    { id: "mail", label: "Email", kind: "external", note: "Sends the confirmation." },
  ],
  links: [
    { from: "browser", to: "sign-in", label: "HTTPS" },
    { from: "sign-in", to: "orders" },
    { from: "orders", to: "database", label: "SQL" },
    { from: "orders", to: "mail", async: true },
  ],
  flows: [
    {
      title: "Place an order",
      steps: [
        {
          from: "browser",
          to: "sign-in",
          sends: "POST /orders",
          say: "The browser sends the order.",
        },
        { from: "sign-in", to: "orders", say: "The customer is known, so the order goes on." },
        { from: "orders", to: "database", say: "The order is saved." },
        { from: "orders", to: "mail", say: "A confirmation goes out. Nobody waits for it." },
      ],
    },
  ],
});

const Demo = () => (
  <div className="h-128 border bg-background">
    <Suspense fallback={<p className="p-4 text-xs text-muted-foreground">Loading diagram…</p>}>
      <Diagram title="How an order is placed" content={shop} />
    </Suspense>
  </div>
);

export const entry: ChangelogNote = {
  kind: "new",
  sequence: 2,
  icon: WorkflowIcon,
  title: "See how a project works",
  summary: "Ask how something is built and get a diagram that plays each request step by step.",
  points: [
    "Try “Show me the infrastructure of this project” or “How does a request get to the database?”",
    "Press Play, or use the arrow keys. Select a part to see what it does and open its code.",
    "Fold groups for the simple view and unfold them for details. Ask for changes at any time.",
  ],
  Demo,
  action: { label: "New chat", to: "/" },
};
