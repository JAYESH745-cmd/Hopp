import type { UnifiedMessage } from "@contextbridge/shared-types";

export interface HandoffMarker { handoffId: string; coveredThroughSequence: number }
const markerPattern = /contextbridge:handoff=([a-zA-Z0-9_-]+);through=(\d+)/;

export function readHandoffMarker(content: string): HandoffMarker | undefined {
  const match = markerPattern.exec(content);
  return match ? { handoffId: match[1]!, coveredThroughSequence: Number(match[2]) } : undefined;
}

export function hasKnownHandoff(content: string, knownHandoffIds: ReadonlySet<string>): boolean {
  const marker = readHandoffMarker(content);
  return Boolean(marker && knownHandoffIds.has(marker.handoffId));
}

/** Longest exact role+content overlap. Requiring 2 messages avoids deleting legitimate repeated prompts. */
export function overlapLength(existing: UnifiedMessage[], incoming: UnifiedMessage[]): number {
  const max = Math.min(existing.length, incoming.length);
  for (let size = max; size >= 2; size -= 1) {
    const existingSlice = existing.slice(-size);
    const incomingSlice = incoming.slice(0, size);
    if (existingSlice.every((message, index) => {
      const candidate = incomingSlice[index]!;
      return message.role === candidate.role && message.contentHash === candidate.contentHash;
    })) return size;
  }
  return 0;
}
