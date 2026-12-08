import type { UnifiedMessage } from "@contextbridge/shared-types";
import { hasKnownHandoff, overlapLength } from "./deduplicate";
import type { MergeResult } from "./types";

export function mergeMessages(existing: UnifiedMessage[], incoming: UnifiedMessage[], knownHandoffIds: ReadonlySet<string> = new Set()): MergeResult {
  const orderedExisting = [...existing].sort((a, b) => a.sequence - b.sequence);
  const orderedIncoming = [...incoming].sort((a, b) => a.sequence - b.sequence);
  const skipped: MergeResult["skipped"] = [];
  const conflicts: UnifiedMessage[] = [];
  const cleanIncoming = orderedIncoming.filter((message) => {
    if (hasKnownHandoff(message.content, knownHandoffIds)) {
      skipped.push({ message, reason: "handoff" });
      return false;
    }
    const sameExternal = message.externalMessageId && orderedExisting.find((entry) =>
      entry.provider === message.provider && entry.externalMessageId === message.externalMessageId);
    if (sameExternal && (sameExternal.contentHash !== message.contentHash || sameExternal.role !== message.role)) {
      conflicts.push(message);
      return false;
    }
    if (sameExternal) {
      skipped.push({ message, reason: "external-id" });
      return false;
    }
    return true;
  });
  const overlap = overlapLength(orderedExisting, cleanIncoming);
  cleanIncoming.slice(0, overlap).forEach((message) => skipped.push({ message, reason: "overlap" }));
  const candidates = cleanIncoming.slice(overlap);
  const existingIds = new Set(orderedExisting.map((message) => message.id));
  conflicts.push(...candidates.filter((message) => existingIds.has(message.id)));
  const added = candidates.filter((message) => !existingIds.has(message.id)).map((message, index) => ({
    ...message,
    sequence: (orderedExisting.at(-1)?.sequence ?? 0) + index + 1,
  }));
  return { added, skipped, conflicts };
}
