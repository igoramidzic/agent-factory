import { QueryCache, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState } from "react";
import { Link, Navigate, Route, Routes, useLocation } from "react-router";
import { TEXT_LINK } from "@/components/code";
import { Shell } from "@/components/layout/shell";
import { Page, Intro } from "@/components/page";
import { TooltipProvider } from "@/components/ui/tooltip";
import { isSignedOut, isSilence } from "@/lib/api";
import { AppInfoProvider } from "@/lib/app-info";
import { SEARCH_KEYS } from "@/lib/keys";
import { ActivityPage } from "@/pages/chats/activity";
import { ChatFailuresPage } from "@/pages/chats/failures";
import { ChatsOverviewPage } from "@/pages/chats/overview";
import { UsagePage } from "@/pages/chats/usage";
import { ChecksPage } from "@/pages/checks/checks";
import { NewChecksPage } from "@/pages/checks/new";
import { CheckRunPage } from "@/pages/checks/run";
import { CheckTrialPage } from "@/pages/checks/trial";
import { ComparePage } from "@/pages/evaluations/compare";
import { EvaluationPage } from "@/pages/evaluations/evaluation";
import { EvaluationsPage } from "@/pages/evaluations/evaluations";
import { GradingPage } from "@/pages/evaluations/grading";
import { InstructionsPage } from "@/pages/evaluations/instructions";
import { InstructionsVersionPage } from "@/pages/evaluations/instructions-version";
import { MistakesPage } from "@/pages/evaluations/mistakes";
import { ModelsPage } from "@/pages/evaluations/models";
import { NewEvaluationPage } from "@/pages/evaluations/new";
import { ReportPage } from "@/pages/evaluations/report";
import { TestPage } from "@/pages/evaluations/test";
import { TestsPage } from "@/pages/evaluations/tests";
import { TrialPage } from "@/pages/evaluations/trial";
import { AnswersPage } from "@/pages/index/answers";
import { NamePage } from "@/pages/index/name";
import { NamesPage } from "@/pages/index/names";
import { IndexOverviewPage } from "@/pages/index/overview";
import { RepositoriesPage } from "@/pages/index/repositories";
import { RepositoryPage } from "@/pages/index/repository";
import { RunsPage } from "@/pages/index/runs";
import { IndexSettingsPage } from "@/pages/index/settings";
import { OverviewPage } from "@/pages/overview";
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
              <Route path="reviews/evaluations/report" element={<ReportPage />} />
              <Route path="reviews/evaluations/compare" element={<ComparePage />} />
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
              <Route path="chats/checks" element={<ChecksPage />} />
              <Route path="chats/checks/new" element={<NewChecksPage />} />
              <Route path="chats/checks/trial/:id" element={<CheckTrialPage />} />
              <Route path="chats/checks/:id" element={<CheckRunPage />} />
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
