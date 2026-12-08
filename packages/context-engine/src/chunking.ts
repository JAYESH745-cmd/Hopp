/** A chunk retains the original source identity; offsets are UTF-16 offsets. */
export type SourceChunk = { id: string; role: "user" | "assistant"; sequence: number; content: string; chunkIndex: number; chunkCount: number; startOffset: number; endOffset: number; codeFragment: boolean };
export type ChunkInput = { id: string; role: "user" | "assistant"; sequence: number; content: string };

/** Prefer structural boundaries and never remove characters, even in oversized code. */
function splitPosition(text: string): number {
  const midpoint = Math.floor(text.length / 2);
  const min = Math.max(1, Math.floor(text.length * 0.2));
  const max = Math.min(text.length - 1, Math.ceil(text.length * 0.8));
  const candidates = [/(?:\n#{1,6} |\n\n)/g, /(?:[.!?][ \t]+|\n)/g, /\s+/g];
  const fences = [...text.matchAll(/```/g)].map((match) => match.index!);
  const inCode = (pos: number) => fences.filter((fence) => fence < pos).length % 2 === 1;
  for (const regex of candidates) {
    const positions = [...text.matchAll(regex)].map((match) => match.index! + match[0].length).filter((pos) => pos >= min && pos <= max && !inCode(pos));
    if (positions.length) return positions.sort((a, b) => Math.abs(a - midpoint) - Math.abs(b - midpoint))[0]!;
  }
  // A single code block or unbroken string can exceed the budget. Split it
  // losslessly; the original full block remains available for final rendering.
  let position = midpoint;
  if (position > 0 && /[\uD800-\uDBFF]/.test(text[position - 1]!) && /[\uDC00-\uDFFF]/.test(text[position]!)) position--;
  return Math.max(1, position);
}

export async function splitMessages(input: ChunkInput[], fits: (chunks: SourceChunk[]) => Promise<boolean>): Promise<SourceChunk[]> {
  const result: SourceChunk[] = [];
  for (const message of input) {
    const ranges: Array<{ start: number; end: number }> = [];
    async function split(start: number, end: number): Promise<void> {
      const content = message.content.slice(start, end);
      const piece: SourceChunk = { ...message, content, chunkIndex: 0, chunkCount: 1, startOffset: start, endOffset: end, codeFragment: false };
      if (await fits([piece])) { ranges.push({ start, end }); return; }
      if (content.length <= 1) throw new Error("Input budget is too small for a source fragment.");
      const boundary = start + splitPosition(content);
      await split(start, boundary); await split(boundary, end);
    }
    await split(0, message.content.length);
    const fences = [...message.content.matchAll(/```/g)].map((match) => match.index!);
    for (const [index, range] of ranges.entries()) {
      const insideFence = fences.filter((position) => position < range.start).length % 2 === 1 || fences.filter((position) => position < range.end).length % 2 === 1;
      result.push({ ...message, content: message.content.slice(range.start, range.end), chunkIndex: index, chunkCount: ranges.length, startOffset: range.start, endOffset: range.end, codeFragment: insideFence });
    }
  }
  return result;
}
