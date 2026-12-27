import { useState, type FormEvent } from "react";
import type { Question } from "../../../server/codebase-index/answers";
import { AgentAnswer, TOOLS } from "@/components/agent-answer";
import { OfArea } from "@/components/of-area";
import { Page, PageHeader } from "@/components/page";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useFilters } from "@/lib/filters";
import { ALL_KINDS, KINDS } from "@/lib/words";

type Tool = Question["tool"];

interface Field {
  name: string;
  label: string;
  example: string;
  optional?: true;
}

const REPOSITORY: Field = {
  name: "repository",
  label: "Repository",
  example: "group/name, or a part of it",
};
const FIELDS: Record<Tool, Field[]> = {
  search_codebase_index: [{ name: "query", label: "Words", example: "payment retry" }],
  describe_repository: [REPOSITORY],
  find_dependents: [REPOSITORY],
  find_references: [
    { name: "name", label: "Name", example: "com.acme:common, /v1/orders, orders.created" },
    {
      name: "filter",
      label: "Only repositories with",
      example: "a part of their name",
      optional: true,
    },
  ],
};
const ALL = "all";

/** Asks the index as the agent of a chat does, to see why a chat said what it said. */
export function AnswersPage() {
  const { get, set } = useFilters();
  const asked = get("tool") as Tool | undefined;
  const [tool, setTool] = useState<Tool>(asked && asked in TOOLS ? asked : "search_codebase_index");
  const [kind, setKind] = useState(get("names") ?? ALL);
  const fields = FIELDS[tool];
  const required = asked && FIELDS[asked]?.filter(({ optional }) => !optional);
  const complete = !!required?.every(({ name }) => get(name));

  function ask(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const given = new FormData(event.currentTarget);
    const text = (name: string) => {
      const value = given.get(name);
      return (typeof value === "string" && value.trim()) || undefined;
    };
    set({
      ...Object.fromEntries(
        ["query", "repository", "name", "filter"].map((name) => [name, text(name)]),
      ),
      names: tool === "describe_repository" && kind !== ALL ? kind : undefined,
      tool,
    });
  }

  return (
    <Page title="What a chat gets">
      <PageHeader
        title="What a chat gets"
        description="The agent of a chat has four questions for the codebase index. Ask one of them here and read the exact text that it gets. It explains odd answers of a chat. No model is called, and nothing is stored."
      />
      <OfArea area="index">
        <div className="grid gap-4">
          <div
            role="group"
            aria-label="Question"
            className="grid gap-px bg-border ring-1 ring-foreground/10 sm:grid-cols-2 lg:grid-cols-4"
          >
            {(Object.keys(TOOLS) as Tool[]).map((name) => (
              <button
                key={name}
                type="button"
                aria-pressed={name === tool}
                onClick={() => setTool(name)}
                className="grid content-start gap-0.5 bg-card px-3 py-2.5 text-left outline-none hover:bg-[color-mix(in_oklab,var(--card),var(--foreground)_3%)] focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-inset aria-pressed:shadow-[inset_0_2px_0_var(--foreground)]"
              >
                <span className="font-medium">{TOOLS[name].label}</span>
                <span className="text-muted-foreground">{TOOLS[name].text}</span>
              </button>
            ))}
          </div>
          <form key={tool} onSubmit={ask} className="flex flex-wrap items-end gap-3">
            {fields.map(({ name, label, example, optional }) => (
              <label key={name} className="grid min-w-0 flex-1 basis-56 gap-1">
                <span className="text-muted-foreground">
                  {label}
                  {optional && " (if you like)"}
                </span>
                <Input
                  name={name}
                  required={!optional}
                  maxLength={200}
                  placeholder={example}
                  defaultValue={get(name)}
                  className="bg-card"
                />
              </label>
            ))}
            {tool === "describe_repository" && (
              <div className="grid gap-1">
                <span id="names-label" className="text-muted-foreground">
                  Names in full
                </span>
                <Select value={kind} onValueChange={setKind}>
                  <SelectTrigger aria-labelledby="names-label" className="bg-card">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent position="popper" align="start">
                    <SelectItem value={ALL}>The first of each kind</SelectItem>
                    {ALL_KINDS.map((kind) => (
                      <SelectItem key={kind} value={kind}>
                        All {KINDS[kind].many.toLowerCase()}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}
            <Button type="submit">Ask</Button>
          </form>
          {asked === tool && complete && (
            <AgentAnswer
              question={{
                tool,
                ...Object.fromEntries(
                  [...fields.map(({ name }) => name), "names"].flatMap((name) => {
                    const value = get(name);
                    return value ? [[name, value]] : [];
                  }),
                ),
              }}
            />
          )}
        </div>
      </OfArea>
    </Page>
  );
}
