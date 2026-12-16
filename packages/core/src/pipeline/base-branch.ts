/** A name for a clear instruction, null to ask, undefined for no instruction. */
export function requestedBaseBranch(text: string): string | null | undefined {
  const instructions = [
    /\bbranch(?:ing)?\s+(?:off(?:\s+of)?|from)\s+/gi,
    /\b(?:start|work|build)\s+(?:from|on top of)\s+(?=(?:the\s+)?branch\s+|[`'"]|[\w.-]+\/)/gi,
    /\bbase\s+(?:this|it|the change|the work|the pr)\s+off(?:\s+of)?\s+/gi,
    /\b(?:pr|mr|pull request|merge request)\s+(?:against|into|targeting)\s+/gi,
    /\bbase\s+(?:this|it|the change|the work|the pr)\s+on\s+(?=(?:the\s+)?branch\s+|[`'"]|[\w.-]+\/)/gi,
    /\bbase branch\s*[:=]\s*/gi,
  ];
  const unclear =
    /^(?:that|this|my|our|your|its|it|another|current|existing|same|pr|mr|pull|merge)$/i;
  let branch: string | undefined;
  for (const instruction of instructions) {
    for (const match of text.matchAll(instruction)) {
      if (/\b(?:not|never|don['’]t)\s+$/i.test(text.slice(0, match.index))) return null;
      const rest = text
        .slice(match.index + match[0].length)
        .replace(/^(?:the\s+)?(?:branch\s+)?/i, "");
      const token = /^(?:[`'"]([^`'"\s]+)[`'"]|([^\s,;!?]+))/.exec(rest);
      if (!token || /^\s+(?:or|instead of)\s/i.test(rest.slice(token[0].length))) return null;
      const name = token[1] ?? token[2]?.replace(/\.$/, "");
      if (!name || (!token[1] && unclear.test(name))) return null;
      if (/^feature\s+branch\b/i.test(rest)) return null;
      const candidate = name.replace(/^(?:refs\/heads\/|origin\/)/, "");
      if (branch && branch !== candidate) return null;
      branch = candidate;
    }
  }
  return branch;
}

export function isBranchName(name: string): boolean {
  return (
    /^[\p{L}\p{N}_][\p{L}\p{N}_./+-]*$/u.test(name) && !name.includes("..") && !name.endsWith("/")
  );
}
