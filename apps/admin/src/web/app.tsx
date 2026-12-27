import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState } from "react";
import { Link, Route, Routes } from "react-router";
import { Shell } from "@/components/layout/shell";
import { Page, PageHeader } from "@/components/page";
import { TooltipProvider } from "@/components/ui/tooltip";
import { isSilence } from "@/lib/api";
import { AppInfoProvider } from "@/lib/app-info";
import { SEARCH_KEYS } from "@/lib/keys";
import { ActivityPage } from "@/pages/chats/activity";
import { UsagePage } from "@/pages/chats/usage";
import { AnswersPage } from "@/pages/index/answers";
import { NamePage } from "@/pages/index/name";
import { NamesPage } from "@/pages/index/names";
import { RepositoriesPage } from "@/pages/index/repositories";
import { RepositoryPage } from "@/pages/index/repository";
import { RunsPage } from "@/pages/index/runs";
import { OverviewPage } from "@/pages/overview";
import { FindingsPage } from "@/pages/reviews/findings";
import { QueuePage } from "@/pages/reviews/queue";
import { ReviewPage } from "@/pages/reviews/review";
import { ReviewsPage } from "@/pages/reviews/reviews";
import { WatchedPage } from "@/pages/reviews/watched";

const createClient = () =>
  new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 1000,
        // What the server says about itself is final. Only silence is worth another try.
        retry: (failures, error) => failures < 1 && isSilence(error),
      },
    },
  });

export function App() {
  const [client] = useState(createClient);
  return (
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <AppInfoProvider>
          <Routes>
            <Route element={<Shell />}>
              <Route index element={<OverviewPage />} />
              <Route path="index/repositories" element={<RepositoriesPage />} />
              <Route path="index/repositories/:id" element={<RepositoryPage />} />
              <Route path="index/names" element={<NamesPage />} />
              <Route path="index/name" element={<NamePage />} />
              <Route path="index/answers" element={<AnswersPage />} />
              <Route path="index/runs" element={<RunsPage />} />
              <Route path="reviews" element={<QueuePage />} />
              <Route path="reviews/all" element={<ReviewsPage />} />
              <Route path="reviews/request/:id" element={<ReviewPage />} />
              <Route path="reviews/findings" element={<FindingsPage />} />
              <Route path="reviews/watched" element={<WatchedPage />} />
              <Route path="chats" element={<ActivityPage />} />
              <Route path="chats/usage" element={<UsagePage />} />
              <Route path="*" element={<Missing />} />
            </Route>
          </Routes>
        </AppInfoProvider>
      </TooltipProvider>
    </QueryClientProvider>
  );
}

function Missing() {
  return (
    <Page title="No such page">
      <PageHeader
        title="There is no such page"
        description={
          <>
            Go to the{" "}
            <Link to="/" className="text-foreground underline underline-offset-4">
              overview
            </Link>{" "}
            or press {SEARCH_KEYS} to find something.
          </>
        }
      />
    </Page>
  );
}
