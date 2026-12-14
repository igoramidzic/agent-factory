/** A comma-separated list of people (usernames or email addresses), lower case. */
export function parseAllowList(raw: string): Set<string> {
  return new Set(
    raw
      .split(",")
      .map((entry) => entry.trim().replace(/^@/, "").toLowerCase())
      .filter(Boolean),
  );
}
