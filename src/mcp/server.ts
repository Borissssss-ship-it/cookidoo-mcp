// MCP server over Streamable HTTP, stateless: a fresh server and transport per
// request, so no session affinity is needed on Vercel.

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import pkg from "../../package.json" with { type: "json" };
import type { CollectionStore, PlannerStore, RecipeStore } from "../cookidoo/client.js";
import { GERMAN, type Labels } from "../i18n/index.js";
import type { Lookup } from "../services/images.js";
import { registerCreateRecipe } from "./tools/create-recipe.js";
import { registerUpdateRecipe } from "./tools/update-recipe.js";
import { registerGetRecipe } from "./tools/get-recipe.js";
import { registerListRecipes } from "./tools/list-recipes.js";
import { registerFindImage } from "./tools/find-image.js";
import { registerDeleteRecipe } from "./tools/delete-recipe.js";
import { registerWeekPlan } from "./tools/week-plan.js";
import { registerCopyRecipe } from "./tools/copy-recipe.js";
import { registerCollections } from "./tools/collections.js";

// One MCP request: a new server with the recipe and week-plan tools, answered as JSON.
export async function handleMcp(request: Request, ctx: ToolContext): Promise<Response> {
  const server = new McpServer({ name: "cookidoo-mcp", version: pkg.version });
  registerTools(server, ctx);
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  await server.connect(transport);
  return transport.handleRequest(request);
}

export interface ToolContext {
  store: RecipeStore;
  // Week plan ("Meine Woche") and recipe search; without it those tools are not offered.
  planner?: PlannerStore;
  // Collections and official recipes; without it those tools are not offered.
  collections?: CollectionStore;
  // Throws when the caller is over the rate limit.
  checkRate: () => void;
  // Label language for mode labels and setting words; default German.
  labels?: Labels;
  // DNS lookup for image downloads; tests replace it.
  lookup?: Lookup;
}

// Registers the recipe, copy, week-plan and collection tools on one server.
export function registerTools(server: McpServer, ctx: ToolContext): void {
  const labels = ctx.labels ?? GERMAN;
  registerCreateRecipe(server, ctx, labels);
  registerUpdateRecipe(server, ctx, labels);
  registerGetRecipe(server, ctx);
  registerListRecipes(server, ctx);
  registerFindImage(server, ctx);
  registerDeleteRecipe(server, ctx);
  registerWeekPlan(server, ctx);
  registerCopyRecipe(server, ctx, labels);
  registerCollections(server, ctx);
}
