import { ApiError, createAccountClient, createClient } from "@af/client/browser";
import type { DeviceLoginResponse } from "@af/core/api-contract";
import { CopyIcon, ExternalLinkIcon, FactoryIcon, LogInIcon, LoaderIcon } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Separator } from "@/components/ui/separator";
import { errorMessage } from "@/lib/format";
import { API_BASE_URL } from "@/lib/session";

const account = createAccountClient({ baseUrl: API_BASE_URL });

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

/**
 * Signing in is GitHub's device flow, the same one `af login` uses: the person
 * confirms a code at github.com and the API hands this browser a token of their own.
 */
export function SignIn({
  onToken,
  notice,
}: {
  onToken: (token: string) => void;
  notice?: string | null;
}) {
  const [login, setLogin] = useState<DeviceLoginResponse | null>(null);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [signinOff, setSigninOff] = useState(false);
  const [token, setToken] = useState("");
  const [checking, setChecking] = useState(false);

  const start = async () => {
    setStarting(true);
    setError(null);
    try {
      setLogin(await account.startLogin());
    } catch (cause) {
      if (cause instanceof ApiError && cause.code === "signin_disabled") setSigninOff(true);
      setError(errorMessage(cause));
    } finally {
      setStarting(false);
    }
  };

  // Ask the API whether the person has confirmed the code yet, at the pace it sets.
  useEffect(() => {
    if (!login) return;
    const abort = new AbortController();
    void (async () => {
      let interval = Math.max(1, login.interval);
      const deadline = Date.now() + login.expiresIn * 1000;
      while (!abort.signal.aborted) {
        await sleep(interval * 1000, abort.signal);
        if (abort.signal.aborted) return;
        if (Date.now() > deadline) {
          setLogin(null);
          setError("That code has expired. Start again.");
          return;
        }
        try {
          const result = await account.pollLogin(login.deviceCode);
          if (abort.signal.aborted) return;
          if (result.status === "granted") return onToken(result.token);
          if (result.interval !== undefined) interval = Math.max(interval, result.interval);
        } catch (cause) {
          if (abort.signal.aborted) return;
          // The network dropping is not an answer; a refusal is.
          if (cause instanceof ApiError && cause.status === 0) continue;
          setLogin(null);
          setError(errorMessage(cause));
          return;
        }
      }
    })();
    return () => abort.abort();
  }, [login, onToken]);

  const submitToken = async (event: FormEvent) => {
    event.preventDefault();
    const value = token.trim();
    if (!value) return;
    setChecking(true);
    setError(null);
    try {
      await createClient({ baseUrl: API_BASE_URL, token: value }).me();
      onToken(value);
    } catch (cause) {
      setError(
        cause instanceof ApiError && cause.status === 401
          ? "The API does not accept that token."
          : errorMessage(cause),
      );
    } finally {
      setChecking(false);
    }
  };

  return (
    <div className="flex min-h-svh items-center justify-center bg-muted/40 p-4">
      <Card className="w-full max-w-sm">
        <CardHeader>
          <div className="mb-2 flex size-9 items-center justify-center rounded-lg bg-primary text-primary-foreground">
            <FactoryIcon className="size-5" />
          </div>
          <CardTitle>Agent Factory</CardTitle>
          <CardDescription>
            Sign in to see your tasks and the agents working on them.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          {notice && !error && (
            <Alert>
              <AlertDescription>{notice}</AlertDescription>
            </Alert>
          )}
          {error && (
            <Alert variant="destructive">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}

          {login ? (
            <div className="flex flex-col gap-3">
              <p className="text-sm text-muted-foreground">
                Enter this code at GitHub to finish signing in:
              </p>
              <div className="flex items-center gap-2">
                <code className="flex-1 rounded-md border bg-muted px-3 py-2 text-center font-mono text-xl font-semibold tracking-widest">
                  {login.userCode}
                </code>
                <Button
                  variant="outline"
                  size="icon-lg"
                  aria-label="Copy the code"
                  onClick={() => void navigator.clipboard?.writeText(login.userCode)}
                >
                  <CopyIcon />
                </Button>
              </div>
              <Button asChild>
                <a href={login.verificationUri} target="_blank" rel="noreferrer">
                  Open GitHub <ExternalLinkIcon />
                </a>
              </Button>
              <p className="flex items-center gap-2 text-xs text-muted-foreground">
                <LoaderIcon className="size-3.5 animate-spin" />
                Waiting for you to confirm at GitHub
              </p>
              <Button variant="ghost" size="sm" onClick={() => setLogin(null)}>
                Cancel
              </Button>
            </div>
          ) : (
            <>
              {!signinOff && (
                <>
                  <Button onClick={() => void start()} disabled={starting}>
                    {starting ? <LoaderIcon className="animate-spin" /> : <LogInIcon />}
                    Sign in with GitHub
                  </Button>
                  <div className="flex items-center gap-3 text-xs text-muted-foreground">
                    <Separator className="flex-1" />
                    or
                    <Separator className="flex-1" />
                  </div>
                </>
              )}
              <form onSubmit={(event) => void submitToken(event)} className="flex flex-col gap-2">
                <Label htmlFor="token">API token</Label>
                <Input
                  id="token"
                  type="password"
                  autoComplete="off"
                  placeholder="From your operator or `af login`"
                  value={token}
                  onChange={(event) => setToken(event.target.value)}
                />
                <Button type="submit" variant="outline" disabled={checking || token.trim() === ""}>
                  {checking && <LoaderIcon className="animate-spin" />}
                  Use this token
                </Button>
              </form>
            </>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
