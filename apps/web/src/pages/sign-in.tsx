import { ApiError, createAccountClient, createClient } from "@af/client/browser";
import type { OidcConfig, OidcLoginRequest } from "@af/core/api-contract";
import { LoaderIcon } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { GitlabIcon } from "@/components/gitlab-icon";
import { BrandMark } from "@/components/layout/brand-mark";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { errorMessage } from "@/lib/format";
import {
  gitlabTarget,
  PopupBlockedError,
  ProviderRefusedError,
  redirectCallback,
  requestCodeAtRoot,
  requestSilentCodeAtRoot,
  startRedirectSignIn,
  takeConnectionCallback,
  type RedirectProvider,
} from "@/lib/redirect-sign-in";
import { API_BASE_URL } from "@/lib/session";

const account = createAccountClient({ baseUrl: API_BASE_URL });

/** The return from the provider is handled once, however often the page renders. */
let callbackTaken = false;

interface RedirectTarget extends OidcConfig {
  provider: RedirectProvider;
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
    return { provider: "gitlab", ...gitlabTarget(await account.gitlabOAuthConfig()) };
  } catch {
    return null;
  }
}

/** Why the provider's window gave no code. */
function windowProblem(error: unknown): string {
  if (error instanceof PopupBlockedError) return "Allow popups for this site, then sign in again.";
  if (error instanceof ProviderRefusedError) return `Sign-in did not complete: ${error.reason}`;
  return "Sign-in did not complete. Try again.";
}

/**
 * Signing in: straight to the company identity provider or GitLab when the factory
 * has one, else a token (the factory's own, or a GitLab access token).
 */
export function SignIn({
  onToken,
  notice,
  left = false,
}: {
  onToken: (token: string) => void;
  notice?: string | null;
  /** They just signed out, so nothing signs them in again before they ask for it. */
  left?: boolean;
}) {
  const [error, setError] = useState<string | null>(null);
  const [token, setToken] = useState("");
  const [checking, setChecking] = useState(false);
  const [showToken, setShowToken] = useState(() => window.location.hash === "#token");
  const [target, setTarget] = useState<RedirectTarget | null>(null);
  const [redirecting, setRedirecting] = useState(false);
  const [looked, setLooked] = useState(false);

  /** Trades the provider's code for a token of this factory's. */
  const exchange = useCallback(
    async (provider: RedirectProvider, code: OidcLoginRequest) => {
      setChecking(true);
      try {
        const { token: apiToken } =
          provider === "oidc"
            ? await account.oidcLogin(code)
            : await account.gitlabOAuthLogin(code);
        await createClient({ baseUrl: API_BASE_URL, token: apiToken }).me();
        onToken(apiToken);
      } catch (cause) {
        setError(errorMessage(cause));
      } finally {
        setChecking(false);
      }
    },
    [onToken],
  );

  /** Ends a window or frame of the provider's with this page. */
  const page = useRef<AbortController>(null);

  /**
   * Signs in through the redirect URI of the site around this app, without leaving the page.
   * `silent`: with the session they already have at the provider. Without one, nothing shows
   * but the button, which opens the provider's own window.
   */
  const signInAtRoot = useCallback(
    async (to: RedirectTarget, uri: string, silent: boolean) => {
      const { origin } = new URL(uri);
      if (origin !== window.location.origin) {
        setError(`Open Boxes at ${origin} to sign in. The company sign-in does not work here.`);
        return;
      }
      const { signal } = page.current!;
      setRedirecting(true);
      setError(null);
      try {
        const request = silent ? requestSilentCodeAtRoot : requestCodeAtRoot;
        const code = await request(uri, () => Promise.resolve(to), signal);
        await exchange(to.provider, code);
      } catch (cause) {
        if (!signal.aborted && !silent) setError(windowProblem(cause));
      } finally {
        if (!signal.aborted) setRedirecting(false);
      }
    },
    [exchange],
  );

  const goToProvider = useCallback((to: RedirectTarget) => {
    setRedirecting(true);
    setError(null);
    startRedirectSignIn(to.provider, to).catch((cause: unknown) => {
      setRedirecting(false);
      setError(errorMessage(cause));
    });
  }, []);

  // A factory with a sign-in provider sends the person straight there, as company
  // apps do, unless they are just back from it, signed out or asked for the token box
  // with #token. Others keep this page as it was.
  useEffect(() => {
    const controller = new AbortController();
    page.current = controller;
    void findRedirectTarget().then((found) => {
      if (controller.signal.aborted) return;
      setLooked(true);
      if (!found) return;
      setTarget(found);
      if (redirectCallback || left || window.location.hash === "#token") return;
      if (found.redirectUri) void signInAtRoot(found, found.redirectUri, true);
      else goToProvider(found);
    });
    return () => controller.abort();
  }, [left, goToProvider, signInAtRoot]);

  // Back from the provider.
  useEffect(() => {
    if (!redirectCallback || callbackTaken) return;
    callbackTaken = true;
    if ("error" in redirectCallback) {
      setError(redirectCallback.error);
      return;
    }
    if (!("code" in redirectCallback)) {
      const connection = takeConnectionCallback();
      if (connection)
        setError(
          connection.to === "analyst"
            ? "Sign in to Boxes first, then connect Codebase Analyst from Account."
            : "Sign in to Boxes first, then connect GitLab in Settings → Plugins.",
        );
      return;
    }
    const { provider, ...callback } = redirectCallback;
    void exchange(provider, callback);
  }, [exchange]);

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
        placeholder={target?.provider === "oidc" ? "API token" : "API token or GitLab access token"}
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
          <h1 className="text-xl font-semibold tracking-tight">Boxes</h1>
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

        {target ? (
          <div className="grid gap-3">
            <Button
              size="lg"
              onClick={() =>
                target.redirectUri
                  ? void signInAtRoot(target, target.redirectUri, false)
                  : goToProvider(target)
              }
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
                {target.provider === "oidc" ? "Use an API token" : "Use an API or GitLab token"}
              </Button>
            )}
          </div>
        ) : looked ? (
          tokenForm
        ) : (
          <LoaderIcon className="mx-auto animate-spin text-muted-foreground" />
        )}
      </div>
    </div>
  );
}
