import { ApiError } from "@af/client/browser";
import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import { LoaderIcon } from "lucide-react";
import { lazy, Suspense, useCallback, useMemo, useState } from "react";
import { BrowserRouter, Navigate, Route, Routes, useLocation, useParams } from "react-router";
import { toast } from "sonner";
import { AppShell } from "@/components/app-shell";
import { AppThemes } from "@/components/themes";
import { Button } from "@/components/ui/button";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { errorMessage } from "@/lib/format";
import {
  API_BASE_URL,
  clientsFor,
  readToken,
  SessionContext,
  writeToken,
  type Session,
} from "@/lib/session";
import { clearSuggestions, persistSuggestions } from "@/lib/suggestion-cache";
import { ContainerPage, SandboxPage } from "@/pages/container";
import { ContainersPage } from "@/pages/containers";
import { SignIn } from "@/pages/sign-in";
import { TaskPage } from "@/pages/task";
import { TasksPage } from "@/pages/tasks";

const ReviewsPage = lazy(() => import("@/pages/reviews"));
const JiraPage = lazy(() => import("@/pages/jira"));
const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      // A refused or missing thing will be refused or missing again.
      retry: (failures, error) =>
        !(error instanceof ApiError && error.status >= 400 && error.status < 500) && failures < 2,
    },
  },
});

persistSuggestions(queryClient);

function LegacyTasksRedirect() {
  const { search, hash } = useLocation();
  const { id } = useParams();
  const pathname = id ? `/c/${encodeURIComponent(id)}` : "/";
  return <Navigate replace to={{ pathname, search, hash }} />;
}

/**
 * The app for someone the API knows: by their token, or, with no token, because
 * the API runs with local auth and asks for none. An API that does want one
 * refuses, and `onSignedOut` leads to the sign-in page.
 */
function Signed({
  token,
  onSignedOut,
}: {
  token: string | null;
  onSignedOut: (notice: string | null) => void;
}) {
  const clients = useMemo(
    () =>
      clientsFor(token, () => onSignedOut(token ? "Your sign-in has ended. Sign in again." : null)),
    [token, onSignedOut],
  );
  const me = useQuery({
    queryKey: ["me", token],
    queryFn: () => clients.client.me(),
    staleTime: Infinity,
  });

  const session = useMemo<Session | null>(
    () =>
      me.data
        ? {
            user: me.data.user,
            seesAllTasks: me.data.seesAllTasks,
            jiraDemo: me.data.jiraDemo,
            gitlabAvailable: me.data.gitlabAvailable,
            reviewsAvailable: me.data.reviewsAvailable,
            suggestionsAvailable: me.data.suggestionsAvailable,
            ...clients,
            signOut: token
              ? () => {
                  // Revoked at the API too, so the token is worthless once it leaves this browser.
                  void clients.account.logout().catch(() => undefined);
                  onSignedOut(null);
                }
              : null,
          }
        : null,
    [me.data, clients, token, onSignedOut],
  );

  if (!session) {
    return (
      <div className="flex min-h-svh flex-col items-center justify-center gap-3 text-sm text-muted-foreground">
        {me.error ? (
          <>
            <p>{errorMessage(me.error)}</p>
            <Button variant="outline" size="sm" onClick={() => void me.refetch()}>
              Try again
            </Button>
          </>
        ) : (
          <LoaderIcon className="size-5 animate-spin text-muted-foreground" />
        )}
      </div>
    );
  }

  return (
    <SessionContext.Provider value={session}>
      <BrowserRouter basename={API_BASE_URL || "/"}>
        <Routes>
          {session.jiraDemo && (
            <Route
              path="jira"
              element={
                <Suspense fallback={<LoaderIcon className="m-auto animate-spin" />}>
                  <JiraPage />
                </Suspense>
              }
            />
          )}
          <Route element={<AppShell />}>
            <Route
              path="reviews/:project?/:iid?"
              element={
                <Suspense fallback={<LoaderIcon className="m-auto animate-spin" />}>
                  <ReviewsPage />
                </Suspense>
              }
            />
            <Route index element={<TasksPage />} />
            <Route path="c/:id" element={<TaskPage />} />
            <Route path="containers" element={<ContainersPage />} />
            <Route path="containers/local/:id" element={<SandboxPage />} />
            <Route path="containers/:id" element={<ContainerPage />} />
          </Route>
          <Route path="tasks/:id?" element={<LegacyTasksRedirect />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </BrowserRouter>
    </SessionContext.Provider>
  );
}

function servedFromThisMachine(): boolean {
  return ["localhost", "127.0.0.1", "[::1]"].includes(window.location.hostname);
}

export function App() {
  const [token, setToken] = useState(readToken);
  const [notice, setNotice] = useState<string | null>(null);
  // A factory on this machine may need no sign-in: without a token it is asked
  // once whether it wants one. Anywhere else, no token means the sign-in page.
  const [mustSignIn, setMustSignIn] = useState(() => !servedFromThisMachine());

  const signedIn = useCallback((value: string) => {
    writeToken(value);
    setNotice(null);
    setToken(value);
  }, []);
  const signedOut = useCallback((why: string | null) => {
    writeToken(null);
    // Nothing one person loaded may be shown to the next.
    toast.dismiss();
    clearSuggestions();
    queryClient.clear();
    setNotice(why);
    setToken(null);
    setMustSignIn(true);
  }, []);

  return (
    <AppThemes>
      <QueryClientProvider client={queryClient}>
        <TooltipProvider>
          {token || !mustSignIn ? (
            <Signed key={token ?? ""} token={token} onSignedOut={signedOut} />
          ) : (
            <SignIn onToken={signedIn} notice={notice} />
          )}
          <Toaster position="bottom-right" />
        </TooltipProvider>
      </QueryClientProvider>
    </AppThemes>
  );
}
