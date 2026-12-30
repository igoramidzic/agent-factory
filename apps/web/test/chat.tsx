import type { AgentFactoryClient } from "@af/client/browser";
import type { EventDto, TaskDetailDto } from "@af/core/api-contract";
import { TaskPage } from "../src/pages/task";
import { renderPage } from "./render";

/** Opens a chat's page with these events in it. Nothing more comes in, unless `client` says so. */
export function renderChat({
  task,
  events = [],
  client,
  ...page
}: {
  task: TaskDetailDto;
  events?: EventDto[];
} & Pick<NonNullable<Parameters<typeof renderPage>[1]>, "client" | "session" | "queryClient">) {
  const chat: Partial<AgentFactoryClient> = {
    getTask: async () => task,
    listEvents: async () => ({ events }),
    async *streamEvents() {
      yield* [];
    },
  };
  return renderPage(<TaskPage />, {
    path: "/c/:id",
    route: "/c/" + task.id,
    client: { ...chat, ...client },
    ...page,
  });
}
