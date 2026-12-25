import { JiraSelect, kinds, priorities, statuses, assignees } from "@/components/jira-select";
import { RepositorySearch } from "@/components/repository-search";
import { jiraGitLabPath, jiraRepository, withJiraRepository } from "@af/core/jira";
import {
  JIRA_BOT,
  jiraCommand,
  type JiraIssue,
  type JiraBoard,
  type JiraChange,
  type JiraFields,
} from "@af/core/api-contract";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Bot, ArrowUpRight, AtSign } from "lucide-react";
import { useRef, useState } from "react";
import { Link } from "react-router";
import { Dialog, DialogBody, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Avatar, Kind } from "./jira-icons";
import { JiraInlineField, type JiraDraft } from "./jira-inline-field";
import { useSession } from "@/lib/session";
import { errorMessage } from "@/lib/format";

interface Props {
  issue?: JiraIssue;
  board: JiraBoard;
  initial: JiraFields["status"];
  onClose: () => void;
  save: (change: JiraChange) => Promise<void>;
  pending: boolean;
}
export function JiraDialog({ issue, board, initial, onClose, save, pending }: Props) {
  const { user, client } = useSession();
  const [draft, setDraft] = useState<JiraDraft>();
  const dirty = draft?.value !== draft?.original;
  // Keep mutations and Codi commands on the saved issue until the draft is resolved.
  const locked = pending || dirty;
  const [error, setError] = useState("");
  const [text, setText] = useState("");
  const [nonce, setNonce] = useState(() => crypto.randomUUID());
  const heading = useRef<HTMLHeadingElement>(null);
  const composer = useRef<HTMLTextAreaElement>(null);
  const mention = text.trimStart().toLowerCase();
  const command = jiraCommand.test(text.trim());
  const catalog = useQuery({
    queryKey: ["catalog"],
    queryFn: () => client.catalog(),
    enabled: command,
    staleTime: 60000,
  });
  const repos =
    catalog.data?.tlas.flatMap((t) => t.repos.map((r) => ({ ...r, tlaKey: t.key }))) ?? [];
  const queryClient = useQueryClient();
  const gitlab = command ? jiraGitLabPath(text.trim(), repos) : null;
  const target = issue && command && !gitlab ? jiraRepository(issue, text, repos) : null;
  const destination = gitlab ?? (target && target.tlaKey + "/" + target.name);
  const person = (id: string | null) => board.people.find((p) => p.id === id);
  const comments = board.comments.filter((c) => c.issueId === issue?.id);
  const send = async (change: JiraChange) => {
    setError("");
    try {
      await save(change);
      if (change.action === "comment") {
        if (gitlab) void queryClient.invalidateQueries({ queryKey: ["catalog"] });
        setText("");
        setNonce(crypto.randomUUID());
      }
      setDraft(undefined);
    } catch (err) {
      setError(errorMessage(err));
    }
  };
  const update = (fields: Partial<JiraFields>, revision?: number) => {
    if (issue)
      void send({ action: "update", id: issue.id, revision: revision ?? issue.revision, fields });
  };
  function edit(next?: JiraDraft) {
    setError("");
    setDraft(next);
  }
  function inline(field: JiraDraft["field"]) {
    if (!issue) return null;
    return (
      <JiraInlineField
        field={field}
        issue={issue}
        draft={draft}
        disabled={draft?.field === field ? pending : locked}
        onDraft={edit}
        onSave={({ field, value, revision }) => update({ [field]: value.trim() }, revision)}
      />
    );
  }
  function compose(value: string) {
    setText(value);
    setNonce(crypto.randomUUID());
    composer.current?.focus();
  }
  const people = assignees(board.people, user.id);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        className={"jira j-dialog" + (issue ? "" : " j-form")}
        aria-describedby={undefined}
        onEscapeKeyDown={(event) => {
          if (!draft) return;
          event.preventDefault();
          if (!pending && !event.isComposing) edit();
        }}
        onPointerDownOutside={(event) => {
          if (dirty) event.preventDefault();
        }}
        onOpenAutoFocus={(e) => {
          if (issue) {
            e.preventDefault();
            heading.current?.focus();
          }
        }}
      >
        <DialogTitle ref={heading} tabIndex={-1} className="j-dialog-title">
          {issue ? (
            <>
              <Kind kind={issue.kind} /> Codi Platform <span>/</span> CODI-{issue.id}
            </>
          ) : (
            "Create issue"
          )}
        </DialogTitle>
        {error && <p role="alert">{error}</p>}
        {!issue ? (
          <form
            className="contents"
            onSubmit={(e) => {
              e.preventDefault();
              const f = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
              const fields = { ...f, assignee: f.assignee || null } as JiraFields;
              void send({ action: "create", fields });
            }}
          >
            <DialogBody className="j-body j-edit">
              <label>
                Summary
                <input
                  name="summary"
                  required
                  maxLength={240}
                  placeholder="What needs to be done?"
                />
              </label>
              <label>
                Description
                <textarea
                  name="description"
                  rows={6}
                  maxLength={12000}
                  placeholder="Add context, acceptance criteria, and an optional Repo: TEAM/name line."
                />
              </label>
              <div className="j-fields">
                <label>
                  Issue type
                  <JiraSelect name="kind" label="Issue type" defaultValue="Task" options={kinds} />
                </label>
                <label>
                  Status
                  <JiraSelect
                    name="status"
                    label="Status"
                    defaultValue={initial}
                    options={statuses}
                  />
                </label>
                <label>
                  Assignee
                  <JiraSelect
                    name="assignee"
                    label="Assignee"
                    defaultValue={user.id}
                    options={people}
                  />
                </label>
                <label>
                  Priority
                  <JiraSelect
                    name="priority"
                    label="Priority"
                    defaultValue="Medium"
                    options={priorities}
                  />
                </label>
                <label>
                  Label
                  <input name="label" maxLength={32} placeholder="Add a label" />
                </label>
              </div>
            </DialogBody>
            <div className="j-buttons">
              <button type="button" onClick={onClose}>
                Cancel
              </button>
              <button disabled={pending} className="j-primary">
                Create issue
              </button>
            </div>
          </form>
        ) : (
          <DialogBody className="j-body j-detail">
            <article>
              {inline("summary")}
              <h2>Description</h2>
              {inline("description")}
              <h2>Activity</h2>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (locked) return;
                  void send({
                    action: "comment",
                    id: issue.id,
                    revision: issue.revision,
                    body: text,
                    nonce,
                  });
                }}
              >
                <textarea
                  readOnly={pending}
                  ref={composer}
                  value={text}
                  rows={3}
                  maxLength={4000}
                  aria-label="Add a comment"
                  placeholder="Add a comment or mention @Codi-Integration…"
                  onChange={(e) => {
                    setText(e.target.value);
                    setNonce(crypto.randomUUID());
                  }}
                />
                {mention.startsWith("@") && JIRA_BOT.toLowerCase().startsWith(mention) && (
                  <button
                    className="j-suggest"
                    type="button"
                    onClick={() => compose(JIRA_BOT + " implement this ticket ")}
                  >
                    <Bot size={16} /> {JIRA_BOT}
                  </button>
                )}
                {command && (
                  <div className="j-warning">
                    {issue.assignee !== user.id
                      ? "Assign this issue to yourself to start work."
                      : destination
                        ? `Start a real Codi Box as ${user.displayName} in ${destination}? It can publish changes.`
                        : "Choose a repository or name one in the command. Sending a command can start a real Codi Box."}
                    <div className="mt-2">
                      <RepositorySearch
                        catalog={catalog.data}
                        catalogError={catalog.error}
                        loading={catalog.isPending}
                        disabled={locked}
                        invalid={false}
                        value={gitlab ? { slug: gitlab } : target}
                        onChange={({ slug, ref }) => {
                          const name = ref ? ref.tla + "/" + ref.repo : "gitlab:" + slug;
                          compose(withJiraRepository(text, name));
                        }}
                      />
                    </div>
                  </div>
                )}
                <div className="j-buttons">
                  <button
                    type="button"
                    className="j-bot"
                    onClick={() =>
                      compose(
                        command
                          ? text
                          : JIRA_BOT +
                              " implement this ticket " +
                              text.replace(/^@Codi-Integration\s*/i, ""),
                      )
                    }
                  >
                    <AtSign size={15} /> Codi-Integration
                  </button>
                  <button
                    className="j-primary"
                    disabled={locked || !text.trim() || (command && catalog.isFetching)}
                  >
                    {command ? "Send command" : "Comment"}
                  </button>
                </div>
              </form>
              {comments
                .slice()
                .reverse()
                .map((c) => (
                  <div className="j-comment" key={c.id}>
                    {c.bot ? (
                      <span className="j-avatar tone-0">
                        <Bot size={17} />
                      </span>
                    ) : (
                      <Avatar person={person(c.author)} you={c.author === user.id} />
                    )}
                    <div>
                      <strong>
                        {c.bot ? "Codi-Integration" : (person(c.author)?.name ?? "Former user")}
                      </strong>{" "}
                      <time>
                        {new Date(c.createdAt).toLocaleString(undefined, {
                          dateStyle: "medium",
                          timeStyle: "short",
                        })}
                      </time>
                      <p>{c.body}</p>
                      {c.task && (
                        <div className="j-links">
                          <Link to={"/c/" + c.task.id}>
                            View Codi Box · {c.task.status.replaceAll("_", " ")}{" "}
                            <ArrowUpRight size={14} />
                          </Link>
                          {c.task.mr && /^https?:\/\//i.test(c.task.mr) && (
                            <a target="_blank" rel="noreferrer" href={c.task.mr}>
                              Merge request <ArrowUpRight size={14} />
                            </a>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                ))}
            </article>
            <section>
              <JiraSelect
                label="Status"
                value={issue.status}
                disabled={locked}
                options={statuses}
                onChange={(v) => update({ status: v as JiraFields["status"] })}
              />
              <h2>Details</h2>
              <label>
                Assignee
                <JiraSelect
                  label="Assignee"
                  value={issue.assignee ?? ""}
                  disabled={locked}
                  options={people}
                  onChange={(v) => update({ assignee: v || null })}
                />
              </label>
              {issue.assignee !== user.id && (
                <button
                  disabled={locked}
                  className="j-link"
                  onClick={() => update({ assignee: user.id })}
                >
                  Assign to me
                </button>
              )}
              <dl>
                <dt>Reporter</dt>
                <dd>{person(issue.reporter)?.name ?? "Codi Platform"}</dd>
                <dt>Priority</dt>
                <dd>
                  <JiraSelect
                    label="Priority"
                    value={issue.priority}
                    showIcon
                    disabled={locked}
                    options={priorities}
                    onChange={(priority) =>
                      update({ priority: priority as JiraFields["priority"] })
                    }
                  />
                </dd>
                <dt>Issue type</dt>
                <dd>
                  <JiraSelect
                    label="Issue type"
                    value={issue.kind}
                    showIcon
                    disabled={locked}
                    options={kinds}
                    onChange={(kind) => update({ kind: kind as JiraFields["kind"] })}
                  />
                </dd>
                <dt>Label</dt>
                <dd>{inline("label")}</dd>
              </dl>
            </section>
          </DialogBody>
        )}
      </DialogContent>
    </Dialog>
  );
}
