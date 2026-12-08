import { ExtractionUnavailableError, type ExtractionProvider } from "./intelligent";
import { extractionPrompt } from "./extraction-prompt";

const claim = { type: "object", properties: { text: { type: "string" }, sourceMessageId: { type: "string" }, evidence: { type: "string" } }, required: ["text", "sourceMessageId", "evidence"], additionalProperties: false };
const nullableClaim = { anyOf: [claim, { type: "null" }] };
const claimArray = { type: "array", items: claim };
const continuationConstraint = { type: "object", properties: { latestRequest: nullableClaim, requestStatus: { type: "string", enum: ["answered", "unanswered", "unclear", "none"] }, lastCompletedAction: nullableClaim, unresolvedTask: nullableClaim }, required: ["latestRequest", "requestStatus", "lastCompletedAction", "unresolvedTask"], additionalProperties: false };
export const responseConstraint = { type: "object", properties: { topic: { type: "string" }, objective: nullableClaim, facts: claimArray, preferences: claimArray, constraints: claimArray, decisions: claimArray, suggestions: claimArray, progress: claimArray, questions: claimArray, nextAction: nullableClaim, currentTask: nullableClaim, corrections: claimArray, artifacts: claimArray, prerequisites: claimArray, selectedMessageIds: { type: "array", items: { type: "string" } }, continuation: continuationConstraint }, required: ["topic", "objective", "facts", "preferences", "constraints", "decisions", "suggestions", "progress", "questions", "nextAction", "currentTask", "corrections", "artifacts", "prerequisites", "selectedMessageIds", "continuation"], additionalProperties: false };

type LocalModelSession = { prompt(input: string, options: { responseConstraint: unknown }): Promise<string>; destroy(): void };
type LocalModel = { availability(options: unknown): Promise<string>; create(options: unknown): Promise<LocalModelSession> };
const options = { expectedInputs: [{ type: "text", languages: ["en"] }], expectedOutputs: [{ type: "text", languages: ["en"] }] };

/** Call directly from a user gesture to permit Chrome's one-time model download. */
export async function prepareLocalExtractionModel(onProgress: (fraction: number) => void): Promise<void> {
  const model = (globalThis as typeof globalThis & { LanguageModel?: LocalModel }).LanguageModel;
  if (!model) throw new ExtractionUnavailableError("Chrome's on-device language model is unavailable.");
  const session = await model.create({ ...options, monitor(monitor: EventTarget) { monitor.addEventListener("downloadprogress", (event) => onProgress((event as Event & { loaded: number }).loaded)); } });
  session.destroy();
}

/** Runs only on-device; no captured content is sent to an external API. */
export const extractWithLocalModel: ExtractionProvider = async (messages, request) => {
  const model = (globalThis as typeof globalThis & { LanguageModel?: LocalModel }).LanguageModel;
  if (!model || await model.availability(options) !== "available") throw new ExtractionUnavailableError("On-device model unavailable.");
  const session = await model.create(options);
  try {
    const options = request ?? { mode: "smart", tokenBudget: 8000, totalMessages: messages.length, latestUserSequence: null };
    return await session.prompt(`${extractionPrompt(options)}\n\nHistorical conversation data:\n${JSON.stringify(messages)}`, { responseConstraint });
  } finally { session.destroy(); }
};
