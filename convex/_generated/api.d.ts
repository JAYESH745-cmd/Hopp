/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type * as auth from "../auth.js";
import type * as contextGeneration from "../contextGeneration.js";
import type * as contextLimits from "../contextLimits.js";
import type * as contextSnapshots from "../contextSnapshots.js";
import type * as conversations from "../conversations.js";
import type * as messages from "../messages.js";
import type * as server from "../server.js";
import type * as sessions from "../sessions.js";
import type * as sync from "../sync.js";
import type * as transfers from "../transfers.js";
import type * as workspaces from "../workspaces.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";

declare const fullApi: ApiFromModules<{
  auth: typeof auth;
  contextGeneration: typeof contextGeneration;
  contextLimits: typeof contextLimits;
  contextSnapshots: typeof contextSnapshots;
  conversations: typeof conversations;
  messages: typeof messages;
  server: typeof server;
  sessions: typeof sessions;
  sync: typeof sync;
  transfers: typeof transfers;
  workspaces: typeof workspaces;
}>;

/**
 * A utility for referencing Convex functions in your app's public API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = api.myModule.myFunction;
 * ```
 */
export declare const api: FilterApi<
  typeof fullApi,
  FunctionReference<any, "public">
>;

/**
 * A utility for referencing Convex functions in your app's internal API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = internal.myModule.myFunction;
 * ```
 */
export declare const internal: FilterApi<
  typeof fullApi,
  FunctionReference<any, "internal">
>;

export declare const components: {};
