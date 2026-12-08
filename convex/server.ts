import { queryGeneric, mutationGeneric, actionGeneric, internalMutationGeneric } from "convex/server";
import type { QueryBuilder, MutationBuilder, ActionBuilder, GenericQueryCtx, GenericMutationCtx, DataModelFromSchemaDefinition } from "convex/server";
import type schema from "./schema";

export type DataModel = DataModelFromSchemaDefinition<typeof schema>;
export type QueryCtx = GenericQueryCtx<DataModel>;
export type MutationCtx = GenericMutationCtx<DataModel>;
export const query: QueryBuilder<DataModel, "public"> = queryGeneric;
export const mutation: MutationBuilder<DataModel, "public"> = mutationGeneric;
export const action: ActionBuilder<DataModel, "public"> = actionGeneric;
export const internalMutation: MutationBuilder<DataModel, "internal"> = internalMutationGeneric;
