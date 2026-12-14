import { ApiError, createAccountClient, createClient } from "@af/client/browser";
import { LoaderIcon } from "lucide-react";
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

/** GitLab's tanuki, in one colour; lucide no longer ships brand icons. */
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

/**
 * Signing in: straight to the company identity provider or GitLab when the factory
 * has one, else a token (the factory's own, or a GitLab access token).
 */
export function SignIn({
  onToken,
  notice,
}: {
  onToken: (token: string) => void;
  notice?: string | null;
}) {
  const [error, setError] = useState<string | null>(null);
  const [token, setToken] = useState("");
  const [checking, setChecking] = useState(false);
  const [showToken, setShowToken] = useState(() => window.location.hash === "#token");
  const [target, setTarget] = useState<RedirectTarget | null>(null);
  const [redirecting, setRedirecting] = useState(false);
  const [looked, setLooked] = useState(false);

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
      if (cancelled) return;
      setLooked(true);
      if (!found) return;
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

        {target ? (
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
        ) : looked ? (
          tokenForm
        ) : (
          <LoaderIcon className="mx-auto animate-spin text-muted-foreground" />
        )}
      </div>
    </div>
  );
}
