import type { SourceProvider } from "./conversation-source";

export const attachmentHosts: Record<SourceProvider, string[]> = {
  chatgpt: ["*.oaiusercontent.com"],
  claude: ["*.claude.ai", "*.anthropic.com"],
  gemini: ["*.googleusercontent.com"],
  deepseek: ["*.deepseek.com"],
  perplexity: ["*.perplexity.ai", "ppl-ai-file-upload.s3.amazonaws.com", "ppl-ai-file-upload.s3.us-west-2.amazonaws.com", "ppl-ai-code-interpreter-files.s3.amazonaws.com"],
};
