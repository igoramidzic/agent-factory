/**
 * What an error is and where it came from, for a log. Its words are left out, because they can be a
 * provider's and quote what it was sent.
 */
export function traceOf(error: unknown): Record<string, unknown> {
  if (error === undefined) return {};
  if (!(error instanceof Error)) return { error: typeof error };
  const { name, message, stack = "", cause } = error;
  const { code } = error as { code?: unknown };
  const at = stack.slice(stack.indexOf(message) + message.length).match(/(?<=^ +at ).+/gm);
  return {
    error: name,
    ...(typeof code === "string" && { code }),
    ...(at && { at: at.slice(0, 3) }),
    ...(cause !== undefined && { cause: traceOf(cause) }),
  };
}
