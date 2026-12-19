import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { DAY_KEY } from "../../constants/cookidoo.js";
import { describeError, fail, ok } from "../results.js";
import { recipeId } from "../schemas.js";
import type { ToolContext } from "../server.js";

const day = z.string().regex(DAY_KEY, "a date as YYYY-MM-DD");
const source = z
  .enum(["created", "cookidoo"])
  .describe('"created" for a Created Recipe (Meine Kreationen), "cookidoo" for an official Cookidoo recipe');

// The week-plan tools ("Meine Woche") and the search of official recipes.
export function registerWeekPlan(server: McpServer, ctx: ToolContext): void {
  const planner = ctx.planner;
  if (!planner) return;

  server.registerTool(
    "get_week_plan",
    {
      title: "Read the Cookidoo week plan",
      description:
        'Read "Meine Woche": the recipes planned on each day of the week (Monday to Sunday) that contains date. Each recipe has id, name, source ("created" or "cookidoo") and url. Read it before planning, so nothing is planned twice.',
      inputSchema: z.object({ date: day.describe("Any day of the week to read, YYYY-MM-DD") }).strict(),
      annotations: { readOnlyHint: true },
    },
    async ({ date }) => {
      try {
        ctx.checkRate();
        const days = await planner.getWeek(date);
        // Created recipes may come back as bare ids: fill in their names from the recipe list.
        if (days.some((d) => d.recipes.some((r) => r.source === "created" && !r.name))) {
          const { items } = await ctx.store.listRecipes();
          const names = new Map(items.map((i) => [i.id, i.name]));
          for (const d of days) for (const r of d.recipes) if (r.source === "created" && !r.name) r.name = names.get(r.id) ?? "(deleted or unknown recipe)";
        }
        return ok({ days });
      } catch (e) {
        return fail(describeError(e), { date });
      }
    },
  );

  server.registerTool(
    "plan_recipes",
    {
      title: "Add recipes to the Cookidoo week plan",
      description:
        'Add one or more recipes to one day of "Meine Woche". Created Recipes and official Cookidoo recipes can be mixed; each needs its source. Ask the user to confirm the plan first. Planning the same recipe twice on a day adds it twice, so read get_week_plan first.',
      inputSchema: z
        .object({
          date: day.describe("The day to plan, YYYY-MM-DD"),
          recipes: z.array(z.object({ id: recipeId, source }).strict()).min(1).max(10),
        })
        .strict(),
      annotations: { idempotentHint: false },
    },
    async ({ date, recipes }) => {
      try {
        ctx.checkRate();
        const created = recipes.filter((r) => r.source === "created").map((r) => r.id);
        const official = recipes.filter((r) => r.source === "cookidoo").map((r) => r.id);
        if (created.length) await planner.planRecipes(date, created, "created");
        if (official.length) await planner.planRecipes(date, official, "cookidoo");
        return ok({ planned: { date, recipes } });
      } catch (e) {
        return fail(describeError(e), { date });
      }
    },
  );

  server.registerTool(
    "unplan_recipe",
    {
      title: "Remove a recipe from the Cookidoo week plan",
      description: 'Remove ONE recipe from one day of "Meine Woche". The recipe itself stays. Ask the user to confirm first.',
      inputSchema: z.object({ date: day.describe("The day, YYYY-MM-DD"), id: recipeId, source }).strict(),
      annotations: { destructiveHint: true, idempotentHint: true },
    },
    async ({ date, id, source: src }) => {
      try {
        ctx.checkRate();
        await planner.unplanRecipe(date, id, src);
        return ok({ removed: { date, id, source: src } });
      } catch (e) {
        return fail(describeError(e), { date, id });
      }
    },
  );

  server.registerTool(
    "search_cookidoo",
    {
      title: "Search official Cookidoo recipes",
      description:
        'Search the official Cookidoo recipe catalogue (not the Created Recipes). Returns id, name, url and, when Cookidoo sends them, total time and rating. Plan a hit with plan_recipes and source "cookidoo".',
      inputSchema: z
        .object({
          query: z.string().min(1).max(100).describe('Search words, e.g. "Linsen Curry"'),
          device: z.enum(["TM7", "TM6", "TM5"]).optional().describe("Only recipes for this Thermomix"),
          limit: z.number().int().min(1).max(30).optional().describe("Number of hits, default 10"),
        })
        .strict(),
      annotations: { readOnlyHint: true },
    },
    async ({ query, device, limit }) => {
      try {
        ctx.checkRate();
        const result = await planner.searchRecipes(query, { device, pageSize: limit ?? 10 });
        return ok({ total: result.total, hits: result.hits.slice(0, limit ?? 10) });
      } catch (e) {
        return fail(describeError(e), { query });
      }
    },
  );
}
