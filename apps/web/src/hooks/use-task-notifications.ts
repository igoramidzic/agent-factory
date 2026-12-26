import type { TaskDto } from "@af/core/api-contract";
import { useEffect, useRef, useState } from "react";
import { useMatch, useNavigate } from "react-router";
import { toast } from "sonner";
import { useRecentTasks } from "@/hooks/use-tasks";
import {
  notificationTag,
  notifyEnabled,
  statusSnapshot,
  taskAlerts,
  unreadTaskIds,
  type TaskAlert,
} from "@/lib/notify";

/** Only for a failure. Being done is quiet: the sidebar marks the chat unread. */
function showToast(alert: TaskAlert, open: () => void) {
  const options = {
    description: alert.body,
    duration: 5000,
    action: { label: "Open", onClick: open },
    // Stretch the native button's hit area across the toast, keeping one keyboard target.
    classNames: { actionButton: "after:absolute after:inset-0 after:cursor-pointer" },
  };
  toast.error(alert.title, options);
}

function showNotification(alert: TaskAlert, open: () => void) {
  try {
    const notification = new Notification(alert.title, {
      body: alert.body,
      tag: notificationTag(alert.id),
    });
    notification.onclick = () => {
      window.focus();
      open();
      notification.close();
    };
  } catch {
    // Some browsers (Android Chrome) only notify from a service worker; the toast still shows.
  }
}

/**
 * Watches the person's own tasks while the app is open and tells them when one is done or
 * failed: a browser notification (if they turned them on) when the window isn't in front,
 * and in a visible tab a toast for another task that failed. Returns whether there is
 * something they have not looked at yet. Mount once, in the shell.
 */
export function useTaskNotifications() {
  const onList = !!useMatch("/");
  const openTaskId = useMatch("/c/:id")?.params.id;
  const [unread, setUnread] = useState<ReadonlySet<string>>(() => new Set());
  const tasks = useRecentTasks();
  const navigate = useNavigate();
  const navigateRef = useRef(navigate);
  const previous = useRef<Map<string, TaskDto["status"]> | null>(null);

  useEffect(() => {
    navigateRef.current = navigate;
  }, [navigate]);

  useEffect(() => {
    const data = tasks;
    const alerts = data ? taskAlerts(previous.current, data) : [];
    if (data) previous.current = statusSnapshot(data);
    setUnread((ids) => unreadTaskIds(ids, alerts, onList, openTaskId));
    for (const alert of alerts) {
      const open = () => void navigateRef.current(`/c/${alert.id}`);
      if (
        alert.status !== "completed" &&
        alert.id !== openTaskId &&
        document.visibilityState === "visible"
      )
        showToast(alert, open);
      if (!document.hasFocus() && notifyEnabled()) showNotification(alert, open);
    }
  }, [tasks, onList, openTaskId]);

  return unread.size > 0;
}
