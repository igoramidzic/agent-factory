import { ApiError } from "@af/client/browser";
import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import { LoaderIcon } from "lucide-react";
import { ThemeProvider } from "next-themes";
import { useCallback, useMemo, useState } from "react";
import { BrowserRouter, Navigate, Route, Routes } from "react-router";
import { AppShell } from "@/components/app-shell";
import { Button } from "@/components/ui/button";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { errorMessage } from "@/lib/format";
import { clientsFor, readToken, SessionContext, writeToken, type Session } from "@/lib/session";
import { THEMES } from "@/lib/theme";
import { FloorPage } from "@/pages/floor";
import { PongPage } from "@/pages/pong";
import { SignIn } from "@/pages/sign-in";
import { TaskPage } from "@/pages/task";
import { TasksPage } from "@/pages/tasks";

/** next-themes wants a mutable list; keep one stable reference. */
const THEME_NAMES: string[] = [...THEMES];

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
  onSignedOut,
}: {
  token: string;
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
            <Route path="pong" element={<PongPage />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Route>
        </Routes>
      </BrowserRouter>
    </SessionContext.Provider>
  );
}

export function App() {
  const [token, setToken] = useState(readToken);
  const [notice, setNotice] = useState<string | null>(null);

  const signedIn = useCallback((value: string) => {
    writeToken(value);
    setNotice(null);
    setToken(value);
  }, []);
  const signedOut = useCallback((why: string | null) => {
    writeToken(null);
    // Nothing one person loaded may be shown to the next.
    queryClient.clear();
    setNotice(why);
    setToken(null);
  }, []);

  return (
    <ThemeProvider
      attribute="class"
      themes={THEME_NAMES}
      defaultTheme="system"
      enableSystem
      disableTransitionOnChange
    >
      <QueryClientProvider client={queryClient}>
        <TooltipProvider>
          {token ? (
            <Signed key={token} token={token} onSignedOut={signedOut} />
          ) : (
            <SignIn onToken={signedIn} notice={notice} />
          )}
          <Toaster position="bottom-right" />
        </TooltipProvider>
      </QueryClientProvider>
    </ThemeProvider>
  );
}
