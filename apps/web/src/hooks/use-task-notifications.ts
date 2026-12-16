import type { TaskDto } from "@af/core/api-contract";
import { useEffect, useRef, useState } from "react";
import { useMatch, useNavigate } from "react-router";
import { toast } from "sonner";
import { useRecentTasks } from "@/hooks/use-tasks";
import {
  countNeedsYou,
  notificationTag,
  notifyEnabled,
  statusSnapshot,
  taskAlerts,
  titleWithCount,
  unreadTaskIds,
  type TaskAlert,
} from "@/lib/notify";

/** The title the page was served with, before any count was put in front. */
const BASE_TITLE = typeof document === "undefined" ? "Agent Factory" : document.title;

/** How many of the person's own tasks wait on their answer. */
export function useNeedsYouCount(): number {
  const tasks = useRecentTasks();
  return countNeedsYou(tasks.data ?? []);
}

function showToast(alert: TaskAlert, open: () => void) {
  const options = {
    description: alert.body,
    duration: 5000,
    action: { label: "Open", onClick: open },
    // Stretch the native button's hit area across the toast, keeping one keyboard target.
    classNames: { actionButton: "after:absolute after:inset-0 after:cursor-pointer" },
  };
  if (alert.status === "failed") toast.error(alert.title, options);
  else if (alert.status === "awaiting_input") toast.warning(alert.title, options);
  else toast.success(alert.title, options);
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
 * Watches the person's own tasks while the app is open and tells them when one is done,
 * failed or needs their answer: a toast when the tab is in view, a browser notification
 * (if they turned them on) when the window isn't in front. Keeps the count of tasks that
 * need them in the page title. Mount once, in the shell.
 */
export function useTaskNotifications() {
  const onList = !!useMatch("/tasks");
  const openTaskId = useMatch("/tasks/:id")?.params.id;
  const [unread, setUnread] = useState<ReadonlySet<string>>(() => new Set());
  const tasks = useRecentTasks();
  const navigate = useNavigate();
  const navigateRef = useRef(navigate);
  const previous = useRef<Map<string, TaskDto["status"]> | null>(null);
  const needsYou = countNeedsYou(tasks.data ?? []);

  useEffect(() => {
    navigateRef.current = navigate;
  }, [navigate]);

  useEffect(() => {
    const data = tasks.data;
    const alerts = data ? taskAlerts(previous.current, data) : [];
    if (data) previous.current = statusSnapshot(data);
    setUnread((ids) => unreadTaskIds(ids, alerts, onList, openTaskId));
    for (const alert of alerts) {
      const open = () => void navigateRef.current(`/tasks/${alert.id}`);
      if (document.visibilityState === "visible") showToast(alert, open);
      if (!document.hasFocus() && notifyEnabled()) showNotification(alert, open);
    }
  }, [tasks.data, onList, openTaskId]);

  useEffect(() => {
    document.title = titleWithCount(BASE_TITLE, needsYou);
  }, [needsYou]);
  useEffect(
    () => () => {
      document.title = BASE_TITLE;
    },
    [],
  );

  return { needsYou, hasUnread: unread.size > 0 };
}
