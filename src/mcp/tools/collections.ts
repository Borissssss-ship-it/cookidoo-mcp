import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { ValidationError } from "../../domain/errors.js";
import { describeError, fail, ok } from "../results.js";
import { recipeId } from "../schemas.js";
import type { ToolContext } from "../server.js";

const collectionId = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/, "a collection id from list_collections or get_cookidoo_recipe");
const kind = z.enum(["custom", "official"]).describe('"custom" for the account\'s own lists (Meine Sammlungen), "official" for saved Cookidoo collections');
// Created Recipe ids are 26-character ULIDs; official ids look like r148171.
const CREATED_ID = /^[0-9A-HJKMNP-TV-Z]{26}$/;
const officialId = recipeId.refine((id) => !CREATED_ID.test(id), {
  message: "Cookidoo collections hold official recipes only; Created Recipes (Meine Kreationen) cannot be added",
});

// Collections ("Meine Sammlungen", saved official collections) and reading official recipes.
export function registerCollections(server: McpServer, ctx: ToolContext): void {
  const lists = ctx.collections;
  if (!lists) return;

  server.registerTool(
    "list_collections",
    {
      title: "List Cookidoo collections",
      description:
        'List the account\'s collections: its own lists ("custom", Meine Sammlungen) and the official Cookidoo collections it saved ("official"), with id, title and recipe count. The account is shared by the family.',
      inputSchema: z.object({}).strict(),
      annotations: { readOnlyHint: true },
    },
    async () => {
      try {
        ctx.checkRate();
        return ok({ collections: await lists.listCollections() });
      } catch (e) {
        return fail(describeError(e));
      }
    },
  );

  server.registerTool(
    "get_collection",
    {
      title: "Read a Cookidoo collection",
      description: "Read one collection with its recipes (id, name, url). Read a recipe's content with get_cookidoo_recipe.",
      inputSchema: z.object({ id: collectionId, kind }).strict(),
      annotations: { readOnlyHint: true },
    },
    async ({ id, kind: k }) => {
      try {
        ctx.checkRate();
        return ok(await lists.getCollection(id, k));
      } catch (e) {
        return fail(describeError(e), { id });
      }
    },
  );

  server.registerTool(
    "create_collection",
    {
      title: "Create a Cookidoo collection",
      description: 'Create a new own list in "Meine Sammlungen". Check list_collections first so no list is created twice.',
      inputSchema: z.object({ title: z.string().min(1).max(100) }).strict(),
      annotations: { idempotentHint: false },
    },
    async ({ title }) => {
      try {
        ctx.checkRate();
        return ok({ created: await lists.createCollection(title) });
      } catch (e) {
        return fail(describeError(e), { title });
      }
    },
  );

  server.registerTool(
    "add_to_collection",
    {
      title: "Add recipes to a Cookidoo collection",
      description:
        "Add official Cookidoo recipes (ids like r148171, from search_cookidoo, get_collection or the week plan) to one of the account's own lists. Cookidoo does not allow Created Recipes (Meine Kreationen) in collections.",
      inputSchema: z.object({ collection_id: collectionId, recipe_ids: z.array(officialId).min(1).max(20) }).strict(),
      annotations: { idempotentHint: true },
    },
    async ({ collection_id, recipe_ids }) => {
      try {
        ctx.checkRate();
        await lists.collectRecipes(collection_id, recipe_ids);
        return ok({ added: { collection_id, recipe_ids } });
      } catch (e) {
        return fail(describeError(e), { collection_id });
      }
    },
  );

  server.registerTool(
    "remove_from_collection",
    {
      title: "Remove a recipe from a Cookidoo collection",
      description: "Take ONE recipe out of one of the account's own lists. The recipe itself stays. Ask the user to confirm first.",
      inputSchema: z.object({ collection_id: collectionId, recipe_id: recipeId }).strict(),
      annotations: { destructiveHint: true, idempotentHint: true },
    },
    async ({ collection_id, recipe_id }) => {
      try {
        ctx.checkRate();
        await lists.uncollectRecipe(collection_id, recipe_id);
        return ok({ removed: { collection_id, recipe_id } });
      } catch (e) {
        return fail(describeError(e), { collection_id });
      }
    },
  );

  server.registerTool(
    "save_official_collection",
    {
      title: "Save an official Cookidoo collection",
      description: 'Save an official Cookidoo collection (id like col501810, e.g. from get_cookidoo_recipe "collections") to the account.',
      inputSchema: z.object({ id: collectionId }).strict(),
      annotations: { idempotentHint: true },
    },
    async ({ id }) => {
      try {
        ctx.checkRate();
        await lists.subscribeCollection(id);
        return ok({ saved: id });
      } catch (e) {
        return fail(describeError(e), { id });
      }
    },
  );

  server.registerTool(
    "unsave_official_collection",
    {
      title: "Remove a saved official Cookidoo collection",
      description: "Take ONE saved official collection off the account (it stays available at Cookidoo). Own lists cannot be deleted with this tool. Ask the user to confirm first.",
      inputSchema: z.object({ id: collectionId }).strict(),
      annotations: { destructiveHint: true, idempotentHint: true },
    },
    async ({ id }) => {
      try {
        ctx.checkRate();
        const saved = await lists.listCollections();
        if (!saved.some((c) => c.kind === "official" && c.id === id)) throw new ValidationError(`${id} is not a saved official collection; see list_collections`);
        await lists.unsubscribeCollection(id);
        return ok({ removed: id });
      } catch (e) {
        return fail(describeError(e), { id });
      }
    },
  );

  server.registerTool(
    "get_cookidoo_recipe",
    {
      title: "Read an official Cookidoo recipe",
      description:
        "Read one official Cookidoo recipe (id like r148171, from search_cookidoo, a collection or the week plan) as text: servings, times, devices, ingredients, steps with their settings written in the text, tips, nutrition per portion and the collections it is in. To adapt it, write a new recipe with create_recipe (own name, settings as parts) and name the original in the hints.",
      inputSchema: z.object({ id: recipeId }).strict(),
      annotations: { readOnlyHint: true },
    },
    async ({ id }) => {
      try {
        ctx.checkRate();
        return ok(await lists.getOfficialRecipe(id));
      } catch (e) {
        return fail(describeError(e), { id });
      }
    },
  );
}
