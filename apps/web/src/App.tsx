import { ApiError } from "@af/client/browser";
import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import { LoaderIcon } from "lucide-react";
import { ThemeProvider } from "next-themes";
import { useCallback, useMemo, useState, type FormEvent } from "react";
import { BrowserRouter, Navigate, Route, Routes } from "react-router";
import { AppShell } from "@/components/app-shell";
import { BrandMark } from "@/components/layout/brand-mark";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { errorMessage } from "@/lib/format";
import { clientFor, readToken, SessionContext, writeToken, type Session } from "@/lib/session";
import { THEMES } from "@/lib/theme";
import { ContainersPage } from "@/pages/containers";
import { FloorPage } from "@/pages/floor";
import { PongPage } from "@/pages/pong";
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

/**
 * Only seen when the API runs with token auth (AF_AUTH_PROVIDER=token). With the
 * default local auth the API knows who is asking and this never renders.
 */
function TokenPrompt({ onToken, notice }: { onToken: (token: string) => void; notice: string }) {
  const [value, setValue] = useState("");
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (value.trim()) onToken(value.trim());
  };
  return (
    <div className="flex min-h-svh flex-col items-center justify-center gap-6 p-6">
      <BrandMark />
      <form onSubmit={submit} className="grid w-full max-w-sm gap-3">
        <p className="text-sm text-muted-foreground">{notice}</p>
        <Input
          type="password"
          autoFocus
          autoComplete="off"
          placeholder="af_..."
          aria-label="API token"
          value={value}
          onChange={(event) => setValue(event.target.value)}
        />
        <Button type="submit" disabled={!value.trim()}>
          Continue
        </Button>
        <p className="text-xs text-muted-foreground">
          Create one with <code className="font-mono">pnpm admin token create &lt;email&gt;</code>.
        </p>
      </form>
    </div>
  );
}

function Signed({
  token,
  onToken,
  onSignedOut,
}: {
  token: string | null;
  onToken: (token: string) => void;
  onSignedOut: () => void;
}) {
  const [refused, setRefused] = useState(false);
  const client = useMemo(() => clientFor(token, () => setRefused(true)), [token]);
  const me = useQuery({
    queryKey: ["me", token],
    queryFn: () => client.me(),
    staleTime: Infinity,
    enabled: !refused,
  });

  const session = useMemo<Session | null>(
    () =>
      me.data ? { user: me.data.user, client, ...(token ? { signOut: onSignedOut } : {}) } : null,
    [me.data, client, token, onSignedOut],
  );

  if (refused) {
    return (
      <TokenPrompt
        onToken={onToken}
        notice={
          token
            ? "The API no longer accepts the stored token. Enter a new one."
            : "This API asks for a token."
        }
      />
    );
  }

  if (!session) {
    return (
      <div className="flex min-h-svh flex-col items-center justify-center gap-3 p-6 text-center text-sm text-muted-foreground">
        {me.error ? (
          <>
            <p>Could not reach the API: {errorMessage(me.error)}</p>
            <p className="text-xs">
              Start everything with <code className="font-mono">pnpm dev</code>.
            </p>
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
            <Route path="containers" element={<ContainersPage />} />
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

  const signedIn = useCallback((value: string) => {
    writeToken(value);
    setToken(value);
  }, []);
  const signedOut = useCallback(() => {
    writeToken(null);
    // Nothing one person loaded may be shown to the next.
    queryClient.clear();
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
          <Signed key={token ?? ""} token={token} onToken={signedIn} onSignedOut={signedOut} />
          <Toaster position="bottom-right" />
        </TooltipProvider>
      </QueryClientProvider>
    </ThemeProvider>
  );
}
