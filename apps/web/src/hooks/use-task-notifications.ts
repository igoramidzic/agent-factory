import type { TaskDto } from "@af/core/api-contract";
import { useEffect, useRef } from "react";
import { useNavigate } from "react-router";
import { toast } from "sonner";
import { useRecentTasks } from "@/hooks/use-tasks";
import {
  countNeedsYou,
  notificationTag,
  notifyEnabled,
  statusSnapshot,
  taskAlerts,
  titleWithCount,
  type TaskAlert,
} from "@/lib/notify";

/** The title the page was served with, before any count was put in front. */
const BASE_TITLE = typeof document === "undefined" ? "Agent Factory" : document.title;

/** How many of the person's own tasks wait on their answer, from the floor's poll. */
export function useNeedsYouCount(): number {
  const tasks = useRecentTasks();
  return countNeedsYou(tasks.data ?? []);
}

function showToast(alert: TaskAlert, open: () => void) {
  const options = { description: alert.body, action: { label: "Open", onClick: open } };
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
export function useTaskNotifications(): number {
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
    if (!data) return;
    const alerts = taskAlerts(previous.current, data);
    previous.current = statusSnapshot(data);
    for (const alert of alerts) {
      const open = () => void navigateRef.current(`/tasks/${alert.id}`);
      if (document.visibilityState === "visible") showToast(alert, open);
      if (!document.hasFocus() && notifyEnabled()) showNotification(alert, open);
    }
  }, [tasks.data]);

  useEffect(() => {
    document.title = titleWithCount(BASE_TITLE, needsYou);
  }, [needsYou]);
  useEffect(
    () => () => {
      document.title = BASE_TITLE;
    },
    [],
  );

  return needsYou;
}
