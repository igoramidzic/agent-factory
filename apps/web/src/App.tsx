import { ApiError } from "@af/client/browser";
import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import { LoaderIcon } from "lucide-react";
import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from "react";
import {
  BrowserRouter,
  Navigate,
  Route,
  Routes,
  useLocation,
  useParams,
  useSearchParams,
} from "react-router";
import { toast } from "sonner";
import { AppShell } from "@/components/app-shell";
import { AppThemes } from "@/components/themes";
import { Button } from "@/components/ui/button";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { startAnalytics, stopAnalytics, trackPage } from "@/lib/analytics";
import { errorMessage } from "@/lib/format";
import { useAnalystSignIn } from "@/hooks/use-analyst-sign-in";
import type { MeResponse, OidcLoginRequest } from "@af/core/api-contract";
import {
  PopupBlockedError,
  requestCodeAtRoot,
  resumeChat,
  startRedirectSignIn,
  takeConnectionCallback,
} from "@/lib/redirect-sign-in";
import {
  API_BASE_URL,
  clientsFor,
  readToken,
  SessionContext,
  writeToken,
  type Session,
} from "@/lib/session";
import { ArtifactPage, ArtifactsPage } from "@/pages/artifacts";
import { ProjectsPage } from "@/pages/projects";
import { SignIn } from "@/pages/sign-in";
import { SettingsPage } from "@/pages/settings";
import { SharedChatPage } from "@/pages/shared-chat";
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

function LegacyTasksRedirect() {
  const { search, hash } = useLocation();
  const { id } = useParams();
  const pathname = id ? `/c/${encodeURIComponent(id)}` : "/";
  return <Navigate replace to={{ pathname, search, hash }} />;
}

/** Records which pages are used, where the deployment has FullStory. */
function Analytics({ orgId, user }: { orgId: string; user: MeResponse["user"] }) {
  const { pathname } = useLocation();
  useEffect(() => {
    startAnalytics(orgId, user, pathname);
    trackPage(pathname);
  }, [orgId, user, pathname]);
  return null;
}

const ToProjects = () => <Navigate replace to="/projects" />;

/** A new chat. Links to the saved environments that became projects still lead there. */
function Home() {
  const [params] = useSearchParams();
  const view = params.get("environments");
  if (view === null) return <TasksPage />;
  return view === "new" ? <Navigate replace to="/?projects=new" /> : <ToProjects />;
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
  /** `leaving`: they signed out themselves, rather than being refused by the API. */
  onSignedOut: (notice: string | null, leaving?: boolean) => void;
}) {
  const clients = useMemo(
    () =>
      clientsFor(token, () => onSignedOut(token ? "Your sign-in has ended. Sign in again." : null)),
    [token, onSignedOut],
  );
  // Both flows send the code to the same signed-in API session. No Okta
  // access or ID token is passed through the web client.
  const completeAnalyst = useCallback(
    async (input: OidcLoginRequest, signal?: AbortSignal) => {
      try {
        await clients.account.connectAnalyst(input, signal);
        if (signal?.aborted) return false;
        toast.success("Codebase Analyst connected.");
        return true;
      } catch (error) {
        if (!signal?.aborted)
          toast.error(
            error instanceof ApiError && error.code === "analyst_identity"
              ? "Connect with the verified company email of your account here."
              : "Couldn’t connect Codebase Analyst. Try again from Account.",
          );
        return false;
      }
    },
    [clients],
  );
  const me = useQuery({
    queryKey: ["me", token],
    queryFn: async () => {
      const identity = await clients.client.me();
      const callback = takeConnectionCallback();
      if (!callback) return identity;
      if (callback.to === "gitlab-plugin") {
        // Someone else may have signed in from another tab during the redirect.
        if (callback.userId !== identity.user.id || !callback.input) {
          toast.error("GitLab was not connected. Try again.");
          return identity;
        }
        try {
          const { code, codeVerifier, redirectUri } = callback.input;
          await clients.client.connectGitLab({ code, codeVerifier, redirectUri });
        } catch (error) {
          toast.error("Couldn’t connect GitLab. " + errorMessage(error));
          return identity;
        }
        toast.success("GitLab connected.");
        if (callback.chat) resumeChat(callback.chat);
        // What the account opens, such as Reviews, is a part of the answer.
        return clients.client.me();
      }
      // The factory session may have changed in another tab during the redirect.
      if (
        !token ||
        !identity.analyst ||
        identity.analyst.rootRedirectUri ||
        callback.userId !== identity.user.id ||
        !callback.input
      ) {
        toast.error("Couldn’t connect Codebase Analyst. Try again from Account.");
        return identity;
      }
      return (await completeAnalyst(callback.input))
        ? { ...identity, analyst: { connected: true } }
        : identity;
    },
    staleTime: Infinity,
  });

  const { showConnect, markConnected } = useAnalystSignIn(token, me.data?.analyst, clients.account);
  const session = useMemo<Session | null>(() => {
    const identity = me.data;
    if (!identity) return null;
    const { user } = identity;
    const root = identity.analyst?.rootRedirectUri;
    async function connect(signal: AbortSignal) {
      try {
        if (!root) {
          const config = await clients.account.analystConfig(signal);
          if (!signal.aborted) await startRedirectSignIn("analyst", config, user.id);
          return;
        }
        const input = await requestCodeAtRoot(
          root,
          () => clients.account.analystConfig(signal),
          signal,
        );
        if (!signal.aborted && (await completeAnalyst(input, signal))) {
          markConnected();
        }
      } catch (error) {
        if (signal.aborted) return;
        if (error instanceof PopupBlockedError)
          toast.error("Allow popups for this site, then connect Codebase Analyst again.");
        else if (root)
          toast.error(
            "Couldn’t connect Codebase Analyst. Sign in at the main site, then try again from Account.",
          );
        else toast.error("Couldn’t start the Codebase Analyst connection. Try again.");
      }
    }
    return {
      user: identity.user,
      analyst:
        showConnect && identity.analyst
          ? { connected: identity.analyst.connected, connect }
          : undefined,
      jiraDemo: identity.jiraDemo,
      gitlabAvailable: identity.gitlabAvailable,
      reviewsAvailable: identity.reviewsAvailable,
      client: clients.client,
      signOut: token
        ? () => {
            // Revoked at the API too, so the token is worthless once it leaves this browser.
            void clients.account.logout().catch(() => undefined);
            onSignedOut(null, true);
          }
        : null,
    };
  }, [me.data, clients, token, onSignedOut, completeAnalyst, showConnect, markConnected]);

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
        {me.data?.fullstoryOrgId && (
          <Analytics orgId={me.data.fullstoryOrgId} user={session.user} />
        )}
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
            <Route index element={<Home />} />
            <Route path="settings" element={<SettingsPage />} />
            <Route path="settings/memory" element={<SettingsPage />} />
            <Route path="settings/skills" element={<SettingsPage />} />
            <Route path="settings/environments" element={<ToProjects />} />
            <Route path="settings/plugins" element={<SettingsPage />} />
            <Route path="projects" element={<ProjectsPage />} />
            <Route path="artifacts" element={<ArtifactsPage />} />
            <Route path="artifacts/:id" element={<ArtifactPage />} />
            <Route path="c/:id" element={<TaskPage />} />
            <Route path="s/:token" element={<SharedChatPage />} />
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
  /** They signed out themselves, so the provider's session may not sign them in again by itself. */
  const [left, setLeft] = useState(false);
  // A factory on this machine may need no sign-in: without a token it is asked
  // once whether it wants one. Anywhere else, no token means the sign-in page.
  const [mustSignIn, setMustSignIn] = useState(() => !servedFromThisMachine());

  const signedIn = useCallback((value: string) => {
    writeToken(value);
    setNotice(null);
    setToken(value);
  }, []);
  const signedOut = useCallback((why: string | null, leaving = false) => {
    writeToken(null);
    stopAnalytics();
    // Nothing one person loaded may be shown to the next.
    toast.dismiss();
    queryClient.clear();
    setNotice(why);
    setLeft(leaving);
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
            <SignIn onToken={signedIn} notice={notice} left={left} />
          )}
          <Toaster position="bottom-right" />
        </TooltipProvider>
      </QueryClientProvider>
    </AppThemes>
  );
}
