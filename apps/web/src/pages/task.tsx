import {
  implementationPlanSchema,
  mentionsJira,
  promptSuggestionSchema,
  proposalOfferSchema,
  publicationOfferSchema,
  readyProposalSchema,
  type ChatRepository,
  type DocumentRef,
  type Draft,
  type MessageTurn,
  type QueuedMessageAction,
} from "@af/core/api-contract";
import { ApiError } from "@af/client/browser";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  ArchiveIcon,
  ArrowLeftIcon,
  BotIcon,
  FolderIcon,
  FileDiffIcon,
  GitPullRequestIcon,
  FileTextIcon,
  LinkIcon,
  MessageCircleIcon,
  ScrollTextIcon,
  SquareIcon,
  UploadIcon,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  Link,
  Navigate,
  NavigationType,
  useLocation,
  useNavigate,
  useNavigationType,
  useParams,
  useSearchParams,
} from "react-router";
import { toast } from "sonner";
import { ChatLink } from "@/components/agents";
import { AgentsPanel } from "@/components/agents-panel";
import { ChatRepositoryAction, useAttachRepository } from "@/components/chat-repository-action";
import {
  ChangesPanel,
  LineCounts,
  sameRepository,
  type ChangesTarget,
} from "@/components/changes-panel";
import { ChangesRow } from "@/components/changes-row";
import { ChangesRequests, isOf, withPublished } from "@/components/changes-requests";
import { DocumentPanel, documentIcon } from "@/components/documents";
import { ProposalSuggestion } from "@/components/next-step";
import { PublishSuggestion, currentOffer, publishing } from "@/components/publication";
import { EditedFiles } from "@/components/edited-files";
import { Page } from "@/components/layout/page";
import { Markdown } from "@/components/markdown";
import { PendingInput, QuestionForm } from "@/components/pending-input";
import { RequestDetail } from "@/components/request-detail";
import type { RequestLink } from "@/components/publication-step";
import { REQUEST_WORDS, RequestsPanel } from "@/components/requests-panel";
import { SideChat, useSideChat } from "@/components/side-chat";
import {
  NEW_TAB_ICON,
  NewTab,
  PANEL_TOOLS,
  SidePanel,
  type SidePanelTab,
} from "@/components/side-panel";
import { SkillPanel } from "@/components/skill-panel";
import { TaskContainers } from "@/components/task-containers";
import { SourcePreview, type Source } from "@/components/source-preview";
import {
  ProjectSetupPanel,
  ProjectSetupActions,
  useSaveSetup,
  type SetupEdits,
} from "@/components/project-setup";
import { ThreadSwitcher } from "@/components/thread-switcher";
import { useArchive } from "@/hooks/use-archive";
import { useSideBySide } from "@/hooks/use-changes";
import { SLIDE_MS, TaskSplit } from "@/components/task-split";
import { ShareChat } from "@/components/share-chat";
import { copyChatLink } from "@/components/task-summary";
import { TaskLoading, TaskView, useFollowLatest } from "@/components/task-view";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { MessageQueue, QueueEditor, type QueueEntry } from "@/components/message-queue";
import { ModelChange } from "@/components/model-change";
import { ModelPicker, useModelCommand } from "@/components/model-picker";
import { ServiceCommandWarning } from "@/components/chat-composer";
import { ChatPlace, useProjectEditor } from "@/components/chat-place";
import { Composer, useComposerDocked } from "@/components/composer-dock";
import {
  skillOfTab,
  skillTab,
  useChangesPanel,
  useOtherChanges,
  usePanelTabs,
  useTaskChanges,
} from "@/hooks/use-changes";
import { useDraft } from "@/hooks/use-draft";
import { useChatRequests } from "@/hooks/use-chat-requests";
import { useChatFiles } from "@/hooks/use-chat-files";
import { useNow } from "@/hooks/use-now";
import { useTaskStep } from "@/hooks/use-runners";
import { useWorkspaceExtension } from "@/hooks/use-workspace-extension";
import { useTaskEvents } from "@/hooks/use-task-events";
import { isActive, useListedTask, useTask } from "@/hooks/use-tasks";
import { countChanges } from "@/lib/changes";
import { navigationCommands, type SlashCommand } from "@/lib/commands";
import { buildTimeline, messageFiles, type WrittenDocument } from "@/lib/activity";
import { AGENT_PARAM, agentNews, knownAgents } from "@/lib/agents";
import { knownDocuments } from "@/lib/documents";
import { errorMessage, taskTarget } from "@/lib/format";
import { chatChoice } from "@/lib/models";
import { markSeenInFront } from "@/lib/seen-results";
import { useSession } from "@/lib/session";
import { applyTaskChange } from "@/lib/task-updates";

const NO_DOCUMENTS: WrittenDocument[] = [];
const documentTab = ({ id, name, title }: DocumentRef): SidePanelTab => ({
  id,
  label: title,
  icon: documentIcon(name),
});

export function TaskPage() {
  const { id = "" } = useParams();
  return <TaskDetail key={id} id={id} />;
}

function TaskDetail({ id }: { id: string }) {
  const { client, user, reviewsAvailable } = useSession();
  const navigate = useNavigate();
  const location = useLocation();
  const navigation = useNavigationType();
  const queryClient = useQueryClient();
  const now = useNow();
  const task = useTask(id);
  const attach = useAttachRepository(id);
  const feed = useTaskEvents(id);
  const conversation = task.data?.workflow === "conversation";
  // The detail stream can outrun the shared list snapshot, particularly after
  // reconnecting. Reconcile transitions without fetching on output chunks.
  const transition = conversation
    ? feed.events.findLast(
        (e) =>
          ["task.completed", "task.failed", "task.cancelled", "task.status"].includes(e.type) ||
          // The agent can attach the working repository partway through a turn.
          (e.type === "repo.resolved" && !task.data?.repo) ||
          (e.type === "publication" && !e.payload.progress) ||
          (e.type === "execution" && ["queued", "provisioning"].includes(String(e.payload.phase))),
      )
    : undefined;
  useEffect(() => {
    if (!transition) return;
    const expected =
      transition.type === "task.status"
        ? transition.payload.status
        : transition.type === "execution"
          ? transition.payload.phase === "queued"
            ? "queued"
            : "running"
          : transition.type === "publication" || transition.type === "repo.resolved"
            ? undefined
            : transition.type.slice(5);
    const cached = queryClient.getQueryData<{ status: string }>(["tasks", "detail", id]);
    if (expected && cached?.status === expected) return;
    const controller = new AbortController();
    void client
      .getTask(id)
      .then((task) => {
        if (!controller.signal.aborted) applyTaskChange(queryClient, { kind: "upsert", task });
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [id, transition, queryClient, client]);
  const [sharing, setSharing] = useState(false);
  const retry = useRef<{ key: string; requestId: string } | null>(null);
  const step = useTaskStep(task.data, feed.activity.step);
  const pendingInput = task.data?.pendingInput;
  const waiting = task.data?.status === "awaiting_input";
  const unanswered = task.data?.unansweredQuestions;
  const recovered =
    unanswered && task.data?.mine && task.data.clarificationQuestions?.length
      ? task.data.clarificationQuestions
      : undefined;
  const items = useMemo(() => {
    const history = buildTimeline(feed.events);
    // The pending question already has its own reply controls at the end of the thread.
    if (pendingInput && history.at(-1)?.kind === "question") history.pop();
    const last = history.at(-1);
    if (unanswered && last?.kind === "outcome" && last.outcome === "completed") {
      history[history.length - 1] = {
        kind: "message",
        seq: last.seq,
        at: last.at,
        role: "author",
        text: last.text ?? "",
        ...(!recovered && { unanswered }),
      };
    }
    return history;
  }, [feed.events, pendingInput, unanswered, recovered]);
  const draft = useDraft(id);
  const [dismissedOffer, dismissOffer] = useState<number>();
  const [dismissedProposal, dismissProposal] = useState<number>();
  const [dismissedSuggestion, dismissSuggestion] = useState<number>();
  const picker = useModelCommand();
  const { text: message, setText: setMessage, clear: clearMessage } = draft;
  const docked = useComposerDocked();
  const listed = useListedTask(id);
  const projectEditor = useProjectEditor(task.data ?? listed);
  const chat = task.data?.chat;
  const live = task.data ? isActive(task.data) : false;
  const selection =
    chat?.models && task.data
      ? chatChoice(chat.models, task.data, feed.activity.queuedMessages, draft)
      : undefined;
  const attachments = useChatFiles(
    selection?.changes?.model
      ? !!chat?.imageModels?.includes(selection.changes.model)
      : !!chat?.images,
    live ? "Wait for the current reply to finish before sending files." : undefined,
  );

  useWorkspaceExtension(task.data?.historyOnly ? undefined : task.data);
  const cancel = useMutation({
    mutationFn: () => client.cancel(id),
    onSuccess: (task) => applyTaskChange(queryClient, { kind: "upsert", task }),
    onError: (error) => toast.error(errorMessage(error)),
  });
  const archive = useArchive(id);
  const [editing, setEditing] = useState<QueueEntry>();
  const queuedAction = useMutation({
    mutationFn: (input: QueuedMessageAction) => client.actOnQueuedMessage(id, input),
    onError: (error) => toast.error(errorMessage(error)),
    onSuccess: (_, input) => {
      if (input.action === "steer") jumpToLatest();
      if (input.action === "edit") setEditing(undefined);
    },
  });
  const currentIntent = live
    ? chat?.intent
    : chat &&
      // The others may be writable where the working repository is not.
      (chat.execute ||
      chat.edit ||
      (!task.data?.setupEnvironment && (chat.repositories?.length ?? 0) > 1)
        ? "edit"
        : "ask");
  /** Stop was pressed while a message was still on its way, and follows once it is there. */
  const [stopAsked, setStopAsked] = useState(false);
  const send = useMutation({
    gcTime: 0,
    mutationFn: async (
      input:
        | string
        | {
            text: string;
            turn?: MessageTurn;
            queue?: boolean;
            /** A button said it. What is being typed is something else, and stays. */
            suggested?: true;
          },
    ) => {
      const text = typeof input === "string" ? input : input.text;
      const queue = typeof input !== "string" && input.queue;
      if (!conversation && !queue) return client.sendMessage(id, { text });
      // Steering keeps the active turn's permissions. The service checks the
      // request before any edits on an execution-enabled follow-up.
      const mode =
        (typeof input !== "string" ? input.turn : undefined) ??
        (currentIntent ? { intent: currentIntent } : undefined);
      if (selection?.changes && !mode)
        throw new Error("Wait for this reply to finish before sending with new settings.");
      const attachment =
        typeof input === "string" && !recovered && (await attachments.waitForUploads());
      const turn = mode && {
        ...mode,
        ...selection?.changes,
        ...(attachment && { attachment }),
        ...(typeof input === "string" &&
          !attachment &&
          task.data?.status === "completed" &&
          !task.data.repo &&
          !isSetup &&
          chat?.autoSelectAvailable &&
          chat.repositories?.length === 0 &&
          mode.intent === "ask" &&
          !feed.activity.queuedMessages.length && { autoSelect: true as const }),
      };
      const scopeVersion = chat?.scopeVersion;
      const key = JSON.stringify([text, turn, scopeVersion, queue]);
      if (retry.current?.key !== key) retry.current = { key, requestId: crypto.randomUUID() };
      return client.sendMessage(id, {
        text,
        ...(queue && { queue: true }),
        ...(turn && { turn }),
        ...(scopeVersion && { scopeVersion }),
        requestId: retry.current.requestId,
      });
    },
    onMutate: () => task.data?.status,
    onError: async (error) => {
      if (
        error instanceof ApiError &&
        (error.status === 409 || (selection?.changes && error.status === 400))
      )
        await task.refetch();
    },
    onSuccess: (task, input) => {
      retry.current = null;
      attach.reset();
      if (typeof input === "string" && !recovered) attachments.clear();
      if (typeof input === "string" || !input.suggested) clearMessage();
      if (typeof input === "string" || !input.queue) jumpToLatest();
      applyTaskChange(queryClient, { kind: "upsert", task });
    },
    onSettled: (sent) => {
      setStopAsked(false);
      if (stopAsked && (sent || live)) cancel.mutate();
    },
  });

  // Opening a finished task is looking at its result: it is no longer news on the list.
  const finishedAt = task.data?.mine && !live ? task.data.finishedAt : null;
  useEffect(() => {
    if (!finishedAt) return;
    return markSeenInFront(user.id, { id, finishedAt });
  }, [user.id, id, finishedAt]);
  const saved = feed.activity.changes;
  const [panel, setPanel] = useChangesPanel(id);
  const sideChatAvailable = !!(
    task.data?.mine &&
    task.data.sideChatAvailable &&
    !task.data.setupEnvironment &&
    // A sub-agent takes word only from the chat that started it.
    !task.data.agent
  );
  // The sub-agents this chat started that still have a chat to read, and what it heard of each.
  const startedAgents = task.data?.agents;
  const agents = useMemo(
    () => knownAgents(startedAgents, items).filter((agent) => !agent.archived),
    [startedAgents, items],
  );
  const news = useMemo(() => agentNews(items), [items]);
  const agentsAvailable = !!task.data?.mine && agents.length > 0;
  // What this chat's agent wrote, each opened in a tab of its own. One shows its latest
  // version, also as it changes, until another is chosen.
  const written = useMemo(() => knownDocuments(items), [items]);
  const documents = task.data?.mine ? written : NO_DOCUMENTS;
  const [versions, setVersions] = useState<Readonly<Record<string, number | undefined>>>({});
  // The address names the sub-agent shown beside the chat, so a link can lead to one.
  const [search, setSearch] = useSearchParams();
  const agentShown = search.get(AGENT_PARAM) ?? undefined;
  const showAgent = useCallback(
    (agentId?: string) =>
      setSearch(
        (current) => {
          const next = new URLSearchParams(current);
          if (agentId) next.set(AGENT_PARAM, agentId);
          else next.delete(AGENT_PARAM);
          return next;
        },
        { replace: true },
      ),
    [setSearch],
  );
  const requestsProvider = task.data?.mine ? task.data.requestsProvider : undefined;
  // Where a message can start with a skill, one that did opens it.
  const skillsAvailable = !!task.data?.mine && conversation && !task.data.setupEnvironment;
  const panelTabs = usePanelTabs(
    id,
    (t) =>
      (t.tool !== "side-chat" || sideChatAvailable) &&
      (t.tool !== "requests" || !!requestsProvider) &&
      (t.tool !== "document" || documents.some(({ id }) => id === t.id)) &&
      (t.tool !== "skill" || skillsAvailable) &&
      (t.tool !== "sub-agents" || agentsAvailable),
    panel !== "closed",
  );
  // The repository's tab is named the way its host names them.
  const panelTools = PANEL_TOOLS.filter(
    (t) =>
      (t.id !== "side-chat" || sideChatAvailable) &&
      (t.id !== "requests" || requestsProvider) &&
      (t.id !== "sub-agents" || agentsAvailable),
  ).map((t) =>
    t.id === "requests" && requestsProvider
      ? {
          ...t,
          label: REQUEST_WORDS[requestsProvider].many,
          hint: `Browse the repository's ${REQUEST_WORDS[requestsProvider].some}`,
        }
      : t,
  );
  const [source, setSource] = useState<Source>();
  const sourceLeaving = useRef<ReturnType<typeof setTimeout>>(undefined);
  const tab = source ? undefined : panelTabs.active;
  const viewing = panel !== "closed" && tab?.tool === "changes";
  /** The repository chosen in the panel. Without one, it follows the chat's work. */
  const [shownRepository, setShownRepository] = useState<ChatRepository>();
  const openChanges = (repository?: ChatRepository) => {
    if (repository) setShownRepository(repository);
    setSource(undefined);
    panelTabs.open("changes");
    setPanel(panel === "full" ? "full" : "open");
  };
  // Every save says what it holds. Tasks from before that are asked once.
  const unknown = !feed.loading && saved === undefined;
  // Once it stops, the conversation ends with the files it changed.
  const ended = !feed.loading && task.data !== undefined && !live;
  const draftEvent = conversation
    ? feed.events.findLast(
        (e) =>
          (e.type === "publication" && !e.payload.progress) ||
          (e.type === "draft" &&
            [
              "checkpoint",
              "saved",
              "partial",
              "restored",
              "discarded",
              "conflict",
              "failed",
            ].includes(String(e.payload.phase))),
      )
    : undefined;
  const changes = useTaskChanges(
    id,
    conversation
      ? { full: viewing, summary: Boolean(draftEvent) || viewing }
      : { full: viewing || (!!task.data && unknown) || ended, summary: false },
    saved,
    conversation
      ? ended
        ? Math.max(transition?.seq ?? 0, draftEvent?.seq ?? 0)
        : draftEvent?.seq
      : undefined,
    task.data && [task.data.tla, task.data.repo].join("/"),
  );
  const others = useOtherChanges(
    id,
    conversation && !changes.error ? changes.latest : undefined,
    viewing,
  );
  // It opens in one go: with the files it changed, not before them.
  const [opened, setOpened] = useState(false);
  const loading = !opened && (feed.loading || changes.opening || others.some((o) => o.opening));
  if (!opened && !loading && task.data) setOpened(true);
  const changedRepositories = changes.latest?.repositories?.filter((r) => r.working || r.files > 0);
  const working = changedRepositories?.find((r) => r.working);
  // A chat that moved on without an edit still shows what it changed elsewhere.
  const other = others.find(({ repository }) =>
    shownRepository ? sameRepository(repository, shownRepository) : !!working && !working.files,
  );
  const publication = changes.latest?.draft?.publication;
  const publishingNow = publishing(publication);
  const locked =
    publishingNow || publication?.phase === "uncertain" || publication?.phase === "missing";
  const counts = changes.latest?.draft?.allChanges
    ? countChanges(changes.latest.draft.allChanges)
    : (saved ?? (changes.latest && countChanges(changes.latest.files)));
  const changed =
    !!changes.latest?.draft?.published?.link ||
    Boolean(draftEvent) ||
    (counts !== undefined && counts.files > 0);
  const chatRequests = useChatRequests(task.data ? [task.data] : []).get(id);
  const setupSave = useSaveSetup();
  const [setupEdits, setSetupEdits] = useState<SetupEdits>({});
  const [setupOpen, showSetup] = useState<boolean>();
  const wideSetup = useSideBySide();
  const isSetup = task.data?.setupEnvironment;
  const summary = isSetup
    ? feed.events.findLast((e) => e.type === "task.completed")?.payload.summary
    : undefined;
  // The settings open by themselves only once the agent has suggested them.
  const shown =
    isSetup && !source
      ? (setupOpen ?? (wideSetup && summary !== undefined))
        ? panel === "full"
          ? "full"
          : "open"
        : "closed"
      : panel;
  const editSetup = () => {
    setSource(undefined);
    setPanel("open");
    showSetup(true);
  };
  const beside = shown !== "closed";
  const { history, showLatest, jumpToLatest, followIfPinned } = useFollowLatest(
    loading ? 0 : feed.events.length + 1,
    // The receipt and check results may arrive after the last streamed event.
    live || publishingNow || (transition?.type === "publication" && !publication),
    waiting,
    user.id + ":" + id,
  );

  const side = useSideChat(
    id,
    task.data,
    beside && tab?.tool === "side-chat" ? tab.id : undefined,
    beside && sideChatAvailable && !isSetup,
    async (sideChatId, requestId, text) => {
      // A handoff must never consume the unsent main draft or its model overrides.
      const updated = await client.sendMessage(id, {
        text,
        requestId,
        sideChatId,
        ...(currentIntent && { turn: { intent: currentIntent } }),
        ...(chat?.scopeVersion && { scopeVersion: chat.scopeVersion }),
      });
      applyTaskChange(queryClient, { kind: "upsert", task: updated });
      jumpToLatest();
    },
  );
  const openTab = panelTabs.open;
  const [request, setRequest] = useState<RequestLink>();
  const openRequest = useCallback(
    (link: RequestLink) => {
      setSource(undefined);
      setRequest(link);
      openTab("requests");
      setPanel("open");
    },
    [openTab, setPanel],
  );
  const openSideChat = useCallback(
    (chatId: string) => {
      setSource(undefined);
      openTab("side-chat", chatId);
      setPanel("open");
    },
    [setPanel, openTab],
  );
  const openAgents = useCallback(
    (agentId?: string) => {
      setSource(undefined);
      if (agentId !== agentShown) showAgent(agentId);
      openTab("sub-agents");
      setPanel(panel === "full" ? "full" : "open");
    },
    [openTab, setPanel, panel, showAgent, agentShown],
  );
  const openSkill = useCallback(
    (name: string) => {
      setSource(undefined);
      openTab("skill", skillTab(name));
      setPanel(panel === "full" ? "full" : "open");
    },
    [openTab, setPanel, panel],
  );
  const openDocument = useCallback(
    (documentId: string, version?: number) => {
      setSource(undefined);
      setVersions((shown) => ({ ...shown, [documentId]: version }));
      openTab("document", documentId);
      setPanel(panel === "full" ? "full" : "open");
    },
    [openTab, setPanel, panel],
  );
  // A document opens by itself as it is written, where it leaves the chat in view. Not those
  // the chat already had, and never over something being typed in the panel.
  const seenDocuments = useRef<Set<string>>(undefined);
  const showWritten = useEffectEvent((documentId: string) => {
    const typing = document.activeElement?.matches(
      '[aria-label="Side panel"] :is(textarea, input, [role="textbox"])',
    );
    if (wideSetup && !isSetup && panel !== "full" && !typing) openDocument(documentId);
  });
  const settledFeed = !feed.loading && !!task.data;
  // What the chat arrives with, such as a sub-agent its address names, opens just after its
  // history is in. Only what opens or closes from then on slides.
  const [arrived, setArrived] = useState(false);
  useEffect(() => {
    if (!settledFeed) return;
    const timer = setTimeout(() => setArrived(true), 150);
    return () => clearTimeout(timer);
  }, [settledFeed]);
  useEffect(() => {
    if (!settledFeed) return;
    const seen = seenDocuments.current;
    seenDocuments.current = new Set(documents.map(({ id }) => id));
    const added = seen && documents.findLast(({ id }) => !seen.has(id));
    if (added) showWritten(added.id);
  }, [settledFeed, documents]);
  // Going to an address that names a sub-agent opens it beside the chat, each time: the
  // panel may have been closed since the last visit.
  const showNamedAgent = useEffectEvent(() => openAgents(agentShown));
  const visit = location.key;
  useEffect(() => {
    if (agentShown && agentsAvailable) showNamedAgent();
  }, [agentShown, agentsAvailable, visit]);
  // Once they are put away, the address names none of them.
  const agentsOpen = panel !== "closed" && panelTabs.tabs.some((t) => t.tool === "sub-agents");
  const agentsWereOpen = useRef(false);
  useEffect(() => {
    if (agentsWereOpen.current && !agentsOpen && agentShown) showAgent(undefined);
    agentsWereOpen.current = agentsOpen;
  }, [agentsOpen, agentShown, showAgent]);
  const tabIds = panelTabs.tabs.map((t) => t.id);
  const chatTitle = (chatId: string) => side.title(chatId) ?? "New side chat";
  const tabs: SidePanelTab[] = isSetup
    ? [{ id: "project", label: "Project", icon: FolderIcon }]
    : // A source opened on its own is the only tab.
      panelTabs.tabs
        .filter((t) => !(source && t.id === "new"))
        .map((t) =>
          t.tool === "side-chat"
            ? {
                id: t.id,
                label: chatTitle(t.id),
                icon: MessageCircleIcon,
                state: side.state(t.id),
              }
            : t.tool === "changes"
              ? { id: t.id, label: "Changes", icon: FileDiffIcon }
              : t.tool === "requests" && requestsProvider
                ? {
                    id: t.id,
                    label: REQUEST_WORDS[requestsProvider].many,
                    icon: GitPullRequestIcon,
                  }
                : t.tool === "sub-agents"
                  ? { id: t.id, label: "Sub-agents", icon: BotIcon }
                  : t.tool === "document"
                    ? documentTab(documents.find(({ id }) => id === t.id)!)
                    : t.tool === "skill"
                      ? { id: t.id, label: skillOfTab(t.id), icon: ScrollTextIcon }
                      : { id: t.id, label: "New tab", icon: NEW_TAB_ICON },
        );
  if (source) tabs.push({ id: "source", label: source.label, icon: FileTextIcon });

  const panelButton = useRef<HTMLButtonElement>(null);
  const closePanel = () => {
    setPanel("closed");
    if (isSetup) {
      setSource(undefined);
      showSetup(false);
    }
    // Once the conversation can take the focus again.
    requestAnimationFrame(() => panelButton.current?.focus({ preventScroll: true }));
  };
  const sidePanel = (content: ReactNode) => (
    <SidePanel
      tabs={tabs}
      active={source ? "source" : isSetup ? "project" : panelTabs.active.id}
      onSelect={(tabId) => {
        if (tabId === "source") return;
        setSource(undefined);
        if (!isSetup) panelTabs.select(tabId);
      }}
      onCloseTab={(tabId) => {
        if (tabId === "requests") setRequest(undefined);
        if (tabId === "source") {
          // A source opened on its own leaves no tab behind. It stays on screen while the
          // panel slides away, so the panel never empties as it closes.
          if (panelTabs.tabs.some((t) => t.tool)) setSource(undefined);
          else {
            closePanel();
            sourceLeaving.current = setTimeout(() => setSource(undefined), SLIDE_MS);
          }
        } else if (tabId === "project" || !panelTabs.close(tabId)) closePanel();
      }}
      newTabState={side.leadState(tabIds, true)}
      onNewTab={
        isSetup
          ? undefined
          : () => {
              setSource(undefined);
              panelTabs.add();
            }
      }
      full={panel === "full"}
      onFull={(full) => setPanel(full ? "full" : "open")}
      onClose={closePanel}
    >
      {content}
    </SidePanel>
  );
  // The conversation gets narrower and so longer. Keep its end in view if it was.
  const atLatest = useRef(true);
  useEffect(() => {
    atLatest.current = !showLatest;
  });
  const edited =
    ended && changed && !(conversation && changes.error) ? changes.latest?.files : undefined;
  const listsFiles = edited !== undefined && edited.length > 0;
  const wasLive = useRef(false);
  useLayoutEffect(() => {
    if (live) wasLive.current = true;
    else if (listsFiles && wasLive.current) {
      wasLive.current = false;
      if (atLatest.current) jumpToLatest();
    }
  }, [live, listsFiles, jumpToLatest]);
  const [target, setTarget] = useState<ChangesTarget>();
  const wasBeside = useRef(beside);
  useEffect(() => {
    if (wasBeside.current === beside) return;
    wasBeside.current = beside;
    if (!atLatest.current) return;
    const until = performance.now() + 300;
    let frame = requestAnimationFrame(function follow() {
      jumpToLatest();
      if (performance.now() < until) frame = requestAnimationFrame(follow);
    });
    return () => cancelAnimationFrame(frame);
  }, [beside, jumpToLatest]);

  if (task.error || task.data?.mine === false) {
    const missing =
      task.data?.mine === false || (task.error instanceof ApiError && task.error.status === 404);
    return (
      <Page className="justify-items-start">
        <Alert variant="destructive">
          <AlertDescription>
            {missing ? "This task doesn't exist." : errorMessage(task.error)}
          </AlertDescription>
        </Alert>
        <Button asChild variant="outline" size="sm">
          <Link to="/">
            <ArrowLeftIcon data-icon="inline-start" /> Tasks
          </Link>
        </Button>
      </Page>
    );
  }
  // While the chat arrives, its panel and the shared box already stand where they will be.
  if (!task.data)
    return (
      <TaskSplit still state={panel} panel={sidePanel(null)}>
        <TaskLoading id={id} panelOpen={panel !== "closed"}>
          {/* The shared box stays on screen while the chat arrives. */}
          {docked && (
            <Composer
              slim
              name="Send a message"
              label="Message the agents"
              placeholder="Send a message…"
              value={message}
              onChange={setMessage}
              // Read-only, not disabled: it would dim for the moment the chat takes to arrive.
              readOnly
              held
              place={listed && <ChatPlace task={listed} project={projectEditor.name} />}
              onSend={() => undefined}
              // As it will rest once the chat is here. Held, it can't be pressed yet.
              action={{
                text: message.trim(),
                busy: false,
                disabled: false,
                resume: false,
                canSend: !!message.trim(),
                onStop: listed && isActive(listed) ? () => undefined : undefined,
              }}
            />
          )}
        </TaskLoading>
      </TaskSplit>
    );

  const data = task.data;
  // An archived chat is out of the way: archiving it, here or anywhere else, leaves its page.
  if (data.archivedAt) return <Navigate replace to="/" />;
  if (data.reviewOnly)
    return <Navigate replace to={`/reviews/${data.reviewOnly.project}/${data.reviewOnly.iid}`} />;
  const published = changes.latest?.draft?.published;
  const reviewUrl =
    reviewsAvailable && published?.base.provider === "gitlab" && published.link?.url;
  const { mine } = data;
  // A sub-agent's chat is read, not written in: it takes word only from the chat that started it.
  // A question it is held up on can still be answered there.
  const canAnswer = mine && !data.historyOnly;
  const canReply = canAnswer && !data.agent;
  const files = {
    repositories:
      chat?.repositories ?? (data.tla && data.repo ? [{ tla: data.tla, repo: data.repo }] : []),
    task: { taskId: id, version: chat?.scopeVersion ?? 0, revision: draftEvent?.seq ?? data.turns },
  };
  const requester = data.requester?.displayName ?? "someone else";

  const cancelling = cancel.isPending || (live && data.cancelling === true);
  const cancelled = data.status === "cancelled";
  const text = message.trim();
  const canSend =
    !attach.isPending &&
    !cancelling &&
    !waiting &&
    !send.isPending &&
    !attachments.blocked &&
    !selection?.unavailable &&
    (!!text || cancelled);
  const queue =
    live && !waiting && !cancelling && !locked && !attachments.entries.length
      ? () => {
          if (canSend && text) send.mutate({ text, queue: true });
        }
      : undefined;
  const queueNext =
    queue && (!!selection?.changes || (conversation && !isSetup && mentionsJira(text)));
  const proposal =
    chat && data.status === "completed" && mine
      ? implementationPlanSchema.safeParse(
          feed.events.findLast((e) => e.type === "task.completed")?.payload.implementationPlan,
        ).data
      : undefined;
  const plan = chat?.repositories && chat.planId !== proposal?.id ? undefined : proposal;
  // The final event can arrive before the task snapshot. Match the turn so a
  // delayed snapshot or a queued follow-up cannot revive an older suggestion.
  const suggestion =
    transition?.type === "task.completed" &&
    transition.payload.turn === data.turns &&
    transition.seq !== dismissedSuggestion &&
    !isSetup &&
    !unanswered &&
    !cancelled &&
    data.status !== "failed" &&
    !queueNext &&
    !selection?.unavailable &&
    !feed.activity.queuedMessages.length
      ? promptSuggestionSchema.safeParse(transition.payload.promptSuggestion).data
      : undefined;
  // The agent offers to publish once it judges the work ready. The offer stands for the
  // saved draft it describes, under the latest answer, until publication starts or the draft changes.
  const publishDraft =
    mine && conversation && !data.agent && !changes.error ? changes.latest?.draft : undefined;
  const drafts = [
    { draft: publishDraft, repository: working },
    ...(publishDraft
      ? others.map(({ latest, repository }) => ({ draft: latest?.draft, repository }))
      : []),
  ];
  const requests = withPublished(
    mine && conversation && !data.agent ? (chatRequests ?? []) : [],
    drafts.map(({ draft }) => draft),
  );
  const completed = conversation
    ? feed.events.findLast((e) => e.type === "task.completed")
    : undefined;
  const offer =
    publishDraft &&
    publishDraft.publishable &&
    completed?.payload.turn === data.turns &&
    data.status === "completed" &&
    !isSetup &&
    !unanswered &&
    !feed.activity.queuedMessages.length
      ? currentOffer(
          publishDraft,
          publicationOfferSchema.safeParse(completed.payload.publicationOffer).data,
        )
      : undefined;
  // Both entry points use the same follow-up, including the model, scope and retry key.
  const requestPublication = (draft: Draft, text: string, publicationRevision: string) =>
    send.mutate({
      ...{ text, suggested: true },
      turn: {
        intent: "edit",
        publicationRevision,
        ...(!draft.published && draft.base.provider !== "git" && { createRequest: true as const }),
      },
    });
  const publishBusy = live || send.isPending || !!selection?.unavailable;
  const prepared =
    !!publication &&
    publication.revision === publishDraft?.current?.id &&
    !publishDraft.partial &&
    (publication.phase === "ready" || publication.phase === "blocked");
  const showPublication = locked || prepared;
  // Exact text prepared by hand is confirmed where it was written, in the details.
  const suggestsPublication = publishingNow
    ? false
    : locked ||
      ((prepared ? publication.phase === "blocked" : !!offer) && completed?.seq !== dismissedOffer);
  // What the latest answer proposed, or a push let through since. Like the offer to publish it
  // stands until the chat goes on.
  const proposed =
    mine &&
    !live &&
    !data.agent &&
    data.status === "completed" &&
    completed?.payload.turn === data.turns &&
    !unanswered &&
    !feed.activity.queuedMessages.length
      ? feed.events.findLast(
          (e) =>
            e === completed ||
            e.type === "user.message" ||
            (e.type === "publication" && !!e.payload.proposal),
        )
      : undefined;
  const proposalOffer =
    proposed && proposed.seq !== dismissedProposal
      ? proposalOfferSchema.safeParse(
          proposed === completed
            ? proposed.payload.proposalOffer
            : readyProposalSchema.safeParse(proposed.payload.proposal).data?.offer,
        ).data
      : undefined;
  let placeholder = conversation
    ? queue
      ? (/Mac|iPhone|iPad/.test(navigator.platform) ? "⌘↵" : "Ctrl ↵") + " to queue"
      : "Send a message…"
    : live
      ? "Steer the agents…"
      : "Ask for a follow-up…";
  if (cancelling) placeholder = "Cancelling task…";
  else if (cancelled) placeholder = "Add instructions before resuming (optional)";
  else if (unanswered) placeholder = "Answer to continue…";
  else if (waiting) placeholder = "Answer the question above first";

  // A send can race a cancellation in another tab. Keep the draft, but retire
  // the conflict once the task has moved on.
  const staleConflict =
    send.error instanceof ApiError && send.error.status === 409 && send.context !== data.status;

  // The service decides the same way.
  const canShare =
    mine && conversation && !data.agent && !data.reviewOnly && !data.setupEnvironment;
  const archiveAction = {
    name: "/archive" as const,
    label: "Archive",
    keywords: ["hide", "done"],
    icon: ArchiveIcon,
    disabled: live || archive.isPending,
    run: () => archive.mutate(id),
  };
  const sideChatAction = {
    name: "/side-chat" as const,
    label: "Start side chat",
    keywords: ["btw", "sidechat", "side chat", "aside", "by the way"],
    icon: MessageCircleIcon,
    run: () => openSideChat(crypto.randomUUID()),
  };
  const archiveHint = live ? "Archive it once it has stopped" : undefined;
  const commands: SlashCommand[] = [
    {
      name: "/changes",
      label: "View changes",
      keywords: ["diff", "files", "edits"],
      icon: FileDiffIcon,
      run: () => openChanges(),
    },
    { ...archiveAction, label: archiveHint ?? archiveAction.label + " this chat" },
    {
      name: "/copy-link",
      label: "Copy private link",
      keywords: ["link", "url"],
      icon: LinkIcon,
      run: copyChatLink,
    },
  ];
  if (sideChatAvailable) commands.push(sideChatAction);
  if (chat?.models && selection) commands.push(picker.command);
  if (live)
    commands.push({
      name: "/stop",
      label: "Stop task",
      keywords: ["cancel", "interrupt"],
      icon: SquareIcon,
      run: () => cancel.mutate(),
    });
  if (canShare)
    commands.push({
      name: "/share",
      label: "Share chat",
      keywords: ["link", "read-only", "colleague"],
      icon: UploadIcon,
      run: () => setSharing(true),
    });
  commands.push(...navigationCommands((to) => void navigate(to)));

  return (
    <TaskSplit
      still={!arrived}
      state={shown}
      panel={sidePanel(
        data.setupEnvironment && !source ? (
          <ProjectSetupPanel
            task={data}
            answer={typeof summary === "string" ? summary : ""}
            save={setupSave}
            edits={setupEdits}
            setEdits={setSetupEdits}
          />
        ) : source ? (
          <SourcePreview
            key={source.seq + "-" + source.index}
            id={id}
            source={source}
            client={client}
          />
        ) : tab?.tool === null ? (
          <NewTab
            tools={panelTools}
            chats={
              sideChatAvailable
                ? side.chats.map((c) => ({ ...c, state: side.state(c.id) }))
                : undefined
            }
            documents={documents}
            onDocument={(documentId) => panelTabs.pick(tab.id, "document", documentId)}
            onTool={(tool) => panelTabs.pick(tab.id, tool)}
            onChat={(chatId) => panelTabs.pick(tab.id, "side-chat", chatId)}
          />
        ) : tab?.tool === "requests" && requestsProvider ? (
          request ? (
            <RequestDetail
              key={request.number}
              taskId={id}
              provider={requestsProvider}
              summary={request}
              onBack={() => setRequest(undefined)}
            />
          ) : (
            <RequestsPanel taskId={id} provider={requestsProvider} />
          )
        ) : tab?.tool === "document" ? (
          <DocumentPanel
            key={tab.id}
            taskId={id}
            document={documents.find((document) => document.id === tab.id)!}
            version={versions[tab.id]}
            live={live}
            onVersion={(version) => setVersions((shown) => ({ ...shown, [tab.id]: version }))}
          />
        ) : tab?.tool === "skill" ? (
          <SkillPanel
            key={tab.id}
            name={skillOfTab(tab.id)}
            onRenamed={(name) => panelTabs.pick(tab.id, "skill", skillTab(name))}
          />
        ) : tab?.tool === "sub-agents" ? (
          <AgentsPanel
            chatId={id}
            agents={agents}
            news={news}
            selected={agentShown}
            onSelect={showAgent}
          />
        ) : tab?.tool === "side-chat" ? (
          <SideChat
            key={tab.id}
            chat={side}
            historyOnly={data.historyOnly}
            blocked={
              waiting
                ? "Answer the main chat’s question first."
                : cancelling || locked || send.isPending || attach.isPending
                  ? "Wait for the main chat to be ready."
                  : undefined
            }
          />
        ) : (
          <ChangesPanel
            changes={
              other
                ? other.full.data
                : changes.error && conversation
                  ? undefined
                  : changes.full.data
            }
            repositories={changes.error ? undefined : changedRepositories}
            repository={other?.repository}
            onRepository={(repository) => {
              setTarget(undefined);
              setShownRepository(repository);
            }}
            busy={live || locked}
            error={
              ((other ?? changes).full.error ?? changes.error)
                ? errorMessage((other ?? changes).full.error ?? changes.error)
                : undefined
            }
            target={target}
          />
        ),
      )}
    >
      <TaskView
        onRequest={requestsProvider ? openRequest : undefined}
        onSideChat={sideChatAvailable ? openSideChat : undefined}
        onAgents={agentsAvailable ? openAgents : undefined}
        onDocument={documents.length ? openDocument : undefined}
        onSkill={skillsAvailable ? openSkill : undefined}
        onSource={(file) => {
          // One opened while the last slides away stays.
          clearTimeout(sourceLeaving.current);
          setSource(file);
          setPanel("open");
        }}
        task={data}
        step={step}
        openingFiles={messageFiles(feed.events.find((event) => event.type === "task.created"))}
        context={feed.activity.context}
        items={items}
        loading={loading}
        error={feed.error}
        cancelling={cancelling}
        onCancel={send.isPending ? undefined : () => cancel.mutate()}
        onLatest={showLatest ? jumpToLatest : undefined}
        history={history}
        onPreviewReady={followIfPinned}
        panel={{
          open: beside,
          onToggle: () => {
            if (isSetup && !source) showSetup(!beside);
            else setPanel(beside ? "closed" : "open");
          },
          ref: panelButton,
          state: sideChatAvailable ? side.leadState(tabIds) : undefined,
        }}
        menu={
          mine && (
            <>
              {sideChatAvailable && (
                <DropdownMenuItem onSelect={sideChatAction.run}>
                  <sideChatAction.icon /> {sideChatAction.label}
                </DropdownMenuItem>
              )}
              <DropdownMenuItem
                disabled={archiveAction.disabled}
                title={archiveHint}
                onSelect={archiveAction.run}
              >
                <archiveAction.icon />
                {archiveAction.label}
              </DropdownMenuItem>
            </>
          )
        }
        actions={
          <>
            {data.environmentThreads && (
              <ThreadSwitcher threads={data.environmentThreads} id={data.id} />
            )}
            {canShare && (
              <Button
                variant="ghost"
                size="icon-sm"
                title="Share chat"
                aria-label="Share chat"
                className="shrink-0 text-muted-foreground"
                onClick={() => setSharing(true)}
              >
                <UploadIcon />
              </Button>
            )}
            {sharing && <ShareChat id={id} onClose={() => setSharing(false)} />}
          </>
        }
        details={
          (changed || !!requests.length || !conversation) && (
            <>
              {(changed && publishDraft) || requests.length ? (
                // Like the project above it: a heading, then the draft with what to do next.
                <section aria-label="Changes" className="w-full pt-1">
                  <h2 className="mb-1 font-medium text-foreground">Changes</h2>
                  {changed && publishDraft && (!others.length || !!counts?.files) && (
                    <ChangesRow
                      draft={publishDraft}
                      changes={changes.latest!}
                      counts={counts}
                      name={others.length ? data.repo?.split("/").at(-1) : undefined}
                      showPublication={showPublication}
                      busy={publishBusy}
                      onPrompt={(text, revision) =>
                        requestPublication(publishDraft, text, revision)
                      }
                      offer={offer}
                      onViewChanges={() => openChanges(working)}
                    />
                  )}
                  {others.map(
                    ({ repository, latest: changes }) =>
                      changes?.draft && (
                        <ChangesRow
                          key={repository.tla + "/" + repository.repo}
                          draft={changes.draft}
                          changes={changes}
                          counts={countChanges(changes.draft.allChanges ?? changes.files)}
                          name={repository.repo.split("/").at(-1)}
                          repository={repository}
                          // One publication at a time holds the whole chat.
                          busy={publishBusy || locked}
                          onPrompt={(text, revision) =>
                            requestPublication(changes.draft!, text, revision)
                          }
                          onViewChanges={() => openChanges(repository)}
                        />
                      ),
                  )}
                  <ChangesRequests
                    requests={requests}
                    // The panel reads the working repository's requests only.
                    onOpen={(request) =>
                      requestsProvider &&
                      data.repoUrl &&
                      request.url.startsWith(data.repoUrl.replace(/\/+$/, "") + "/")
                        ? () => openRequest({ number: request.number, url: request.url })
                        : undefined
                    }
                    onViewChanges={(request) => {
                      const from = drafts.find(({ draft }) => isOf(draft, request));
                      return from && (() => openChanges(from.repository));
                    }}
                  />
                </section>
              ) : (
                changed && (
                  <button
                    type="button"
                    onClick={() => openChanges()}
                    className="flex h-8 cursor-pointer items-center gap-2.5 outline-none hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring"
                  >
                    <FileDiffIcon aria-hidden="true" className="size-4 shrink-0" />
                    Changes
                    {counts && counts.files > 0 && <LineCounts {...counts} />}
                  </button>
                )
              )}
              {!conversation && (
                <TaskContainers
                  taskId={data.id}
                  now={now}
                  working={data.status === "queued" || data.status === "running"}
                />
              )}
            </>
          )
        }
        changes={
          <>
            {mine &&
              conversation &&
              ended &&
              !isSetup &&
              !data.agent &&
              !data.repo &&
              !unanswered &&
              chat?.repositories?.length === 0 &&
              chat.scopeVersion !== undefined &&
              !feed.activity.queuedMessages.length && (
                <ChatRepositoryAction
                  key={data.turns}
                  event={data.status === "completed" ? transition : undefined}
                  version={chat.scopeVersion}
                  turn={data.turns}
                  attach={attach}
                  disabled={send.isPending || locked || archive.isPending}
                />
              )}
            {mine &&
              conversation &&
              !data.environment &&
              data.repo &&
              !!chat?.scopeVersion &&
              ended &&
              !transition?.payload.revision && (
                <p role="status" className="text-xs text-muted-foreground wrap-anywhere">
                  Working in {taskTarget(data)}
                  {!chat.edit && " · Read-only"}
                </p>
              )}
            {plan &&
              plan.turn === data.turns &&
              chat?.edit &&
              !data.agent &&
              !changes.latest?.draft?.partial && (
                <div className="py-2">
                  <Button
                    type="button"
                    size="sm"
                    disabled={
                      !!text ||
                      !!attachments.entries.length ||
                      locked ||
                      send.isPending ||
                      selection?.unavailable
                    }
                    onClick={() =>
                      send.mutate({
                        text: "Implement plan " + plan.version + " in my draft.",
                        turn: { intent: "edit", approvedPlanId: plan.id },
                      })
                    }
                  >
                    Implement this plan
                  </Button>
                </div>
              )}
            {reviewUrl && (
              <Button
                variant="link"
                size="sm"
                onClick={() =>
                  void client
                    .openReview(reviewUrl)
                    .then(({ project, iid }) => navigate(`/reviews/${project}/${iid}`))
                    .catch((error) => toast.error(errorMessage(error)))
                }
              >
                Review published MR
              </Button>
            )}
            {listsFiles && (
              <EditedFiles
                files={edited}
                repository={others.length ? data.repo?.split("/").at(-1) : undefined}
                onOpen={(path) => {
                  setTarget(path ? { path } : undefined);
                  openChanges(working);
                }}
              />
            )}
            {ended &&
              others.map(
                ({ repository, latest: changes }) =>
                  !!changes?.files.length && (
                    <EditedFiles
                      key={repository.tla + "/" + repository.repo}
                      files={changes.files}
                      repository={repository.repo.split("/").at(-1)}
                      onOpen={(path) => {
                        setTarget(path ? { path } : undefined);
                        openChanges(repository);
                      }}
                    />
                  ),
              )}
            {proposalOffer && !publishingNow && (
              <ProposalSuggestion
                offer={proposalOffer}
                busy={publishBusy}
                sending={
                  send.isPending &&
                  typeof send.variables !== "string" &&
                  send.variables.text === proposalOffer.message
                }
                shortcut={!(publishDraft && suggestsPublication)}
                onSend={(text) => send.mutate({ text, suggested: true })}
                onDismiss={() => dismissProposal(proposed?.seq)}
              />
            )}
            {publishDraft && suggestsPublication && (
              <PublishSuggestion
                draft={publishDraft}
                busy={publishBusy}
                sending={
                  send.isPending &&
                  typeof send.variables !== "string" &&
                  !!send.variables.turn?.publicationRevision
                }
                onDismiss={() => dismissOffer(completed?.seq)}
                onPrompt={(text, revision) => requestPublication(publishDraft, text, revision)}
              />
            )}
          </>
        }
        question={
          pendingInput &&
          !canAnswer && (
            <Card>
              <CardHeader>
                <CardTitle>
                  {data.historyOnly ? (
                    "Unanswered question"
                  ) : (
                    <>Waiting for {requester}&apos;s answer</>
                  )}
                </CardTitle>
              </CardHeader>
              <CardContent>
                <Markdown text={pendingInput.question} />
              </CardContent>
            </Card>
          )
        }
      >
        {mine && data.agent && (
          <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
            <span>Sub-agents take messages only from the chat that started them.</span>
            <ChatLink
              id={data.agent.parentId}
              className="underline underline-offset-4 hover:text-foreground"
            >
              Open the main chat
            </ChatLink>
            {live && !waiting && (
              <Button
                className="ml-auto"
                size="sm"
                variant="outline"
                disabled={cancelling}
                onClick={() => cancel.mutate()}
              >
                <SquareIcon data-icon="inline-start" /> Stop sub-agent
              </Button>
            )}
          </div>
        )}
        {mine && data.historyOnly && (
          <>
            {feed.activity.queuedMessages.length > 0 && (
              <MessageQueue
                messages={feed.activity.queuedMessages}
                busy={queuedAction.isPending || cancelling}
                waiting
                onAction={queuedAction.mutate}
              />
            )}
            <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
              <span>This task is read-only.</span>
              <Link className="underline underline-offset-4 hover:text-foreground" to="/">
                Start a new chat
              </Link>
              {live && !waiting && (
                <Button
                  className="ml-auto"
                  size="sm"
                  variant="outline"
                  disabled={cancelling}
                  onClick={() => cancel.mutate()}
                >
                  <SquareIcon data-icon="inline-start" /> Stop task
                </Button>
              )}
            </div>
          </>
        )}
        {editing && canReply && (
          <QueueEditor
            message={editing}
            files={files}
            plugins={conversation && !isSetup}
            messages={feed.activity.queuedMessages}
            busy={queuedAction.isPending}
            onCancel={() => setEditing(undefined)}
            onAction={queuedAction.mutate}
          />
        )}
        {!editing && pendingInput && canAnswer && feed.activity.queuedMessages.length > 0 && (
          <div className="mx-3 border border-input text-xs">
            <MessageQueue
              messages={feed.activity.queuedMessages}
              onAction={queuedAction.mutate}
              onEdit={setEditing}
              busy={queuedAction.isPending || cancelling}
              waiting
            />
          </div>
        )}
        {!editing && pendingInput && canAnswer && (
          <PendingInput
            key={pendingInput.id}
            taskId={data.id}
            input={pendingInput}
            cancelling={cancelling}
            questions={data.clarificationQuestions}
          />
        )}
        {!editing && canReply && !pendingInput && (
          <>
            {selection?.unavailable ? (
              <p role="alert" className="mb-2 text-xs text-negative">
                This model is unavailable. Choose another model to continue.
              </p>
            ) : (
              selection &&
              data.model &&
              selection.choice.model !== data.model && (
                <div role="status">
                  <ModelChange from={data.model} to={selection.choice.model} pending />
                </div>
              )
            )}
            {chat?.unisolatedCommands && (
              <div className="mb-2">
                <ServiceCommandWarning />
              </div>
            )}
            {isSetup && (
              <ProjectSetupActions
                save={setupSave}
                open={beside && !source}
                onEdit={() => (beside && !source ? showSetup(false) : editSetup())}
              />
            )}
            {recovered ? (
              <QuestionForm
                questions={recovered}
                busy={send.isPending || cancelling}
                onSubmit={(answers) => {
                  send.mutate(
                    answers.map((a, i) => `${recovered[i]!.question}\n${a.text}`).join("\n\n"),
                  );
                }}
              />
            ) : (
              <Composer
                slim
                name="Send a message"
                label="Message the agents"
                suggestion={
                  suggestion && transition
                    ? {
                        text: suggestion,
                        dismiss: () => dismissSuggestion(transition.seq),
                      }
                    : undefined
                }
                placeholder={
                  queueNext
                    ? "Queue a message for the next turn…"
                    : isSetup
                      ? "Describe what your setup needs…"
                      : placeholder
                }
                // The suggestion comes with the history, a moment after the chat.
                settling={loading}
                context={feed.activity.context}
                value={message}
                onChange={setMessage}
                commands={commands}
                plugins={conversation && !isSetup}
                files={files}
                attachments={conversation && chat && !isSetup ? attachments : undefined}
                setup={
                  feed.activity.queuedMessages.length > 0 && (
                    <MessageQueue
                      messages={feed.activity.queuedMessages}
                      onAction={queuedAction.mutate}
                      onEdit={setEditing}
                      busy={queuedAction.isPending || cancelling || locked || send.isPending}
                      waiting={waiting}
                    />
                  )
                }
                focusKey={
                  navigation === NavigationType.Push && location.state === "focus-composer"
                    ? location.key
                    : undefined
                }
                onQueue={queue}
                readOnly={send.isPending}
                disabled={waiting || cancelling || locked || setupSave.isPending}
                onSend={() => {
                  if (queueNext) queue();
                  else if (canSend) send.mutate(text || "Continue where you left off.");
                }}
                action={{
                  text: publishingNow ? "" : text,
                  busy: send.isPending,
                  disabled:
                    waiting || cancelling || (locked && !publishingNow) || setupSave.isPending,
                  resume: cancelled && !publishingNow,
                  canSend: canSend && !locked,
                  onQueue: queueNext ? queue : undefined,
                  onStop: send.isPending
                    ? () => setStopAsked(true)
                    : live || publishingNow
                      ? () => cancel.mutate()
                      : undefined,
                  stopping: stopAsked || cancelling,
                }}
                place={
                  <ChatPlace
                    task={data}
                    project={projectEditor.name}
                    onEdit={projectEditor.edit}
                    trigger={projectEditor.trigger}
                  />
                }
                settings={
                  chat?.models &&
                  selection && (
                    <ModelPicker
                      control={picker.control}
                      inChat
                      models={chat.models}
                      value={selection.choice}
                      disabled={send.isPending}
                      onChange={(choice) => {
                        draft.setModel(choice);
                        send.reset();
                      }}
                    />
                  )
                }
              />
            )}
            {attach.error && (
              <p role="alert" className="mt-1.5 text-xs text-negative">
                {errorMessage(attach.error)}
              </p>
            )}
            {send.error && !staleConflict && (
              <p role="alert" className="mt-1.5 text-xs text-negative">
                {errorMessage(send.error)}
              </p>
            )}
          </>
        )}
      </TaskView>
      {/* Not in the shared box: what is submitted or pasted here would reach its form. */}
      {projectEditor.dialog}
    </TaskSplit>
  );
}
