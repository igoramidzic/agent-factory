import { ChevronRightIcon } from "lucide-react";
import { Link } from "react-router";
import type { ChatLive } from "@af/admin-api";
import { Panel, Section } from "@/components/page";
import { Running } from "@/components/time";
import type { Json } from "@/lib/api";
import { doingNow } from "@/lib/chat-evaluations/doing";
import { count } from "@/lib/format";
import { to } from "@/lib/links";
import { Pulse, ROLES } from "./cast";

/** The test chats that go on, each with a way to watch it. */
export const RightNow = ({ live }: { live: Json<ChatLive>[] }) =>
  live.length > 0 && (
    <Section title="Right now" description="Open one to watch it.">
      <Panel>
        <ul className="divide-y">
          {live.map(({ id, title, startedAt, messages, last }) => {
            const doing = doingNow(last ? [last] : []);
            return (
              <li key={id}>
                <Link
                  to={to.chatTrial(id)}
                  className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 px-4 py-2.5 outline-none hover:bg-muted/50 focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-inset"
                >
                  <Pulse />
                  <span className="grid min-w-0 md:grid-cols-2 md:gap-4">
                    <span className="truncate font-medium">{title}</span>
                    <span
                      key={doing && doing.who + doing.text}
                      className="truncate text-muted-foreground motion-safe:animate-reveal"
                    >
                      {doing ? `${ROLES[doing.who].name}: ${doing.text}` : "Its app starts"}
                    </span>
                  </span>
                  <span className="flex items-center gap-3 text-muted-foreground">
                    <span className="max-md:hidden">{count(messages, "message")}</span>
                    <Running since={startedAt} />
                    <ChevronRightIcon aria-hidden="true" className="size-4" />
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      </Panel>
    </Section>
  );
