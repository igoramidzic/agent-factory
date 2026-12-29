import type { ChatRepository, Draft, EventDto, TaskDetailDto } from "@af/core/api-contract";
import { useEffect, useRef } from "react";
import { useNavigate } from "react-router";
import { notice } from "@/lib/notice";
import { ChatRepositoryAction } from "@/components/chat-repository-action";
import type { ChatBoxState } from "@/components/chat-box";
import { EditedFiles } from "@/components/edited-files";
import { GrowingRow } from "@/components/growing-lines";
import { ConnectionSuggestion } from "@/components/connection-suggestion";
import { ProposalSuggestion } from "@/components/next-step";
import { PublishSuggestion } from "@/components/publication";
import { Button } from "@/components/ui/button";
import type { ChatChanges } from "@/hooks/use-changes";
import { useDismissal } from "@/lib/dismissed";
import { taskTarget } from "@/lib/format";
import type { ChatOffers } from "@/lib/offers";
import { useSession } from "@/lib/session";
import { isActive } from "@/lib/task-list";

/** The files a chat changed, by repository. They stand under the answer that last changed any. */
export function ChatFilesChanged({
  work,
  arriving,
  onOpen,
}: {
  work: ChatChanges;
  /** They came in while the chat was open. */
  arriving: boolean;
  /** Shows the diffs of a repository, from one of its files on. */
  onOpen: (repository?: ChatRepository, path?: string) => void;
}) {
  return (
    <>
      {work.edited.map(({ repository, name, files }) => (
        <EditedFiles
          key={repository ? repository.tla + "/" + repository.repo : ""}
          files={files}
          repository={name}
          arriving={arriving}
          onOpen={(path) => onOpen(repository, path)}
        />
      ))}
    </>
  );
}

/** What to do next with what came of a chat so far, under its latest answer. */
export function ChatOutcome({
  task,
  transition,
  work,
  offers,
  box,
  leaving,
  onPublish,
}: {
  task: TaskDetailDto;
  /** The last event that moved the task on. */
  transition: EventDto | undefined;
  work: ChatChanges;
  offers: ChatOffers;
  box: ChatBoxState;
  /** The chat is being archived. */
  leaving: boolean;
  onPublish: (draft: Draft, text: string, revision: string) => void;
}) {
  const { answer, proposal, connection } = offers;
  // What was there when the chat opened shows at once.
  const opened = useRef(false);
  useEffect(() => {
    opened.current = true;
  }, []);
  const [proposalDismissed, dismissProposal] = useDismissal(task.id, "proposal", answer);
  const [connectionDismissed, dismissConnection] = useDismissal(task.id, "connection", answer);
  const { chat, repo, turns } = task;
  const { ended, publication } = work;
  // What was pushed or prepared is of the repository the chat is recorded in.
  const { draft, name } = (!work.locked &&
    work.drafts.find(({ draft }) => draft && draft === offers.draft)) || {
    draft: work.draft,
    name: work.name,
  };
  const { send } = box;
  const [publicationDismissed, dismissPublication] = useDismissal(
    task.id,
    "publication",
    // What stopped a publication stays for later answers, and so does the no to trying again.
    // An answer that offers to publish asks anew.
    work.prepared && !offers.publication ? publication?.id : answer,
  );
  const settled = task.workflow === "conversation" && ended;
  const sending = send.isPending ? send.variables : undefined;
  // Exact text prepared by hand is confirmed where it was written, in the details.
  const publishable =
    work.prepared && draft === work.draft ? publication?.phase === "blocked" : !!offers.publication;
  const publishes =
    draft &&
    !work.publishing &&
    !(publication?.answer && isActive(task)) &&
    (work.locked || (publishable && !publicationDismissed));
  const decline = (text: string, dismiss: () => void) =>
    send.mutate({ text, suggested: true }, { onSuccess: dismiss });
  return (
    <>
      {settled &&
        !task.setupEnvironment &&
        !task.agent &&
        !repo &&
        chat?.repositories?.length === 0 &&
        chat.scopeVersion !== undefined &&
        !box.queued.length && (
          <ChatRepositoryAction
            key={turns}
            event={task.status === "completed" ? transition : undefined}
            version={chat.scopeVersion}
            turn={turns}
            attach={box.attach}
            disabled={send.isPending || work.locked || leaving}
          />
        )}
      {settled &&
        !task.environment &&
        repo &&
        !!chat?.scopeVersion &&
        !transition?.payload.revision && (
          <p role="status" className="text-xs text-muted-foreground wrap-anywhere">
            Working in{" "}
            {chat.repositories && chat.repositories.length > 1
              ? chat.repositories.map(({ slug }) => slug).join(", ")
              : taskTarget(task)}
            {!chat.edit && " · Read-only"}
          </p>
        )}
      <ReviewLink published={work.latest?.draft?.published} />
      {connection && !connectionDismissed && (
        <GrowingRow key="connection" arriving={opened.current}>
          <ConnectionSuggestion
            taskId={task.id}
            offer={connection}
            busy={box.busy}
            sending={sending?.text}
            onSend={(text) => send.mutate({ text, suggested: true, restates: true })}
            onDecline={(text) => decline(text, dismissConnection)}
            onDismiss={dismissConnection}
          />
        </GrowingRow>
      )}
      {proposal && !proposalDismissed && !work.publishing && (
        <GrowingRow key="proposal" arriving={opened.current}>
          <ProposalSuggestion
            offer={proposal}
            busy={box.busy}
            sending={sending?.text}
            shortcut={!publishes}
            onSend={(text) => send.mutate({ text, suggested: true })}
            onDecline={(text) => decline(text, dismissProposal)}
            onDismiss={dismissProposal}
          />
        </GrowingRow>
      )}
      {publishes && (
        <GrowingRow key="publish" arriving={opened.current}>
          <PublishSuggestion
            draft={draft}
            repository={name}
            busy={box.busy}
            sending={sending?.text}
            onDecline={(text) => decline(text, dismissPublication)}
            onDismiss={dismissPublication}
            onPrompt={(text, revision) => onPublish(draft, text, revision)}
          />
        </GrowingRow>
      )}
    </>
  );
}

/** Leads to the review page of the merge request the chat published. */
function ReviewLink({ published }: { published: Draft["published"] | undefined }) {
  const { client, reviewsAvailable } = useSession();
  const navigate = useNavigate();
  const url = published?.base.provider === "gitlab" && published.link?.url;
  if (!reviewsAvailable || !url) return null;
  return (
    <Button
      variant="link"
      size="sm"
      onClick={() =>
        void client
          .openReview(url)
          .then(({ project, iid }) => navigate(`/reviews/${project}/${iid}`))
          .catch(notice.failure)
      }
    >
      Review published MR
    </Button>
  );
}
