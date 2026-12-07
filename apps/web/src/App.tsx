import { ApiError } from "@af/client/browser";
import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import { LoaderIcon } from "lucide-react";
import { ThemeProvider } from "next-themes";
import { useCallback, useEffect, useMemo, useState } from "react";
import { BrowserRouter, Navigate, Route, Routes } from "react-router";
import { toast } from "sonner";
import { AppShell } from "@/components/app-shell";
import { Confetti } from "@/components/confetti";
import { Button } from "@/components/ui/button";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { errorMessage } from "@/lib/format";
import { clientsFor, readToken, SessionContext, writeToken, type Session } from "@/lib/session";
import { celebratedName } from "@/lib/welcome";
import { FloorPage } from "@/pages/floor";
import { SignIn } from "@/pages/sign-in";
import { TaskPage } from "@/pages/task";
import { TasksPage } from "@/pages/tasks";

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      // A refused or missing thing will be refused or missing again.
      retry: (failures, error) =>
        !(error instanceof ApiError && error.status >= 400 && error.status < 500) && failures < 2,
    },
  },
});

function Signed({
  token,
  welcome,
  onSignedOut,
}: {
  token: string;
  /** True when the person has just signed in here, rather than come back to a stored sign-in. */
  welcome: boolean;
  onSignedOut: (notice: string | null) => void;
}) {
  const clients = useMemo(
    () => clientsFor(token, () => onSignedOut("Your sign-in has ended. Sign in again.")),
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
            ...clients,
            signOut: () => {
              // Revoked at the API too, so the token is worthless once it leaves this browser.
              void clients.account.logout().catch(() => undefined);
              onSignedOut(null);
            },
          }
        : null,
    [me.data, clients, onSignedOut],
  );

  // A few people get confetti and a hello when they sign in.
  const [celebrating, setCelebrating] = useState(false);
  const user = session?.user;
  useEffect(() => {
    if (!welcome || !user) return;
    const name = celebratedName(user.displayName);
    if (!name) return;
    setCelebrating(true);
    toast.success(`Welcome, ${name}!`, { id: "welcome" });
  }, [welcome, user]);
  const stopCelebrating = useCallback(() => setCelebrating(false), []);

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
      <BrowserRouter>
        <Routes>
          <Route element={<AppShell />}>
            <Route index element={<FloorPage />} />
            <Route path="tasks" element={<TasksPage />} />
            <Route path="tasks/:id" element={<TaskPage />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Route>
        </Routes>
      </BrowserRouter>
      {celebrating && <Confetti onDone={stopCelebrating} />}
    </SessionContext.Provider>
  );
}

export function App() {
  const [token, setToken] = useState(readToken);
  const [notice, setNotice] = useState<string | null>(null);
  // Set by signing in, not by a token remembered from an earlier visit.
  const [welcome, setWelcome] = useState(false);

  const signedIn = useCallback((value: string) => {
    writeToken(value);
    setNotice(null);
    setWelcome(true);
    setToken(value);
  }, []);
  const signedOut = useCallback((why: string | null) => {
    writeToken(null);
    // Nothing one person loaded may be shown to the next.
    queryClient.clear();
    setNotice(why);
    setWelcome(false);
    setToken(null);
  }, []);

  return (
    <ThemeProvider attribute="class" defaultTheme="system" enableSystem disableTransitionOnChange>
      <QueryClientProvider client={queryClient}>
        <TooltipProvider>
          {token ? (
            <Signed key={token} token={token} welcome={welcome} onSignedOut={signedOut} />
          ) : (
            <SignIn onToken={signedIn} notice={notice} />
          )}
          <Toaster position="bottom-right" />
        </TooltipProvider>
      </QueryClientProvider>
    </ThemeProvider>
  );
}
