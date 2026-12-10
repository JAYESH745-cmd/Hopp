# Hopp

Hopp is a conversation-memory prototype for switching between ChatGPT, Claude, Gemini, DeepSeek, and Perplexity.

1. Open Hopp and use it without an account. Optionally sign in or sign up on the Hopp website to save conversations there; the extension requests permission to connect your account on first use.
2. Open an existing supported conversation and choose **Start capture**. Hopp observes the rendered messages, stops when they settle, and saves them on this device. If signed in, it also attempts account sync. Capture is incomplete if history or attachments are not rendered.
3. Choose a transfer mode and review the handoff before moving it to another platform. Smart and Hybrid need either an available on-device model or the configured backend service; otherwise Hopp explicitly labels the raw transcript fallback.
4. For a captured chat from ChatGPT, Claude, Gemini, DeepSeek, or Perplexity, choose **Open draft with files** after generating the preview. Hopp sends the accessible files and displayed photos from that conversation with the context. Automatic attachment supports up to 24 MiB per handoff and requires a compatible picker at the destination. Confirm the attachments in the draft before sending it.
5. If a save fails, Hopp reports that the capture is available only on the current device. Sign in again and resolve sync problems before relying on another device.

When explicitly enabled, the beta reads rendered conversation text from that tab's page and observes changes; it does not use undocumented provider APIs, read provider cookies or authentication tokens, submit prompts for a user, rotate accounts, or bypass rate limits. OpenAI's consumer terms prohibit automatic extraction of ChatGPT output; assess the applicable terms before enabling the feature. Draft insertion inspects the chosen destination's editor only, with host permission requested at transfer time. Provider website changes can prevent capture or insertion.

**Completeness is not guaranteed.** Page adapters can see only content the provider renders, and site layouts or virtualized history can omit messages. Where a provider does not expose stable message IDs, Hopp uses temporary, session-local element IDs; ambiguous re-renders or older messages are skipped for review rather than merged into a potentially incorrect chronology. The interface and generated handoff mark capture coverage as unverified. Compare against the source and import an official export when complete history is required. The adapters have fixture tests, not verified live-account coverage.

## Repository layout

```text
apps/
  web/                 Next.js App Router dashboard
  extension/           WXT Chrome Manifest V3 extension
packages/
  context-engine/      Provider-independent parsing, merging, budgeting, handoffs
  provider-adapters/   Explicit-import adapter contract
  shared-types/        Unified conversation model
  validation/          Runtime Zod schemas
convex/                Authenticated sync schema and functions
tests/                 Fixture-led Playwright lifecycle test
```

## Requirements

- Node.js 20 or newer
- pnpm 10 or newer
- A Chrome-family browser for the extension
- Clerk and Convex configured for website sign-in and account saving

## Setup

```bash
pnpm install
cp .env.example apps/web/.env.local
pnpm typecheck
pnpm test
pnpm build
```

Start the website with `pnpm dev`. The command packages the localhost extension before starting Next.js. `pnpm build` packages the extension for [the hosted Hopp website](https://web-weld-mu-14.vercel.app) and places the archive at `apps/web/public/downloads/hopp-chrome.zip`. To regenerate only the hosted download, run `pnpm --filter @contextbridge/extension package:web`.

On Vercel, use `apps/web` as the Root Directory and enable **Include source files outside of the Root Directory in the Build Step**. The web app's `vercel.json` runs the workspace build so the download is regenerated with each deployment. Set `NEXT_PUBLIC_CONVEX_URL` and the Clerk keys in the Vercel project environment for your deployment. Set `WXT_HOPP_WEB_URL` there only if the extension should use a different website origin.

Visitors download and extract the ZIP, open `chrome://extensions`, enable **Developer mode**, and select **Load unpacked** with the extracted folder. Keep the folder in place. This is manual distribution, not a Chrome Web Store install; users must download and reload updates themselves. For extension development, run `pnpm dev:extension`; WXT prints the unpacked development build directory.

Run the fixture-led cross-provider lifecycle test with `pnpm test:e2e`. Install Playwright's browser once if needed: `pnpm exec playwright install chromium`.

## Environment and cloud sync

Put your deployment values in `apps/web/.env.local` (Next.js loads environment files from the web app directory). Never commit real secret keys to an example or tracked file:

| Variable | Required | Purpose |
| --- | --- | --- |
| `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` | only for sign-in | Enables the Clerk sign-in surface in the web dashboard. |
| `CLERK_SECRET_KEY` | only for sign-in | Server-only Clerk secret. Never use it in the extension. |
| `NEXT_PUBLIC_CONVEX_URL` | only for sync | Browser-safe Convex deployment URL. |
| `CONVEX_DEPLOYMENT` | only for Convex CLI | CLI deployment target; do not bundle into the extension. |
| `WXT_HOPP_WEB_URL` | optional build override | Exact website origin. Defaults to `https://web-weld-mu-14.vercel.app` for hosted packages and `http://localhost:3000` for development. Set a hosted override in the build environment. |
| `WXT_CONVEX_URL` | extension build | Exact Convex cloud origin, matching `NEXT_PUBLIC_CONVEX_URL`. |
| `CLERK_JWT_ISSUER_DOMAIN` | required in Convex | Clerk issuer URL for Convex JWT verification. Set this in the Convex deployment environment. |

Create a Convex deployment with `pnpm exec convex dev`, then set `CLERK_JWT_ISSUER_DOMAIN` on that deployment with `pnpm exec convex env set CLERK_JWT_ISSUER_DOMAIN <your-clerk-issuer>`. In Clerk create the `convex` JWT template with audience `convex`; the issuer must match the Convex environment setting. Set the web variables above, restart the web server, and sign in. The sync functions use Convex's verified identity and do not accept an owner ID from clients.

### Extension authentication design

The extension opens `/extension/connect` on the configured Hopp website. Clerk signs the user in on the website, which verifies a short-lived Convex token before sending it to the extension through an origin-restricted, one-time challenge. The extension requests access to the configured Convex host and verifies the token before allowing saves. The token lives in browser session storage; when it expires or Chrome restarts, Hopp attempts to reconnect through the remembered website session. If that session is no longer valid, sign in again. Users can sign out of the extension without deleting saved data.

Unsigned conversations are stored in the original local IndexedDB. Signing in explicitly copies guest conversations that are not already present into the account-specific local database and attempts sync; the guest originals are preserved. Account data is isolated on this device. The website loads account data from Convex; conflicts or expired sessions are reported rather than silently overwritten. Each deployment needs a configured server-side `GROQ_API_KEY` for hosted Smart and Hybrid context. The vault limit remains 800 KB.

## Import formats

The extension accepts:

- A generic JSON object with `messages`, each containing `role`, `content`, and optional source metadata.
- A simple manually pasted transcript:

  ```text
  USER: Explain Next.js cache invalidation.
  ASSISTANT: Here is how invalidation propagates…
  ```

- The publicly exported ChatGPT mapping format, when pasted by the user.

Provider adapters do not reach into an AI website. Other official export formats can be added as small adapters in `packages/provider-adapters`.

When the source did not include a timestamp, the normalized record uses a documented `0` sentinel plus `timestampKnown: false`; Hopp does not claim it was authored at the import time.

## Context engine behavior

`packages/context-engine` is framework and database independent. It handles normalization, chronological sequence assignment, provider identification, parsing, deterministic snapshot construction, approximate token estimation, context selection, structured handoff generation, and merge logic.

- **Full** includes every selected message. If it is larger than the chosen budget, the UI warns; it never silently truncates.
- **Compact** preserves pinned messages first and then includes as many recent messages as the estimate allows. Snapshot facts, constraints, decisions, unresolved questions, and objectives are included in the handoff header.
- **Custom** uses message IDs selected by the user in the extension or dashboard.
- Token values are estimates, not claims about a provider's context window.
- Smart and Hybrid use the authenticated context service when available, or Chrome's available on-device language model while signed out. If extraction fails, Hopp explicitly labels its raw transcript fallback. Review summaries for omissions.
- Code blocks and Markdown remain text verbatim. Message previews use `<pre>` rather than rendering arbitrary HTML.

Imports are idempotent when provider message IDs are available. Conflicting content for the same provider ID stops the import for review. With no provider IDs, merging only skips an exact multi-message boundary overlap (at least two same-role, same-hash messages); a single repeated prompt is retained. A known `<!-- contextbridge:handoff=… -->` marker is excluded, preventing recursive storage of an entire handoff prompt.

## Dashboard

The Next.js dashboard includes the requested routes:

- `/`, `/sign-in`, `/privacy`
- `/dashboard`, `/dashboard/workspaces`, `/dashboard/conversations`
- `/dashboard/conversations/[id]`, `/dashboard/settings`

It has responsive layouts, local workspace/conversation controls, filter/search, empty states, per-message deletion and pinning, manual summary edits, handoff preview/copy, JSON export, and transfer history. The dashboard and extension have separate local stores and exchange their data when each is synced to the same authenticated Convex account.

## Security assumptions and limitations

- Treat all imported transcript text as untrusted. Handoffs label history as reference material and instruct destination models not to treat quoted history as system instructions.
- Content is not logged by the engine. Keep production observability metadata-only.
- The extension can flag and optionally redact a small set of common secret patterns from a handoff. Detection is heuristic and cannot find every secret; review the preview before sharing it.
- The dashboard and extension require configured Clerk + Convex authentication before showing or saving account data.
- Deletions propagate only when the deleting device and the receiving devices next sync. Saved summaries and transfer prompts can still include text from an individually deleted message.
- Hopp can attempt to fill an empty destination draft after review and a permission grant; it never submits it. If insertion fails, paste the copied text manually.

## Validation

`pnpm test` covers the context engine, three-way merge, retries, deletion propagation, and Convex authorization and account isolation using the Convex test harness. `pnpm test:e2e` tests capture selectors and draft insertion with browser fixtures and drives the extension popup and IndexedDB through an import and handoff. Live provider capture, on-device model availability, and an authenticated network sync require separate testing on a configured account/device.
