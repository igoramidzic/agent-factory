import { BellIcon, BellOffIcon } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { notifyPermission, readNotifyPref, writeNotifyPref } from "@/lib/notify";

/** Turns browser notifications for one's own tasks on and off, and says why when it can't. */
export function NotificationsMenu() {
  const [permission, setPermission] = useState(notifyPermission);
  const [pref, setPref] = useState(readNotifyPref);
  const on = permission === "granted" && pref;

  const turnOn = async () => {
    const result = permission === "granted" ? "granted" : await Notification.requestPermission();
    setPermission(result);
    writeNotifyPref(result === "granted");
    setPref(result === "granted");
  };
  const turnOff = () => {
    writeNotifyPref(false);
    setPref(false);
  };

  const note =
    permission === "unsupported"
      ? "This browser can't show notifications. While this tab is in view, a note in its corner still tells you when a task of yours finishes or needs you."
      : permission === "denied"
        ? "Notifications are blocked for this site. Allow them in your browser's site settings, then turn them on here."
        : on
          ? "You'll be told when a task of yours finishes, fails or needs your answer, even with this tab in the background."
          : "Get a notification when a task of yours finishes, fails or needs your answer, even with this tab in the background.";

  return (
    <DropdownMenu
      // The person may have changed it in the browser's settings since.
      onOpenChange={(open) => open && setPermission(notifyPermission())}
    >
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={on ? "Notifications on" : "Notifications off"}
          className="text-muted-foreground"
        >
          {on ? <BellIcon /> : <BellOffIcon />}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-64">
        <DropdownMenuLabel className="grid gap-1">
          <span className="font-medium text-foreground">Notifications {on ? "on" : "off"}</span>
          <span className="font-normal">{note}</span>
        </DropdownMenuLabel>
        {(permission === "default" || permission === "granted") && (
          <>
            <DropdownMenuSeparator />
            {on ? (
              <DropdownMenuItem onSelect={turnOff}>
                <BellOffIcon /> Turn off
              </DropdownMenuItem>
            ) : (
              <DropdownMenuItem onSelect={() => void turnOn()}>
                <BellIcon /> Turn on
              </DropdownMenuItem>
            )}
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
