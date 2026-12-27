import { useEffect } from "react";
import { Button } from "@/components/ui/button";
import { BASE } from "@/lib/api";

/** One step up from here. */
export const chatsAddress = BASE.replace(/[^/]*$/, "") || "/";

/** The chats have the sign-in. What it leaves in the browser does here too. */
export function SignInPage() {
  useEffect(() => {
    document.title = "Sign in · Agent Factory admin";
  }, []);
  return (
    <main className="grid min-h-dvh place-content-center justify-items-start gap-4 p-6">
      <div className="grid gap-1.5">
        <h1 className="text-xl font-semibold tracking-tight">Sign in first</h1>
        <p className="max-w-md leading-relaxed text-muted-foreground">
          The admin app uses the sign-in of the chats. Sign in there, then come back to this
          address.
        </p>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button asChild>
          <a href={chatsAddress}>Go to the chats</a>
        </Button>
        <Button variant="outline" onClick={() => window.location.reload()}>
          I am signed in
        </Button>
      </div>
    </main>
  );
}
