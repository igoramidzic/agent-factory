import { QueryCache, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState } from "react";
import { Link, Navigate, Route, Routes, useLocation, useSearchParams } from "react-router";
import { TEXT_LINK } from "@/components/code";
import { Shell } from "@/components/layout/shell";
import { Intro, Page } from "@/components/page";
import { TooltipProvider } from "@/components/ui/tooltip";
import { isSignedOut, isSilence } from "@/lib/api";
import { AppInfoProvider } from "@/lib/app-info";
import { SEARCH_KEYS } from "@/lib/keys";
import { to } from "@/lib/links";
import { ChatAreaPage } from "@/pages/chat-evaluations/area";
import { ChatEvaluationPage } from "@/pages/chat-evaluations/evaluation";
import { ChatEvaluationsPage } from "@/pages/chat-evaluations/evaluations";
import { ChatGradingPage } from "@/pages/chat-evaluations/grading";
import { NewChatEvaluationPage } from "@/pages/chat-evaluations/new";
import {
  ChatReportPage,
  ChatReportsPage,
  NewChatReportPage,
} from "@/pages/chat-evaluations/reports";
import { TestChatsPage } from "@/pages/chat-evaluations/tests";
import { ChatTrialPage } from "@/pages/chat-evaluations/trial";
import { ActivityPage } from "@/pages/chats/activity";
import { ChatFailuresPage } from "@/pages/chats/failures";
import { ChatsOverviewPage } from "@/pages/chats/overview";
import { UsagePage } from "@/pages/chats/usage";
import { AnswersPage } from "@/pages/index/answers";
import { NamePage } from "@/pages/index/name";
import { NamesPage } from "@/pages/index/names";
import { IndexOverviewPage } from "@/pages/index/overview";
import { RepositoriesPage } from "@/pages/index/repositories";
import { RepositoryPage } from "@/pages/index/repository";
import { RunsPage } from "@/pages/index/runs";
import { IndexSettingsPage } from "@/pages/index/settings";
import { OverviewPage } from "@/pages/overview";
import { EvaluationPage } from "@/pages/review-evaluations/evaluation";
import { EvaluationsPage } from "@/pages/review-evaluations/evaluations";
import { GradingPage } from "@/pages/review-evaluations/grading";
import { InstructionsPage } from "@/pages/review-evaluations/instructions";
import { InstructionsVersionPage } from "@/pages/review-evaluations/instructions-version";
import { MistakesPage } from "@/pages/review-evaluations/mistakes";
import { ModelsPage } from "@/pages/review-evaluations/models";
import { NewEvaluationPage } from "@/pages/review-evaluations/new";
import {
  NewReviewReportPage,
  ReviewReportPage,
  ReviewReportsPage,
} from "@/pages/review-evaluations/reports";
import { TestPage } from "@/pages/review-evaluations/test";
import { TestsPage } from "@/pages/review-evaluations/tests";
import { TrialPage } from "@/pages/review-evaluations/trial";
import { ReviewFailuresPage } from "@/pages/reviews/failures";
import { FeedbackPage } from "@/pages/reviews/feedback";
import { FindingsPage } from "@/pages/reviews/findings";
import { ReviewsOverviewPage } from "@/pages/reviews/overview";
import { QueuePage } from "@/pages/reviews/queue";
import { WatchedRepositoriesPage } from "@/pages/reviews/repositories";
import { ReviewPage } from "@/pages/reviews/review";
import { ReviewsPage } from "@/pages/reviews/reviews";
import { ReviewSettingsPage } from "@/pages/reviews/settings";
import { ReviewUsagePage } from "@/pages/reviews/usage";
import { SignInPage } from "@/pages/sign-in";

const createClient = (onSignedOut: () => void) =>
  new QueryClient({
    queryCache: new QueryCache({ onError: (error) => isSignedOut(error) && onSignedOut() }),
    defaultOptions: {
      queries: {
        staleTime: 1000,
        // What the server says about itself is final. Only silence is worth another try.
        retry: (failures, error) => failures < 1 && isSilence(error),
      },
    },
  });

export function App() {
  const [signedOut, setSignedOut] = useState(false);
  const [client] = useState(() => createClient(() => setSignedOut(true)));
  // Nothing goes on asking then.
  if (signedOut) return <SignInPage />;
  return (
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <AppInfoProvider>
          <Routes>
            <Route element={<Shell />}>
              <Route index element={<OverviewPage />} />
              <Route path="index" element={<IndexOverviewPage />} />
              <Route path="index/repositories" element={<RepositoriesPage />} />
              <Route path="index/repositories/:id" element={<RepositoryPage />} />
              <Route path="index/names" element={<NamesPage />} />
              <Route path="index/name" element={<NamePage />} />
              <Route path="index/answers" element={<AnswersPage />} />
              <Route path="index/runs" element={<RunsPage />} />
              <Route path="index/settings" element={<IndexSettingsPage />} />
              <Route path="reviews" element={<ReviewsOverviewPage />} />
              <Route path="reviews/queue" element={<QueuePage />} />
              <Route path="reviews/all" element={<ReviewsPage />} />
              <Route path="reviews/request/:id" element={<ReviewPage />} />
              <Route path="reviews/findings" element={<FindingsPage />} />
              <Route path="reviews/feedback" element={<FeedbackPage />} />
              <Route path="reviews/usage" element={<ReviewUsagePage />} />
              <Route path="reviews/failures" element={<ReviewFailuresPage />} />
              <Route path="reviews/repositories" element={<WatchedRepositoriesPage />} />
              <Route path="reviews/settings" element={<ReviewSettingsPage />} />
              <Route path="reviews/evaluations" element={<EvaluationsPage />} />
              <Route path="reviews/evaluations/reports" element={<ReviewReportsPage />} />
              <Route path="reviews/evaluations/reports/new" element={<NewReviewReportPage />} />
              <Route path="reviews/evaluations/reports/:id" element={<ReviewReportPage />} />
              {["report", "compare"].map((old) => (
                <Route
                  key={old}
                  path={`reviews/evaluations/${old}`}
                  element={<Compared to={to.newReport} />}
                />
              ))}
              <Route path="reviews/evaluations/models" element={<ModelsPage />} />
              <Route path="reviews/evaluations/instructions" element={<InstructionsPage />} />
              <Route path="reviews/evaluations/tests" element={<TestsPage />} />
              <Route path="reviews/evaluations/grading" element={<GradingPage />} />
              <Route path="reviews/evaluations/new" element={<NewEvaluationPage />} />
              <Route
                path="reviews/evaluations/instructions/:version"
                element={<InstructionsVersionPage />}
              />
              <Route path="reviews/evaluations/test" element={<TestPage />} />
              <Route path="reviews/evaluations/trial/:id" element={<TrialPage />} />
              <Route path="reviews/evaluations/:id" element={<EvaluationPage />} />
              <Route path="reviews/evaluations/:id/mistakes" element={<MistakesPage />} />
              <Route path="reviews/experiments/*" element={<Moved />} />
              <Route path="chats" element={<ChatsOverviewPage />} />
              <Route path="chats/activity" element={<ActivityPage />} />
              <Route path="chats/usage" element={<UsagePage />} />
              <Route path="chats/failures" element={<ChatFailuresPage />} />
              <Route path="chats/evaluations" element={<ChatEvaluationsPage />} />
              <Route path="chats/evaluations/reports" element={<ChatReportsPage />} />
              <Route path="chats/evaluations/reports/new" element={<NewChatReportPage />} />
              <Route path="chats/evaluations/reports/:id" element={<ChatReportPage />} />
              {["report", "compare"].map((old) => (
                <Route
                  key={old}
                  path={`chats/evaluations/${old}`}
                  element={<Compared to={to.newChatReport} />}
                />
              ))}
              <Route path="chats/evaluations/tests" element={<TestChatsPage />} />
              <Route path="chats/evaluations/grading" element={<ChatGradingPage />} />
              <Route path="chats/evaluations/new" element={<NewChatEvaluationPage />} />
              <Route path="chats/evaluations/trial/:id" element={<ChatTrialPage />} />
              <Route path="chats/evaluations/:id" element={<ChatEvaluationPage />} />
              <Route path="chats/evaluations/:id/:area" element={<ChatAreaPage />} />
              {/* What was tested there before the evaluator is not in it. */}
              <Route
                path="chats/checks/*"
                element={<Navigate replace to={to.chatEvaluations()} />}
              />
              <Route path="*" element={<Missing />} />
            </Route>
          </Routes>
        </AppInfoProvider>
      </TooltipProvider>
    </QueryClientProvider>
  );
}

/** People saved and sent links from when evaluations were called experiments. */
function Moved() {
  const { pathname, search } = useLocation();
  return <Navigate replace to={pathname.replace("/experiments", "/evaluations") + search} />;
}

/** The same for when a report and a comparison were two pages, and neither could be saved. */
function Compared({ to }: { to: (...evaluations: string[]) => string }) {
  const [query] = useSearchParams();
  const evaluations = [query.get("of"), query.get("with")].filter((id) => id !== null);
  return <Navigate replace to={to(...evaluations)} />;
}

function Missing() {
  return (
    <Page title="There is no such page">
      <Intro>
        Go to the{" "}
        <Link to="/" className={TEXT_LINK}>
          overview
        </Link>{" "}
        or press {SEARCH_KEYS} to find something.
      </Intro>
    </Page>
  );
}
