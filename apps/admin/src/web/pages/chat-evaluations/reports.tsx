/** The reports on evaluations of the chats. */

import type { ChatContent, ChatEvaluationRef } from "@af/admin-api";
import { LatestPanel, useChatStatus } from "@/components/evaluations/latest";
import {
  NewReportPage,
  ReportPage,
  ReportsPage,
  type Evaluator,
} from "@/components/evaluations/reports";
import type { Json } from "@/lib/api";
import { chatReportOf } from "@/lib/evaluations/reports";
import { to } from "@/lib/links";
import { ChatSelect } from "./chat-select";

const CHATS: Evaluator = {
  api: "/chat-evaluations",
  of: "on the chats",
  to: {
    reports: to.chatReports(),
    report: to.chatReport,
    write: to.newChatReport,
    evaluation: to.chatEvaluation,
    begin: to.newChatEvaluation(),
  },
  made: (content) => chatReportOf(content as Json<ChatContent>),
  choose: ({ options, ...choice }) => (
    <ChatSelect {...choice} options={options as (Json<ChatEvaluationRef> & { shared: number })[]} />
  ),
  unit: "test chat",
  says: "A report on one evaluation says whether everything in the chats works, how well a model handles long ones, and how far the grades can be trusted.",
};

export const ChatReportsPage = () => (
  <ReportsPage evaluator={CHATS} latest={<LatestPanel all={[useChatStatus()]} />} />
);
export const NewChatReportPage = () => <NewReportPage evaluator={CHATS} />;
export const ChatReportPage = () => <ReportPage evaluator={CHATS} />;
