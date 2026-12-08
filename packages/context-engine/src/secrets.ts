/** Heuristic detection only. Review the entire preview before transferring sensitive data. */
const patterns = [
  /\bsk-[A-Za-z0-9_-]{20,}\b/g,
  /\b(?:ghp|github_pat)_[A-Za-z0-9_]{20,}\b/g,
  /\bAKIA[A-Z0-9]{16}\b/g,
  /\bBearer\s+[A-Za-z0-9._~-]{20,}/gi,
  /\b((?:password|passwd|api[_ -]?key|access[_ -]?token|secret)\s*[:=]\s*)(?:"[^"\n]+"|'[^'\n]+'|[^\s,;]+)/gi,
];

export function findPotentialSecrets(text: string): number {
  return patterns.reduce((count, pattern) => count + [...text.matchAll(pattern)].length, 0);
}

export function redactPotentialSecrets(text: string): string {
  return patterns.reduce((result, pattern) => result.replace(pattern, "[REDACTED POTENTIAL SECRET]"), text);
}
