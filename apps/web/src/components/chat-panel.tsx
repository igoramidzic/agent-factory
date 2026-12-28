import type { ChatRepository, TaskDetailDto } from "@af/core/api-contract";
import { FileTextIcon, FolderIcon, ScrollTextIcon } from "lucide-react";
import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { useLocation, useSearchParams } from "react-router";
import { AgentsPanel } from "@/components/agents-panel";
import { ChangesPanel, type ChangesTarget } from "@/components/changes-panel";
import { DocumentPanel, documentIcon } from "@/components/documents";
import { PlanPanel } from "@/components/plan";
import { ProjectSetupPanel, useSaveSetup, type SetupEdits } from "@/components/project-setup";
import type { RequestLink } from "@/components/publication-step";
import { RequestDetail } from "@/components/request-detail";
import { REQUEST_WORDS } from "@/components/request-parts";
import { RequestsPanel } from "@/components/requests-panel";
import { SideChat, useSideChat } from "@/components/side-chat";
import {
  NEW_TAB_ICON,
  NewTab,
  PANEL_TOOLS,
  SidePanel,
  type SidePanelTab,
} from "@/components/side-panel";
import { SkillPanel } from "@/components/skill-panel";
import { OpenSource, SourcePreview } from "@/components/source-preview";
import { SLIDE_MS } from "@/components/task-split";
import type { ChatChanges } from "@/hooks/use-changes";
import {
  showsPlan,
  skillOfTab,
  skillTab,
  usePanelState,
  usePanelTabs,
  useSideBySide,
  type PanelTab,
} from "@/hooks/use-panel";
import type { TaskEvents } from "@/hooks/use-task-events";
import type { TimelineItem, WrittenDocument } from "@/lib/timeline";
import { AGENT_PARAM, agentNews, knownAgents } from "@/lib/agents";
import { knownDocuments } from "@/lib/documents";
import { knownPlans, waitingPlan } from "@/lib/plans";
import { useSession } from "@/lib/session";
import type { Source } from "@/lib/sources";
import { isActive } from "@/lib/task-list";

/**
 * The address names the sub-agent shown beside the chat, so a link can lead to one. `shown` says
 * whether they are, and `show` shows them.
 */
function useNamedAgent(available: boolean, shown: boolean, show: () => void) {
  const [search, setSearch] = useSearchParams();
  const named = search.get(AGENT_PARAM) ?? undefined;
  const name = useCallback(
    (agentId?: string) => {
      if (agentId === named) return;
      setSearch(
        (current) => {
          const next = new URLSearchParams(current);
          if (agentId) next.set(AGENT_PARAM, agentId);
          else next.delete(AGENT_PARAM);
          return next;
        },
        { replace: true },
      );
    },
    [setSearch, named],
  );
  // Going to such an address opens it each time: it may have been closed since the last visit.
  const visit = useLocation().key;
  const onVisit = useEffectEvent(show);
  useEffect(() => {
    if (named && available) onVisit();
  }, [named, available, visit]);
  // Once they are put away, the address names none of them.
  const wereShown = useRef(false);
  useEffect(() => {
    if (wereShown.current && !shown) name(undefined);
    wereShown.current = shown;
  }, [shown, name]);
  return [named, name] as const;
}

/** Shows each document the agent writes from now on. Not those the chat arrived with. */
function useWritten(
  documents: readonly WrittenDocument[],
  settled: boolean,
  show: (id: string) => void,
) {
  const seen = useRef<Set<string>>(undefined);
  const onWritten = useEffectEvent(show);
  useEffect(() => {
    if (!settled) return;
    const before = seen.current;
    seen.current = new Set(documents.map(({ id }) => id));
    const added = before && documents.findLast(({ id }) => !before.has(id));
    if (added) onWritten(added.id);
  }, [settled, documents]);
}

/**
 * Shows the plan that waits for a decision, once: as it comes in, or on the first visit after.
 */
function useWaitingPlan(
  id: string,
  seq: number | undefined,
  settled: boolean,
  show: (seq: number) => void,
) {
  const onWaiting = useEffectEvent(show);
  useEffect(() => {
    if (settled && seq !== undefined && showsPlan(id, seq)) onWaiting(seq);
  }, [id, seq, settled]);
}

/** The settings beside a project's setup chat. They stand in place of the panel's own tabs. */
function useSetupPanel(feed: TaskEvents, wide: boolean) {
  const save = useSaveSetup();
  const [edits, setEdits] = useState<SetupEdits>({});
  const [chosen, show] = useState<boolean>();
  const answer = feed.events.findLast((e) => e.type === "task.completed")?.payload.summary;
  return {
    panel: { save, edits, setEdits, answer: typeof answer === "string" ? answer : "" },
    show,
    // They open by themselves only once the agent has suggested them.
    shown: chosen ?? (wide && answer !== undefined),
  };
}

export type ChatPanelState = ReturnType<typeof useChatPanel>;

/**
 * What stands beside a chat, each in a tab of its own. A source opened from the conversation
 * covers them until it is closed. A project's setup has only its settings.
 */
export function useChatPanel({
  id,
  task,
  feed,
  items,
  forward,
}: {
  id: string;
  task: TaskDetailDto | undefined;
  feed: TaskEvents;
  items: readonly TimelineItem[];
  /** Sends the main chat what a side chat asks of it. */
  forward: Parameters<typeof useSideChat>[4];
}) {
  const isSetup = !!task?.setupEnvironment;
  const wide = useSideBySide();
  const [state, setState] = usePanelState(id);
  const setup = useSetupPanel(feed, wide);

  // The sub-agents this chat started that still have a chat to read, and what it heard of each.
  const started = task?.agents;
  const agents = useMemo(
    () => knownAgents(started, items).filter((agent) => !agent.archived),
    [started, items],
  );
  const news = useMemo(() => agentNews(items), [items]);
  // What this chat's agent wrote, each opened in a tab of its own. One shows its latest
  // version, also as it changes, until another is chosen.
  const documents = useMemo(() => knownDocuments(items), [items]);
  const [versions, setVersions] = useState<Readonly<Record<string, number | undefined>>>({});
  const showVersion = useCallback(
    (documentId: string, version: number | undefined) =>
      setVersions((versions) => ({ ...versions, [documentId]: version })),
    [],
  );

  const plans = useMemo(() => knownPlans(items), [items]);
  const waiting = waitingPlan(task, plans)?.seq;
  /** An earlier plan that was opened. Without one, the latest is shown. */
  const [earlierPlan, setEarlierPlan] = useState<number>();

  const provider = task?.requestsProvider;
  const available = {
    changes: true,
    plan: plans.length > 0,
    requests: !!provider,
    // A sub-agent takes word only from the chat that started it.
    "side-chat": !!task?.sideChatAvailable && !isSetup && !task.agent,
    "sub-agents": agents.length > 0,
    // Where a message can start with a skill, one that did opens it.
    skill: task?.workflow === "conversation" && !isSetup,
  };
  const tabs = usePanelTabs(
    id,
    (tool, tabId) =>
      tool === "document" ? documents.some((document) => document.id === tabId) : available[tool],
    state !== "closed",
  );
  // The repository's tab is named the way its host names them.
  const tools = PANEL_TOOLS.filter((tool) => available[tool.id]).map((tool) =>
    tool.id === "requests" && provider
      ? {
          ...tool,
          label: REQUEST_WORDS[provider].many,
          hint: `Browse the repository's ${REQUEST_WORDS[provider].some}`,
        }
      : tool,
  );
  const [source, setSource] = useState<Source>();
  const sourceLeaving = useRef<ReturnType<typeof setTimeout>>(undefined);
  const [request, setRequest] = useState<RequestLink>();
  /** The repository chosen in the changes. Without one, they follow the chat's work. */
  const [repository, setRepository] = useState<ChatRepository>();
  const [target, setTarget] = useState<ChangesTarget>();

  const tab = source ? undefined : tabs.active;
  const settings = isSetup && !source;
  const opened = state === "full" ? "full" : "open";
  const shown = settings ? (setup.shown ? opened : "closed") : state;
  const beside = shown !== "closed";
  const side = useSideChat(
    id,
    task,
    beside && tab?.tool === "side-chat" ? tab.id : undefined,
    beside && available["side-chat"],
    forward,
  );

  /** Opens it beside the chat, or leaves it over the chat. */
  const reveal = useCallback(() => setState((now) => (now === "full" ? now : "open")), [setState]);
  const openTab = tabs.open;
  const open = useCallback(
    (tool: NonNullable<PanelTab["tool"]>, tabId?: string) => {
      setSource(undefined);
      openTab(tool, tabId);
      reveal();
    },
    [openTab, reveal],
  );
  const hasAgents = available["sub-agents"];
  const [agentShown, nameAgent] = useNamedAgent(
    hasAgents,
    state !== "closed" && tabs.tabs.some((t) => t.tool === "sub-agents"),
    () => open("sub-agents"),
  );
  const openSource = useCallback(
    (file: Source) => {
      // One opened while the last slides away stays.
      clearTimeout(sourceLeaving.current);
      setSource(file);
      reveal();
    },
    [reveal],
  );
  const openAgents = useCallback(
    (agentId?: string) => {
      nameAgent(agentId);
      open("sub-agents");
    },
    [open, nameAgent],
  );
  const openRequest = useCallback(
    (link: RequestLink) => {
      setRequest(link);
      open("requests");
    },
    [open],
  );
  const openSideChat = useCallback((chatId: string) => open("side-chat", chatId), [open]);
  const openSkill = useCallback((name: string) => open("skill", skillTab(name)), [open]);
  const openDocument = useCallback(
    (documentId: string, version?: number) => {
      showVersion(documentId, version);
      open("document", documentId);
    },
    [open, showVersion],
  );

  const openPlan = useCallback(
    (seq?: number) => {
      setEarlierPlan(seq);
      open("plan");
    },
    [open],
  );

  const settled = !feed.loading && !!task;
  // Only where that leaves the chat in view, and never over something being typed in the panel.
  const opensItself = () =>
    wide &&
    !isSetup &&
    state !== "full" &&
    !document.activeElement?.matches(
      '[aria-label="Side panel"] :is(textarea, input, [role="textbox"])',
    );
  useWritten(documents, settled, (documentId) => {
    if (opensItself()) openDocument(documentId);
  });
  useWaitingPlan(id, waiting, settled, () => {
    if (opensItself()) openPlan();
  });
  // What the chat arrives with, such as a sub-agent its address names, opens just after its
  // history is in. Only what opens or closes from then on slides.
  const [arrived, setArrived] = useState(false);
  useEffect(() => {
    if (!settled) return;
    const timer = setTimeout(() => setArrived(true), 150);
    return () => clearTimeout(timer);
  }, [settled]);

  const button = useRef<HTMLButtonElement>(null);
  const close = () => {
    setState(() => "closed");
    if (isSetup) {
      setSource(undefined);
      setup.show(false);
    }
    // Once the conversation can take the focus again.
    requestAnimationFrame(() => button.current?.focus({ preventScroll: true }));
  };
  const tabIds = tabs.tabs.map((t) => t.id);
  const chatPlans = useMemo(() => ({ onOpen: openPlan, waiting }), [openPlan, waiting]);
  return {
    /** Whether it is open, and over the whole chat. */
    state: shown,
    /** It takes room from the conversation. */
    beside,
    /** The chat is still arriving, so nothing slides yet. */
    still: !arrived,
    /** The diffs are being looked at: of the repository chosen, if one was. */
    viewing: state !== "closed" && tab?.tool === "changes",
    repository,
    /** The button over the chat that shows and hides it. */
    toggle: {
      open: beside,
      ref: button,
      state: available["side-chat"] ? side.leadState(tabIds) : undefined,
      onToggle: () => {
        if (settings) setup.show(!beside);
        else setState(() => (beside ? "closed" : "open"));
      },
    },
    /** What the conversation opens in it. */
    links: {
      onRequest: provider ? openRequest : undefined,
      onSideChat: available["side-chat"] ? openSideChat : undefined,
      onAgents: hasAgents ? openAgents : undefined,
      onDocument: documents.length ? openDocument : undefined,
      plans: chatPlans,
      onSkill: available.skill ? openSkill : undefined,
      onSource: openSource,
    },
    /** Shows the latest plan. */
    openPlan: () => openPlan(),
    /** The plan that waits for a decision. */
    waitingPlan: plans.find((plan) => plan.seq === waiting),
    /** Shows the changes of a repository, from one of its files on. */
    openChanges: (repository?: ChatRepository, path?: string) => {
      if (repository) setRepository(repository);
      setTarget(path ? { path } : undefined);
      open("changes");
    },
    /** A project's settings, from the button over the chat box. */
    setup: {
      save: setup.panel.save,
      open: settings && beside,
      toggle: () => {
        const next = !(settings && beside);
        if (next) {
          setSource(undefined);
          reveal();
        }
        setup.show(next);
      },
    },
    /** What `ChatPanel` draws. */
    view: {
      id,
      task,
      isSetup,
      settings: setup.panel,
      full: state === "full",
      setFull: (full: boolean) => setState(() => (full ? "full" : "open")),
      close,
      tabs,
      tab,
      tools,
      newTabState: side.leadState(tabIds, true),
      side,
      source,
      hideSource: () => setSource(undefined),
      closeSource: () => {
        // A source opened on its own leaves no tab behind. It stays on screen while the panel
        // slides away, so the panel never empties as it closes.
        if (tabs.tabs.some((t) => t.tool)) return setSource(undefined);
        close();
        sourceLeaving.current = setTimeout(() => setSource(undefined), SLIDE_MS);
      },
      provider,
      request,
      setRequest,
      documents,
      versions,
      showVersion,
      plan: {
        shown: plans.find((plan) => plan.seq === earlierPlan) ?? plans.at(-1),
        latest: plans.at(-1)?.seq,
        waiting,
        showLatest: () => setEarlierPlan(undefined),
      },
      agents: { agents, news, selected: agentShown, onSelect: nameAgent },
      target,
      chooseRepository: (repository: ChatRepository) => {
        setTarget(undefined);
        setRepository(repository);
      },
    },
  };
}

type PanelProps = {
  panel: ChatPanelState;
  work: ChatChanges;
  /** The main chat cannot take a message now. */
  busy: boolean;
};

/** The panel itself. Until the chat is there, it stands empty where it will be. */
export function ChatPanel({ panel, work, busy }: PanelProps) {
  const { task, isSetup, tabs, tools, side, source, hideSource, documents, ...view } = panel.view;
  const described = ({ id, tool }: PanelTab): SidePanelTab => {
    if (tool === null) return { id, label: "New tab", icon: NEW_TAB_ICON };
    if (tool === "skill") return { id, label: skillOfTab(id), icon: ScrollTextIcon };
    if (tool === "document") {
      const { name, title } = documents.find((document) => document.id === id)!;
      return { id, label: title, icon: documentIcon(name) };
    }
    const { label, icon } = tools.find((t) => t.id === tool)!;
    if (tool !== "side-chat") return { id, label, icon };
    return { id, label: side.title(id) ?? "New side chat", icon, state: side.state(id) };
  };
  const listed: SidePanelTab[] = isSetup
    ? [{ id: "project", label: "Project", icon: FolderIcon }]
    : // A source opened on its own is the only tab.
      tabs.tabs.filter((t) => !(source && t.id === "new")).map(described);
  if (source) listed.push({ id: "source", label: source.label, icon: FileTextIcon });
  return (
    <SidePanel
      tabs={listed}
      active={source ? "source" : isSetup ? "project" : tabs.active.id}
      onSelect={(tabId) => {
        if (tabId === "source") return;
        hideSource();
        if (!isSetup) tabs.select(tabId);
      }}
      onCloseTab={(tabId) => {
        if (tabId === "source") return view.closeSource();
        if (tabId === "requests") view.setRequest(undefined);
        if (tabId === "project" || !tabs.close(tabId)) view.close();
      }}
      newTabState={view.newTabState}
      onNewTab={
        isSetup
          ? undefined
          : () => {
              hideSource();
              tabs.add();
            }
      }
      full={view.full}
      onFull={view.setFull}
      onClose={view.close}
    >
      {task && <OpenTab panel={panel} task={task} work={work} busy={busy} />}
    </SidePanel>
  );
}

/** What the open tab shows. */
function OpenTab({ panel, task, work, busy }: PanelProps & { task: TaskDetailDto }) {
  const { client } = useSession();
  const { id, isSetup, source, settings, tabs, tab, tools, side, documents, provider, ...view } =
    panel.view;
  const preview = source && (
    <SourcePreview key={source.seq + "-" + source.index} id={id} source={source} client={client} />
  );
  const behind = isSetup ? undefined : tabs.active;
  const document =
    behind?.tool === "document" && documents.find((document) => document.id === behind.id);
  if (document)
    return (
      <>
        {preview}
        {/* It stays as it was left while a source, often one of its own, is read over it. */}
        <div hidden={!!source} className="h-full">
          <OpenSource value={panel.links.onSource}>
            <DocumentPanel
              key={document.id}
              taskId={id}
              document={document}
              version={view.versions[document.id]}
              live={isActive(task)}
              onVersion={(version) => view.showVersion(document.id, version)}
            />
          </OpenSource>
        </div>
      </>
    );
  if (preview) return preview;
  if (task.setupEnvironment) return <ProjectSetupPanel task={task} {...settings} />;
  const { id: tabId, tool } = tab!;
  switch (tool) {
    case null:
      return (
        <NewTab
          tools={tools}
          chats={
            panel.links.onSideChat && side.chats.map((c) => ({ ...c, state: side.state(c.id) }))
          }
          documents={documents}
          onDocument={(documentId) => tabs.pick(tabId, "document", documentId)}
          onTool={(tool) => tabs.pick(tabId, tool)}
          onChat={(chatId) => tabs.pick(tabId, "side-chat", chatId)}
        />
      );
    case "requests":
      return view.request ? (
        <RequestDetail
          key={view.request.number}
          taskId={id}
          provider={provider!}
          summary={view.request}
          onBack={() => view.setRequest(undefined)}
        />
      ) : (
        <RequestsPanel taskId={id} provider={provider!} />
      );
    case "plan": {
      const { shown, latest, waiting, showLatest } = view.plan;
      return (
        <PlanPanel
          plan={shown!}
          latest={shown!.seq === latest}
          waiting={shown!.seq === waiting}
          onLatest={showLatest}
        />
      );
    }
    case "document":
      return null;
    case "skill":
      return (
        <SkillPanel
          key={tabId}
          name={skillOfTab(tabId)}
          onRenamed={(name) => tabs.pick(tabId, "skill", skillTab(name))}
        />
      );
    case "sub-agents":
      return <AgentsPanel chatId={id} {...view.agents} />;
    case "side-chat":
      return (
        <SideChat
          key={tabId}
          chat={side}
          historyOnly={task.historyOnly}
          blocked={busy ? "Wait for the main chat to be ready." : undefined}
        />
      );
    case "changes":
      return (
        <ChangesPanel
          {...work.shown}
          onRepository={view.chooseRepository}
          busy={isActive(task) || work.locked}
          target={view.target}
        />
      );
  }
}
