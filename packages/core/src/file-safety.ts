// Defense in depth for accidentally committed credentials. Service credentials
// stay inside provider adapters. Never attempt to summarize blocked files.
export const sensitive =
  /(?:-----BEGIN [\w ]*PRIVATE KEY-----|gh[pousr]_[\w-]{12,}|github_pat_|glpat-[\w-]+|AKIA[A-Z0-9]{16}|\bsk-[\w-]{16,}|\baf_(?:mcp_)?[\w-]{40,}|\bBearer\s+[\w.+/=-]{10,}|(?:https?|postgres(?:ql)?):\/\/[^/\s]+:[^/\s]+@|(?:token|api[_-]?key|password|secret|authorization)["']?\s*[:=]\s*(?:["'][^"'\n]{4,}|[\w+/=-]{8,}(?=\s*(?:$|[,;#]))))/im;
const hidden =
  /^(?:\.git|\.env(?:\..*)?|\.npmrc|\.netrc|\.ssh|\.aws|\.pypirc|\.docker|\.kube|credentials(?:\..*)?|secrets?(?:\..*)?|id_(?:rsa|dsa|ecdsa|ed25519)|.*\.(?:pem|key|p12|pfx|jks))$/i;
export function safePath(path: string) {
  const parts = path.split("/");
  return (
    path.length <= 480 &&
    parts.length <= 16 &&
    !sensitive.test(path) &&
    !/[\p{Cc}\p{Cf}\\:\x60]/u.test(path) &&
    parts.every((part) => part && part !== "." && part !== ".." && !hidden.test(part))
  );
}
