import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { describeError, fail, ok, presentRecipe } from "../results.js";
import { recipeId } from "../schemas.js";
import type { ToolContext } from "../server.js";

// The get_recipe tool.
export function registerGetRecipe(server: McpServer, ctx: ToolContext): void {
  const { store } = ctx;
  server.registerTool(
    "get_recipe",
    {
      title: "Read a Thermomix recipe",
      description: "Read one Created Recipe: name, ingredients, steps as parts (text, ingredient chips, settings), tools, times, yield and hints. The steps can be edited and sent back with update_recipe.",
      // Clients that still hold an older tool list send raw_chips as a string.
      inputSchema: z
        .object({ id: recipeId, raw_chips: z.union([z.boolean(), z.enum(["true", "false"]).transform((v) => v === "true")]).optional().describe("For debugging: also return the ingredient chips' data as Cookidoo stores it") })
        .strict(),
    },
    async ({ id, raw_chips }) => {
      try {
        ctx.checkRate();
        const recipe = await store.getRecipe(id);
        const shown = presentRecipe(recipe, store.recipeUrl(id));
        if (!raw_chips) return ok(shown);
        const chips = recipe.steps.map((s) => s.annotations.filter((a) => a.type === "INGREDIENT").map((a) => a.data));
        return ok({ ...shown, raw_chips: chips });
      } catch (e) {
        return fail(describeError(e), { id });
      }
    },
  );
}
