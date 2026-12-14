import { ApiError, createAccountClient, createClient } from "@af/client/browser";
import type { DeviceLoginResponse } from "@af/core/api-contract";
import { CopyIcon, ExternalLinkIcon, LoaderIcon } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { BrandMark } from "@/components/layout/brand-mark";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { errorMessage } from "@/lib/format";
import {
  redirectCallback,
  startRedirectSignIn,
  type RedirectProvider,
} from "@/lib/redirect-sign-in";
import { API_BASE_URL } from "@/lib/session";

/** GitHub's mark; lucide no longer ships brand icons. */
function GithubIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true" fill="currentColor">
      <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0 0 16 8c0-4.42-3.58-8-8-8Z" />
    </svg>
  );
}

/** GitLab's tanuki, in one colour like the GitHub mark. */
function GitlabIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" fill="currentColor">
      <path d="m23.6 9.6-.03-.09-3.27-8.53a.85.85 0 0 0-1.62.1l-2.2 6.76H7.53L5.32 1.08a.85.85 0 0 0-1.62-.1L.43 9.51l-.03.09a6.07 6.07 0 0 0 2.01 7.01l.01.01.03.02 4.98 3.73 2.46 1.86 1.5 1.13a1.01 1.01 0 0 0 1.22 0l1.5-1.13 2.46-1.86 5.01-3.75.01-.01a6.07 6.07 0 0 0 2.01-7.01Z" />
    </svg>
  );
}

const account = createAccountClient({ baseUrl: API_BASE_URL });

/** The return from the provider is handled once, however often the page renders. */
let callbackTaken = false;

interface RedirectTarget {
  provider: RedirectProvider;
  authorizationEndpoint: string;
  clientId: string;
  scope: string;
}

/**
 * Where this factory sends people to sign in: the company identity provider,
 * else GitLab's own sign-in, else nowhere (the API says signin_disabled to both).
 */
async function findRedirectTarget(): Promise<RedirectTarget | null> {
  try {
    return { provider: "oidc", ...(await account.oidcConfig()) };
  } catch {
    // Not configured: try GitLab.
  }
  try {
    const gitlab = await account.gitlabOAuthConfig();
    return {
      provider: "gitlab",
      authorizationEndpoint: `${gitlab.url}/oauth/authorize`,
      clientId: gitlab.clientId,
      scope: gitlab.scope,
    };
  } catch {
    return null;
  }
}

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
  const [showToken, setShowToken] = useState(() => window.location.hash === "#token");
  const [target, setTarget] = useState<RedirectTarget | null>(null);
  const [redirecting, setRedirecting] = useState(false);

  const goToProvider = (to: RedirectTarget) => {
    setRedirecting(true);
    setError(null);
    startRedirectSignIn(to.provider, to).catch((cause: unknown) => {
      setRedirecting(false);
      setError(errorMessage(cause));
    });
  };

  // A factory with a sign-in provider sends the person straight there, as company
  // apps do, unless they are just back from it or asked for the token box with
  // #token. Others keep this page as it was.
  useEffect(() => {
    let cancelled = false;
    void findRedirectTarget().then((found) => {
      if (cancelled || !found) return;
      setTarget(found);
      if (!redirectCallback && window.location.hash !== "#token") goToProvider(found);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  // Back from the provider: trade the code for a token of this factory's.
  useEffect(() => {
    if (!redirectCallback || callbackTaken) return;
    callbackTaken = true;
    if ("error" in redirectCallback) {
      setError(redirectCallback.error);
      return;
    }
    const { provider, ...callback } = redirectCallback;
    setChecking(true);
    void (async () => {
      try {
        const { token: apiToken } =
          provider === "oidc"
            ? await account.oidcLogin(callback)
            : await account.gitlabOAuthLogin(callback);
        await createClient({ baseUrl: API_BASE_URL, token: apiToken }).me();
        onToken(apiToken);
      } catch (cause) {
        setError(errorMessage(cause));
      } finally {
        setChecking(false);
      }
    })();
  }, [onToken]);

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
      // Anything that is not one of the factory's own tokens is a GitLab access
      // token, which a factory with GitLab sign-in exchanges for one.
      const apiToken = value.startsWith("af_") ? value : (await account.gitlabLogin(value)).token;
      await createClient({ baseUrl: API_BASE_URL, token: apiToken }).me();
      onToken(apiToken);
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

  const tokenForm = (
    <form onSubmit={(event) => void submitToken(event)} className="grid gap-2">
      <Input
        id="token"
        type="password"
        aria-label="API token"
        autoComplete="off"
        autoFocus={showToken}
        placeholder="API token or GitLab access token"
        value={token}
        onChange={(event) => setToken(event.target.value)}
      />
      <Button type="submit" variant="outline" disabled={checking || token.trim() === ""}>
        {checking && <LoaderIcon className="animate-spin" />}
        Continue
      </Button>
    </form>
  );

  return (
    <div className="flex min-h-svh items-center justify-center bg-background p-4">
      <div className="grid w-full max-w-xs gap-6">
        <div className="grid justify-items-center gap-4 text-center">
          <BrandMark className="size-9" />
          <h1 className="text-xl font-semibold tracking-tight">Agent Factory</h1>
        </div>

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
          <div className="grid gap-3">
            <p className="text-center text-xs text-muted-foreground">Enter this code on GitHub</p>
            <div className="flex items-stretch gap-2">
              <code className="flex-1 border bg-muted px-3 py-2 text-center font-mono text-xl font-semibold tracking-widest">
                {login.userCode}
              </code>
              <Button
                variant="outline"
                size="icon-lg"
                className="h-auto"
                aria-label="Copy the code"
                onClick={() => void navigator.clipboard?.writeText(login.userCode)}
              >
                <CopyIcon />
              </Button>
            </div>
            <Button asChild size="lg">
              <a href={login.verificationUri} target="_blank" rel="noreferrer">
                Open GitHub <ExternalLinkIcon data-icon="inline-end" />
              </a>
            </Button>
            <p className="flex items-center justify-center gap-2 text-xs text-muted-foreground">
              <LoaderIcon className="size-3.5 animate-spin" />
              Waiting for GitHub…
            </p>
            <Button variant="ghost" size="sm" onClick={() => setLogin(null)}>
              Cancel
            </Button>
          </div>
        ) : target ? (
          <div className="grid gap-3">
            <Button
              size="lg"
              onClick={() => goToProvider(target)}
              disabled={redirecting || checking}
            >
              {redirecting || checking ? (
                <LoaderIcon className="animate-spin" />
              ) : (
                target.provider === "gitlab" && <GitlabIcon />
              )}
              {checking || redirecting
                ? "Signing in…"
                : target.provider === "gitlab"
                  ? "Sign in with GitLab"
                  : "Sign in"}
            </Button>
            {showToken ? (
              tokenForm
            ) : (
              <Button
                variant="link"
                size="sm"
                className="text-muted-foreground"
                onClick={() => setShowToken(true)}
              >
                Use an API or GitLab token
              </Button>
            )}
          </div>
        ) : signinOff ? (
          tokenForm
        ) : (
          <div className="grid gap-3">
            <Button size="lg" onClick={() => void start()} disabled={starting}>
              {starting ? <LoaderIcon className="animate-spin" /> : <GithubIcon />}
              Continue with GitHub
            </Button>
            {showToken ? (
              tokenForm
            ) : (
              <Button
                variant="link"
                size="sm"
                className="text-muted-foreground"
                onClick={() => setShowToken(true)}
              >
                Use an API or GitLab token
              </Button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
