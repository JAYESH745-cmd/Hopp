import type { UnifiedMessage } from "@contextbridge/shared-types";

export function Message({ message }: { message: UnifiedMessage }) {
  return <article className={`message ${message.role}`}>
    <div className="message-meta">{message.role} · {message.provider} · #{message.sequence}</div>
    <pre>{message.content}</pre>
  </article>;
}
