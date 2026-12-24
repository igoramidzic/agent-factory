import type { TaskDto } from "@af/core/api-contract";
import { ShapesIcon } from "lucide-react";
import { useState } from "react";
import type { ChangelogNote } from "@/changelog";
import { KnownAgents, MainChat } from "@/components/agents";
import { ChatFamily } from "@/components/sidebar";
import { Timeline } from "@/components/timeline";
import type { KnownAgent } from "@/lib/agents";
import type { ChatState } from "@/lib/sidebar";

const at = "2026-12-24T12:00:00Z";
const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;

function chat(n: number, title: string, status: TaskDto["status"], more?: Partial<TaskDto>) {
  return {
    id: id(n),
    title,
    prompt: title,
    requester: null,
    mine: true,
    workflow: "conversation",
    status,
    phase: "implement",
    tla: null,
    repo: null,
    repoSlug: null,
    result: null,
    error: null,
    reviewRounds: 0,
    turns: 1,
    createdAt: at,
    updatedAt: at,
    startedAt: at,
    finishedAt: status === "completed" ? at : null,
    ...more,
  } satisfies TaskDto;
}

const main = chat(0, "How does sign-in work?", "running");
const names = ["Session map", "Token audit", "Login tests"];
const agents = [
  chat(1, names[0]!, "completed", { model: "neon-2" }),
  chat(2, names[1]!, "running", {
    model: "argon-3",
    activity: [
      {
        seq: 1,
        taskId: id(2),
        type: "agent.tool",
        createdAt: at,
        payload: { tool: "read_file", phase: "started", summary: "Read src/auth/tokens.ts" },
      },
    ],
  }),
  chat(3, names[2]!, "queued", { model: "neon-2" }),
].map((task, ordinal) => ({ ...task, agent: { parentId: main.id, name: task.title, ordinal } }));

const known: KnownAgent[] = agents.map(({ id, agent, model, status }) => ({
  taskId: id,
  name: agent.name,
  ordinal: agent.ordinal,
  model,
  status,
}));
const states = new Map<string, ChatState>([
  [main.id, "working"],
  [id(1), "done"],
  [id(2), "working"],
  [id(3), "queued"],
]);

function Demo() {
  const [folded, setFolded] = useState<readonly string[]>([]);
  return (
    // These chats are made up, so their links lead nowhere.
    <div
      className="grid grid-cols-1 gap-3"
      onClickCapture={(event) => {
        if (event.target instanceof Element && event.target.closest("a")) event.preventDefault();
      }}
    >
      <ul aria-label="Example chats" className="border bg-card p-1">
        <ChatFamily
          task={main}
          listing={{
            states,
            agents: new Map([[main.id, agents]]),
            folded,
            onFold: (key) =>
              setFolded((keys) =>
                keys.includes(key) ? keys.filter((entry) => entry !== key) : [...keys, key],
              ),
            openId: undefined,
          }}
        />
      </ul>
      <MainChat value={main.id}>
        <KnownAgents value={known}>
          <Timeline
            items={[
              {
                kind: "user",
                seq: 1,
                at,
                text: "How does sign-in work? Split it across sub-agents, and use Argon 3 for the token audit.",
                steer: false,
                automatic: false,
              },
              {
                kind: "agents",
                seq: 2,
                at,
                agents: known.map((agent, index) => ({ seq: 2 + index, name: agent.name, agent })),
              },
              {
                kind: "agentMessage",
                seq: 5,
                at,
                from: known[0]!,
                text: "A session starts in `createSession` once the password check passes. It lasts 30 days and is renewed on each visit.",
                report: { outcome: "completed", turn: 1 },
              },
            ]}
          />
        </KnownAgents>
      </MainChat>
    </div>
  );
}

export const entry: ChangelogNote = {
  kind: "new",
  sequence: 2,
  icon: ShapesIcon,
  title: "Split work across sub-agents",
  summary: "A chat can start sub-agents that work at the same time and report back to it.",
  points: [
    "Ask for sub-agents or let the chat decide. Name a model in your message to choose what one runs on.",
    "One line in the chat says who is working and who has finished. Each has its own mark.",
    "Open that line to read each sub-agent's work beside the chat. Only the main chat writes to them.",
  ],
  Demo,
  action: { label: "New chat", to: "/" },
};
