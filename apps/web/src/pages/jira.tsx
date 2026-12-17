import { JiraLogo } from "@/components/jira-logo";
import { JiraSelect, kinds, priorities, statuses, assignees } from "@/components/jira-select";
import { Avatar, Kind, Priority } from "@/components/jira-icons";
import {
  JIRA_STATUSES,
  type JiraChange,
  type JiraIssue,
  type JiraFields,
} from "@af/core/api-contract";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeft,
  Check,
  ChevronLeft,
  ChevronRight,
  Columns3,
  Grip,
  Layers,
  LoaderCircle,
  Menu,
  MessageSquare,
  Plus,
  Search,
  UserRound,
  X,
  Rows3,
} from "lucide-react";
import { useRef, useState, type DragEvent } from "react";
import { Link, useSearchParams } from "react-router";
import { toast } from "sonner";
import { useSession } from "@/lib/session";
import { errorMessage } from "@/lib/format";
import { JiraDialog } from "@/components/jira-dialog";
import "./jira.css";

type Status = JiraFields["status"];
const columns: Status[] = [
  "Ready",
  "In progress",
  "In review",
  "In validation",
  "Done",
  "In refinement",
  "Refinement ready",
];

export default function JiraPage() {
  const { user, client } = useSession();
  const cache = useQueryClient();
  const [params, setParams] = useSearchParams();
  const backlog = params.get("view") === "backlog";
  const [search, setSearch] = useState("");
  const [assignee, setAssignee] = useState("");
  const [kind, setKind] = useState("");
  const [priority, setPriority] = useState("");
  const [collapsed, setCollapsed] = useState(() => window.innerWidth < 850);
  const [create, setCreate] = useState<Status>();
  const [drag, setDrag] = useState<JiraIssue>();
  const [over, setOver] = useState<string>();
  const scroller = useRef<HTMLDivElement>(null);
  const queryKey = ["jira", user.id];
  const board = useQuery({ queryKey, queryFn: () => client.jiraBoard(), refetchInterval: 10000 });
  const mutation = useMutation({
    mutationFn: (change: JiraChange) => client.changeJira(change),
    onSettled: async () => {
      await cache.invalidateQueries({ queryKey });
    },
    onError: (err) => toast.error(errorMessage(err)),
  });
  const data = board.data;
  if (!data)
    return (
      <div className="jira j-loading">
        {board.error ? (
          <>
            <p>{errorMessage(board.error)}</p>
            <button onClick={() => void board.refetch()}>Try again</button>
            <Link to="/tasks">Agent Factory</Link>
          </>
        ) : (
          <LoaderCircle className="animate-spin" aria-label="Loading project" />
        )}
      </div>
    );
  const { issues, comments } = data;
  const people = data.people.map((p) => (p.id === user.id ? { ...p, name: p.name + " (you)" } : p));
  const person = (id: string | null) => people.find((p) => p.id === id);
  const current = issues.find((i) => String(i.id) === params.get("issue"));
  const view: Record<string, string> = backlog ? { view: "backlog" } : {};
  const open = (id: number) => setParams({ ...view, issue: String(id) });
  const close = () => {
    setCreate(undefined);
    setParams(view, { replace: true });
  };
  const filters = !!(search || kind || priority || assignee);
  function clear() {
    setSearch("");
    setKind("");
    setPriority("");
    setAssignee("");
  }
  const visible = issues.filter(
    (i) =>
      (!kind || kind === i.kind) &&
      (!priority || priority === i.priority) &&
      (!assignee || (i.assignee ?? "none") === assignee) &&
      ("CODI-" + i.id + " " + i.summary + " " + i.description + " " + i.label)
        .toLowerCase()
        .includes(search.toLowerCase().trim()),
  );
  function update(i: JiraIssue, fields: Partial<JiraFields>, before?: number) {
    mutation.mutate({ action: "update", id: i.id, revision: i.revision, fields, before });
  }
  function dropZone(status: Status, before?: number) {
    const key = status + (before ?? "");
    return {
      "data-drop": over === key || undefined,
      onDragOver(e: DragEvent) {
        if (!drag) return;
        e.preventDefault();
        e.stopPropagation();
        e.dataTransfer.dropEffect = "move";
        setOver(key);
        const el = scroller.current;
        if (el) {
          const rect = el.getBoundingClientRect();
          if (e.clientX < rect.left + 40) el.scrollLeft -= 25;
          if (e.clientX > rect.right - 40) el.scrollLeft += 25;
        }
      },
      onDrop(e: DragEvent) {
        if (!drag) return;
        e.preventDefault();
        e.stopPropagation();
        if (before !== drag.id) update(drag, { status }, before);
        setDrag(undefined);
        setOver(undefined);
      },
    };
  }
  function card(i: JiraIssue) {
    const count = comments.filter((c) => c.issueId === i.id).length;
    return (
      <button
        key={i.id}
        className={"j-card" + (drag?.id === i.id ? " dragging" : "")}
        onClick={() => open(i.id)}
        draggable
        onDragStart={(e) => {
          e.dataTransfer.setData("text/plain", "CODI-" + i.id);
          e.dataTransfer.effectAllowed = "move";
          setDrag(i);
        }}
        onDragEnd={() => {
          setDrag(undefined);
          setOver(undefined);
        }}
        {...dropZone(i.status, i.id)}
      >
        <span className="j-summary">{i.summary}</span>
        {i.label && (
          <span data-label={i.label} className="j-label">
            {i.label}
          </span>
        )}
        <span className="j-meta">
          <Kind kind={i.kind} />
          <span className={i.status === "Done" ? "line-through" : ""}>CODI-{i.id}</span>
          <span className="j-spacer" />
          {count > 0 && (
            <>
              <MessageSquare size={13} />
              {count}
            </>
          )}
          <Priority priority={i.priority} />
          <Avatar person={person(i.assignee)} />
        </span>
      </button>
    );
  }

  return (
    <div className="jira j-page">
      <header className="j-bar">
        <button
          aria-label="Toggle sidebar"
          title="Toggle sidebar"
          aria-expanded={!collapsed}
          onClick={() => setCollapsed(!collapsed)}
        >
          <Menu size={19} />
        </button>
        <Link className="j-brand" to="/jira" aria-label="Jira home">
          <JiraLogo brand size={27} />
          Jira
        </Link>
        <span className="j-demo">Demo</span>
        <div className="j-global">
          <label className="j-search">
            <Search size={17} />
            <input
              type="search"
              aria-label="Search issues"
              placeholder="Search issues"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </label>
          <button className="j-primary" onClick={() => setCreate(backlog ? "New" : "Ready")}>
            <Plus size={18} /> Create
          </button>
        </div>
        <span className="j-user">
          <Avatar person={person(user.id)} />
        </span>
      </header>
      <div className="j-work">
        {!collapsed && (
          <aside>
            <div className="j-project">
              <span>
                <Layers size={22} />
              </span>
              <div>
                Codi Platform<small>Software project</small>
              </div>
            </div>
            <h3>Planning</h3>
            {["Backlog", "Kanban board"].map((name, index) => (
              <button
                key={name}
                aria-current={backlog === (index === 0) ? "page" : undefined}
                onClick={() => {
                  setParams(index ? {} : { view: "backlog" });
                  if (window.innerWidth < 850) setCollapsed(true);
                }}
              >
                {index ? <Columns3 size={18} /> : <Rows3 size={18} />}
                {name}
              </button>
            ))}
            <hr />
            <h3>Filters</h3>
            {[
              [user.id, "My issues"],
              ["none", "Unassigned"],
            ].map(([id, name]) => (
              <button
                key={id}
                aria-label={name}
                aria-pressed={assignee === id}
                onClick={() => {
                  setAssignee(assignee === id ? "" : id!);
                  if (window.innerWidth < 850) setCollapsed(true);
                }}
              >
                {id === "none" ? <UserRound size={17} /> : <Avatar person={person(user.id)} />}
                {name}
              </button>
            ))}
            <Link to="/tasks">
              <ArrowLeft size={17} /> Agent Factory
            </Link>
          </aside>
        )}
        <main>
          <div className="j-crumb">
            Projects <span>/</span> Codi Platform
          </div>
          <div className="j-title">
            <h1>{backlog ? "Backlog" : "Kanban board"}</h1>
            {!backlog && (
              <div className="j-arrows">
                {[-1, 1].map((n) => (
                  <button
                    key={n}
                    aria-label={n < 0 ? "Previous columns" : "Next columns"}
                    onClick={() =>
                      scroller.current?.scrollBy({
                        left: n * (window.innerWidth < 850 ? 290 : 480),
                        behavior: "smooth",
                      })
                    }
                  >
                    {n < 0 ? <ChevronLeft size={18} /> : <ChevronRight size={18} />}
                  </button>
                ))}
              </div>
            )}
          </div>
          <div className="j-filters">
            <div className="j-faces">
              {people.slice(0, 5).map((p) => (
                <button
                  key={p.id}
                  aria-pressed={assignee === p.id}
                  aria-label={"Filter by " + p.name}
                  onClick={() => setAssignee(assignee === p.id ? "" : p.id)}
                >
                  <Avatar person={p} />
                </button>
              ))}
            </div>
            <JiraSelect
              label="Assignee filter"
              filter="Assignees"
              placeholder="Assignee"
              value={assignee}
              onChange={setAssignee}
              options={assignees(people)}
            />
            <JiraSelect
              label="Issue type filter"
              filter="types"
              placeholder="Type"
              value={kind}
              onChange={setKind}
              options={kinds}
            />
            <JiraSelect
              label="Priority filter"
              filter="priorities"
              placeholder="Priority"
              value={priority}
              onChange={setPriority}
              options={priorities}
            />
            {filters && (
              <button onClick={clear}>
                <X size={15} /> Clear
              </button>
            )}
            <span className="j-spacer" />
            <span className="j-count">
              {visible.filter((i) => backlog || i.status !== "New").length} issues
            </span>
          </div>
          {board.error && (
            <button onClick={() => void board.refetch()}>Refresh failed. Retry</button>
          )}
          {backlog ? (
            <div className="j-list">
              {JIRA_STATUSES.map((status) => {
                const rows = visible.filter((i) => i.status === status);
                return (
                  <section key={status}>
                    <h2>
                      {status} <span>{rows.length}</span>
                    </h2>
                    {rows.map((i) => (
                      <div key={i.id} className="j-row">
                        <button onClick={() => open(i.id)}>
                          <Kind kind={i.kind} />
                          <small className={status === "Done" ? "line-through" : ""}>
                            CODI-{i.id}
                          </small>
                          <span>{i.summary}</span>
                        </button>
                        {i.label && (
                          <span data-label={i.label} className="j-label">
                            {i.label}
                          </span>
                        )}
                        <Priority priority={i.priority} />
                        <Avatar person={person(i.assignee)} />
                        <JiraSelect
                          label={"Status of CODI-" + i.id}
                          value={status}
                          onChange={(value) => update(i, { status: value as Status })}
                          options={statuses}
                        />
                      </div>
                    ))}
                    {status === "New" && (
                      <button onClick={() => setCreate(status)}>
                        <Plus size={16} /> Create issue
                      </button>
                    )}
                  </section>
                );
              })}
            </div>
          ) : (
            <div ref={scroller} className="j-board">
              {columns.map((status) => {
                const cards = visible.filter((i) => i.status === status);
                return (
                  <section key={status} aria-label={status} {...dropZone(status)}>
                    <h2>
                      {status} {status === "Done" && <Check size={14} color="#22a06b" />}
                      <span>{cards.length}</span>
                      <button aria-label={"Create in " + status} onClick={() => setCreate(status)}>
                        <Plus size={16} />
                      </button>
                    </h2>
                    {cards.map(card)}
                    {!cards.length && (
                      <div className="j-empty">
                        <Grip size={16} /> {filters ? "No matching issues" : "Drop issues here"}
                      </div>
                    )}
                  </section>
                );
              })}
            </div>
          )}
        </main>
      </div>
      {(current || create) && (
        <JiraDialog
          key={current?.id ?? "new"}
          issue={current}
          initial={create ?? "Ready"}
          board={data}
          onClose={close}
          save={async (change) => {
            const result = await mutation.mutateAsync(change);
            if (change.action === "create") {
              clear();
              setCreate(undefined);
              open(result.id);
            }
          }}
          pending={mutation.isPending}
        />
      )}
    </div>
  );
}
