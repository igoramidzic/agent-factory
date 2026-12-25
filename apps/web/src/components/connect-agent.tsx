import { API_PREFIX, ROUTES, type IssuedMcpToken } from "@af/core/api-contract";
import { useQuery } from "@tanstack/react-query";
import { CopyIcon, EyeIcon, EyeOffIcon } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { errorMessage } from "@/lib/format";
import { API_BASE_URL, useSession } from "@/lib/session";

function Copy({ label, value }: { label: string; value: string }) {
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      toast.success("Copied");
    } catch {
      toast.error("Clipboard unavailable. Select and copy the text instead.");
    }
  };
  return (
    <Button variant="outline" size="sm" onClick={() => void copy()}>
      <CopyIcon />
      {label}
    </Button>
  );
}

function Tokens({
  issued,
  setIssued,
}: {
  issued?: IssuedMcpToken;
  setIssued: (value?: IssuedMcpToken) => void;
}) {
  const { account, user } = useSession();
  const tokens = useQuery({
    queryKey: ["mcp-tokens", user.id],
    queryFn: () => account.listMcpTokens(),
  });
  const [name, setName] = useState("");
  const [showToken, setShowToken] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const change = async (revokeId?: string) => {
    setBusy(true);
    setError("");
    try {
      if (revokeId) {
        await account.revokeMcpToken(revokeId);
        if (issued?.id === revokeId) setIssued(undefined);
      } else {
        setShowToken(false);
        setIssued(await account.createMcpToken(name.trim()));
        setName("");
      }
      await tokens.refetch();
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <div className="grid gap-2">
        {issued ? (
          <>
            <Label htmlFor="mcp-token">
              Copy your token now. It disappears when you close this window.
            </Label>
            <div className="flex items-center gap-2">
              <Input
                id="mcp-token"
                type={showToken ? "text" : "password"}
                className="font-mono"
                readOnly
                value={issued.token}
                onFocus={(e) => e.currentTarget.select()}
              />
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={showToken ? "Hide token" : "Show token"}
                onClick={() => setShowToken(!showToken)}
              >
                {showToken ? <EyeOffIcon /> : <EyeIcon />}
              </Button>
              <Copy label="Copy token" value={issued.token} />
            </div>
          </>
        ) : (
          <form
            className="grid gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              void change();
            }}
          >
            <Label htmlFor="mcp-name">Token name</Label>
            <div className="flex items-center gap-2">
              <Input
                id="mcp-name"
                placeholder="e.g. Work laptop"
                value={name}
                onChange={(event) => setName(event.target.value)}
                required
                maxLength={80}
              />
              <Button type="submit" disabled={!name.trim() || busy}>
                Create token
              </Button>
            </div>
            <p className="text-muted-foreground">
              Tokens expire in 30 days and stay active after sign-out.
            </p>
          </form>
        )}
        {error && (
          <p role="alert" className="text-destructive">
            {error}
          </p>
        )}
      </div>
      <section className="grid grid-cols-1 gap-2 border-t pt-3">
        <h3 className="font-medium">Active MCP tokens</h3>
        {tokens.isPending ? (
          <p>Loading tokens…</p>
        ) : tokens.isError ? (
          <div role="alert">
            Could not load tokens.{" "}
            <Button size="xs" variant="outline" onClick={() => void tokens.refetch()}>
              Retry
            </Button>
          </div>
        ) : tokens.data.length === 0 ? (
          <p className="text-muted-foreground">No active tokens.</p>
        ) : (
          tokens.data.map((token) => (
            <div key={token.id} className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <p className="truncate" title={token.name}>
                  {token.name}
                </p>
                <p className="text-muted-foreground">
                  {token.lastUsedAt
                    ? "Last used " + new Date(token.lastUsedAt).toLocaleDateString()
                    : "Unused"}{" "}
                  · Expires {new Date(token.expiresAt).toLocaleDateString()}
                </p>
              </div>
              <Button
                variant="ghost"
                size="sm"
                disabled={busy}
                aria-label={"Revoke " + token.name}
                onClick={() => void change(token.id)}
              >
                Revoke
              </Button>
            </div>
          ))
        )}
      </section>
    </>
  );
}

export function ConnectAgent({
  onClose,
  restoreFocus,
}: {
  onClose: () => void;
  restoreFocus: () => void;
}) {
  const { signOut } = useSession();
  // Keep the one-time credential out of caches. Closing the dialog forgets it.
  const [issued, setIssued] = useState<IssuedMcpToken>();
  const url = window.location.origin + API_BASE_URL + API_PREFIX + ROUTES.mcp;
  const target = "codi-boxes '" + url.replaceAll("'", "'\\''") + "'";
  const header = signOut ? ' --header "Authorization: Bearer $AF_MCP_TOKEN"' : "";
  const command = "agy mcp add --type http" + header + " " + target;
  const setup = signOut
    ? `(printf 'MCP token: ' && read -rs AF_MCP_TOKEN && echo && test -n "$AF_MCP_TOKEN" && ${command})`
    : command;
  const config = (token = "<MCP_TOKEN>") =>
    JSON.stringify(
      {
        mcpServers: {
          "codi-boxes": {
            serverUrl: url,
            ...(signOut && { headers: { Authorization: `Bearer ${token}` } }),
          },
        },
      },
      null,
      2,
    );
  const codeClass =
    "bg-muted p-3 font-mono text-xs leading-relaxed whitespace-pre-wrap wrap-anywhere select-all";
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          restoreFocus();
        }}
        className="sm:max-w-xl sm:p-5"
      >
        <DialogHeader className="gap-2">
          <DialogTitle>Connect Antigravity</DialogTitle>
          <DialogDescription>
            Antigravity can list your repositories, read your tasks and start work that can push
            code and open or update merge requests.
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="sm:-mx-5 sm:px-5">
          <Tabs defaultValue="command">
            <TabsList className="w-full" aria-label="Antigravity setup">
              <TabsTrigger value="command">Command</TabsTrigger>
              <TabsTrigger value="json">mcp_config.json</TabsTrigger>
            </TabsList>
            <TabsContent value="command" className="space-y-2">
              <p>
                Run this command in Bash or Zsh.{" "}
                {signOut
                  ? "Paste the token from below when prompted. AGY saves it in your user settings."
                  : "Local access needs no token. Keep this service on your machine."}
              </p>
              <pre className={codeClass}>{setup}</pre>
              <Copy label="Copy command" value={setup} />
            </TabsContent>
            <TabsContent value="json" className="space-y-2">
              <p>
                Add this to <code className="wrap-anywhere">~/.gemini/config/mcp_config.json</code>.
                If you already have <code>mcpServers</code>, merge only the <code>codi-boxes</code>{" "}
                entry.
              </p>
              <pre className={codeClass}>{config()}</pre>
              {signOut && (
                <p className="text-muted-foreground">
                  {issued
                    ? "Copy includes your token. Keep the file private."
                    : "Create a token below to include it when copying, or replace <MCP_TOKEN> yourself."}
                </p>
              )}
              <Copy
                label={
                  issued ? "Copy JSON with token" : signOut ? "Copy JSON template" : "Copy JSON"
                }
                value={config(issued?.token)}
              />
            </TabsContent>
          </Tabs>
          {signOut && <Tokens issued={issued} setIssued={setIssued} />}
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}
