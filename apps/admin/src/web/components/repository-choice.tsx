/** Which repositories a part works on: what is chosen now, and another choice until it is saved. */

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { PlusIcon, TriangleAlertIcon, XIcon } from "lucide-react";
import { useState, type FormEvent, type ReactNode } from "react";
import type { ChoiceArea, ChoiceEffect, ChoiceView, RepositoryRef } from "@af/admin-api";
import type { RepositoryChoice, Scopes } from "@af/core";
import { GITHUB_SCOPE, GITLAB_SCOPE, namesNothing, withCoverage } from "@af/core/scopes";
import { HostIcon } from "@/components/code";
import { Segments } from "@/components/filters";
import { Loaded } from "@/components/loaded";
import { Panel, Section } from "@/components/page";
import { Refusal } from "@/components/refusal";
import { RepositoryTree } from "@/components/repository-tree";
import { Ago } from "@/components/time";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { post, useApi, type Json } from "@/lib/api";
import { count, errorMessage } from "@/lib/format";
import { HOSTS } from "@/lib/links";

type Host = RepositoryRef["provider"];

interface Draft {
  choice: RepositoryChoice;
  /** Goes back to what the settings name, also when they change later. */
  settings: boolean;
  /** Of when the choice was that this one changes. */
  seen: string | null;
}

const NOTHING: RepositoryChoice = {
  gitlab: { names: [], except: [] },
  github: { names: [], except: [] },
};
const sorted = ({ names, except }: Scopes) => [names.toSorted(), except.toSorted()];
const same = (one: RepositoryChoice, other: RepositoryChoice) =>
  JSON.stringify([sorted(one.gitlab), sorted(one.github)]) ===
  JSON.stringify([sorted(other.gitlab), sorted(other.github)]);

export function ChooseRepositories({
  area,
  taken,
}: {
  area: ChoiceArea;
  /** When a choice counts. */
  taken: ReactNode;
}) {
  const query = useApi<ChoiceView>(`/${area}/choice`);
  return (
    <Loaded query={query}>
      {(view) => <Chooser area={area} view={view} taken={taken} reload={query.refetch} />}
    </Loaded>
  );
}

function Chooser({
  area,
  view,
  taken,
  reload,
}: {
  area: ChoiceArea;
  view: Json<ChoiceView>;
  taken: ReactNode;
  reload: () => Promise<unknown>;
}) {
  const client = useQueryClient();
  const [draft, setDraft] = useState<Draft | null>(null);
  const save = useMutation({
    mutationFn: ({ choice, settings, seen }: Draft) =>
      post<ChoiceView>(`/${area}/choice`, { chosen: settings ? null : choice, seen }),
    onSuccess: (saved) => {
      client.setQueryData([`/${area}/choice`, {}], saved);
      setDraft(null);
      void client.invalidateQueries({
        predicate: ({ queryKey: [path] }) => !String(path).startsWith(`/${area}/choice`),
      });
    },
  });
  const inUse = view.chosen ?? view.settings ?? NOTHING;
  const choice = draft?.choice ?? inUse;
  const change = (next: RepositoryChoice, settings = false) => {
    save.reset();
    setDraft(
      !settings && same(next, inUse)
        ? null
        : { choice: next, settings, seen: draft?.seen ?? view.at },
    );
  };
  const nothing = namesNothing(choice);
  // An index of nothing would be a run that fails. Auto review may well have nothing to do.
  const refused = nothing && area === "index";
  /** What the next run takes out of the index because of this. */
  const effect = useQuery({
    queryKey: ["/index/choice/effect", choice],
    queryFn: () => post<ChoiceEffect>("/index/choice/effect", { chosen: choice }),
    enabled: area === "index" && !!draft && !nothing,
  });
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
      <Section
        title="Groups and repositories"
        description="Tick a group for everything in it, now and later. Open it to leave a part out."
      >
        <RepositoryTree area={area} hosts={view.hosts} choice={choice} onChange={change} />
      </Section>
      <Section
        title="Chosen"
        className="lg:sticky lg:top-6"
        description={
          draft?.settings ? (
            "What the settings name. Nothing is saved yet."
          ) : draft ? (
            "Nothing is saved yet."
          ) : view.chosen ? (
            <>
              Chosen {view.by ? `by ${view.by} ` : ""}
              <Ago at={view.at} />, in place of what the settings name.
            </>
          ) : view.settings ? (
            "This is what the settings name. It counts until you choose something else."
          ) : (
            "Nobody has chosen anything yet, and what the settings name is not known here before the next start."
          )
        }
      >
        <Panel className="grid grid-cols-[minmax(0,1fr)] gap-4 p-4">
          {nothing && <p className="text-muted-foreground">Nothing is chosen.</p>}
          {(["gitlab", "github"] as const).map((host) => (
            <Chosen
              key={host}
              host={host}
              scopes={choice[host]}
              onChange={(scopes) => change({ ...choice, [host]: scopes })}
            />
          ))}
          <AddPath hosts={view.hosts} choice={choice} onChange={change} />
          {draft && effect.data && <Dropped {...effect.data.dropped} />}
          {draft && effect.error && (
            <div className="grid justify-items-start gap-3">
              <p role="alert" className="text-destructive">
                What the next run removes from the index could not be found out.{" "}
                {errorMessage(effect.error)}
              </p>
              <Button variant="outline" size="sm" onClick={() => void effect.refetch()}>
                Try again
              </Button>
            </div>
          )}
          <Refusal error={save.error} />
          <div className="flex flex-wrap items-center gap-2 border-t pt-4">
            <Button
              disabled={!draft || refused || effect.isLoading || save.isPending}
              onClick={() => draft && save.mutate(draft)}
            >
              {save.isPending ? "Saving…" : "Save"}
            </Button>
            {draft && (
              <Button
                variant="outline"
                disabled={save.isPending}
                onClick={() => {
                  save.reset();
                  setDraft(null);
                  void reload();
                }}
              >
                Discard
              </Button>
            )}
            {view.chosen && view.settings && !draft?.settings && (
              <Button
                variant="ghost"
                disabled={save.isPending}
                onClick={() => change(view.settings!, true)}
              >
                Use the settings again
              </Button>
            )}
          </div>
          <p className="text-muted-foreground">
            {refused ? "Choose at least one group or repository." : taken}
          </p>
        </Panel>
      </Section>
    </div>
  );
}

function Chosen({
  host,
  scopes,
  onChange,
}: {
  host: Host;
  scopes: Scopes;
  onChange: (scopes: Scopes) => void;
}) {
  const { names, except } = scopes;
  if (!names.length) return null;
  const list = (paths: string[], covered: boolean) => (
    <ul>
      {paths.toSorted().map((path) => (
        <li key={path} className="flex items-start justify-between gap-2">
          <span className="min-w-0 py-1 [overflow-wrap:anywhere]">{path}</span>
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={covered ? `Remove ${path}` : `Do not leave out ${path}`}
            onClick={() => onChange(withCoverage(scopes, path, !covered))}
          >
            <XIcon />
          </Button>
        </li>
      ))}
    </ul>
  );
  return (
    <div role="group" aria-label={`Chosen on ${HOSTS[host]}`} className="grid gap-1">
      <h3 className="flex items-center gap-2 font-medium">
        <HostIcon provider={host} />
        <span aria-hidden="true">{HOSTS[host]}</span>
      </h3>
      {list(names, true)}
      {except.length > 0 && (
        <>
          <h4 className="pt-1 text-muted-foreground">Left out</h4>
          {list(except, false)}
        </>
      )}
    </div>
  );
}

/** For what the lists do not show, such as a group that this account is not in. */
function AddPath({
  hosts,
  choice,
  onChange,
}: {
  hosts: Host[];
  choice: RepositoryChoice;
  onChange: (choice: RepositoryChoice) => void;
}) {
  const [picked, setPicked] = useState<string>();
  const [path, setPath] = useState("");
  const [wrong, setWrong] = useState(false);
  const host = hosts.find((one) => one === picked) ?? hosts[0];
  if (!host) return null;
  const add = (event: FormEvent) => {
    event.preventDefault();
    const name = path.trim().replace(/^\/+|\/+$/g, "");
    if (!(host === "github" ? GITHUB_SCOPE : GITLAB_SCOPE).test(name)) return setWrong(true);
    onChange({ ...choice, [host]: withCoverage(choice[host], name, true) });
    setPath("");
  };
  return (
    <form onSubmit={add} className="grid gap-2 border-t pt-4">
      {hosts.length > 1 && (
        <Segments
          label="Code host"
          options={hosts.map((value) => ({ value, label: HOSTS[value] }))}
          value={host}
          onChange={setPicked}
        />
      )}
      <div className="flex gap-2">
        <Input
          aria-label="Path of a group or repository"
          placeholder={host === "github" ? "owner or owner/repository" : "group/subgroup"}
          value={path}
          aria-invalid={wrong}
          onChange={({ target }) => {
            setPath(target.value);
            setWrong(false);
          }}
        />
        <Button type="submit" variant="outline" disabled={!path.trim()}>
          <PlusIcon />
          Add
        </Button>
      </div>
      {wrong && (
        <p role="alert" className="text-destructive">
          This is not a path on {HOSTS[host]}. Leave out the address of the host.
        </p>
      )}
    </form>
  );
}

/** The repositories that the next run takes out of the index because of this. */
function Dropped({ count: all, first }: Json<ChoiceEffect>["dropped"]) {
  if (!all) return null;
  const rest = all - first.length;
  return (
    <div role="status" className="flex gap-3 border-l-2 border-warning pl-3">
      <TriangleAlertIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-warning" />
      <p className="[overflow-wrap:anywhere]">
        The next run removes {count(all, "repository", "repositories")} from the index:{" "}
        {first.join(", ")}
        {rest > 0 && ` and ${count(rest, "other")}`}.
      </p>
    </div>
  );
}
