import type { ChatRepository, Draft, EventDto, TaskDetailDto } from "@af/core/api-contract";
import { useNavigate } from "react-router";
import { toast } from "sonner";
import { ChatRepositoryAction } from "@/components/chat-repository-action";
import type { ChatBoxState } from "@/components/chat-box";
import { EditedFiles } from "@/components/edited-files";
import { ProposalSuggestion } from "@/components/next-step";
import { PublishSuggestion } from "@/components/publication";
import { Button } from "@/components/ui/button";
import type { ChatChanges } from "@/hooks/use-changes";
import { useDismissal } from "@/lib/dismissed";
import { errorMessage, taskTarget } from "@/lib/format";
import type { ChatOffers } from "@/lib/offers";
import { useSession } from "@/lib/session";
import { isActive } from "@/lib/task-list";

/** What came of a chat so far, under its latest answer: what it changed and what to do next. */
export function ChatOutcome({
  task,
  transition,
  work,
  offers,
  box,
  leaving,
  onOpen,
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
  /** Shows the diffs of a repository, from one of its files on. */
  onOpen: (repository?: ChatRepository, path?: string) => void;
  onPublish: (draft: Draft, text: string, revision: string) => void;
}) {
  const { answer, proposal } = offers;
  const [publicationDismissed, dismissPublication] = useDismissal(task.id, "publication", answer);
  const [proposalDismissed, dismissProposal] = useDismissal(task.id, "proposal", answer);
  const { chat, repo, turns } = task;
  const { draft, ended, publication } = work;
  const { send } = box;
  const settled = task.workflow === "conversation" && ended;
  const sending = send.isPending ? send.variables : undefined;
  // Exact text prepared by hand is confirmed where it was written, in the details.
  const publishable = work.prepared ? publication?.phase === "blocked" : !!offers.publication;
  const publishes =
    draft &&
    !work.publishing &&
    !(publication?.answer && isActive(task)) &&
    (work.locked || (publishable && !publicationDismissed));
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
            Working in {taskTarget(task)}
            {!chat.edit && " · Read-only"}
          </p>
        )}
      <ReviewLink published={work.latest?.draft?.published} />
      {work.edited && (
        <EditedFiles
          files={work.edited}
          repository={work.name}
          onOpen={(path) => onOpen(work.working, path)}
        />
      )}
      {ended &&
        work.others.map(
          ({ repository, latest }) =>
            !!latest?.files.length && (
              <EditedFiles
                key={repository.tla + "/" + repository.repo}
                files={latest.files}
                repository={repository.repo.split("/").at(-1)}
                onOpen={(path) => onOpen(repository, path)}
              />
            ),
        )}
      {proposal && !proposalDismissed && !work.publishing && (
        <ProposalSuggestion
          offer={proposal}
          busy={box.busy}
          sending={sending?.text === proposal.message}
          shortcut={!publishes}
          onSend={(text) => send.mutate({ text, suggested: true })}
          onDismiss={dismissProposal}
        />
      )}
      {publishes && (
        <PublishSuggestion
          draft={draft}
          busy={box.busy}
          sending={!!sending?.turn?.publicationRevision}
          onDismiss={dismissPublication}
          onPrompt={(text, revision) => onPublish(draft, text, revision)}
        />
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
          .catch((error) => toast.error(errorMessage(error)))
      }
    >
      Review published MR
    </Button>
  );
}
