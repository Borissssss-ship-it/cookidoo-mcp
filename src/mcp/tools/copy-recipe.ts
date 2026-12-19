import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { DEVICES } from "../../constants/devices.js";
import type { Labels } from "../../i18n/index.js";
import { copyRecipe } from "../../services/copy.js";
import { RecipeNotFilledError } from "../../services/recipes.js";
import { describeError, fail, ok, reason } from "../results.js";
import { recipeId } from "../schemas.js";
import type { ToolContext } from "../server.js";

// The copy_recipe tool: duplicate, rescale or move a Created Recipe to other devices.
export function registerCopyRecipe(server: McpServer, ctx: ToolContext, labels: Labels): void {
  const { store } = ctx;
  server.registerTool(
    "copy_recipe",
    {
      title: "Copy a Thermomix recipe",
      description:
        "Create a new Created Recipe from an existing one: same ingredients, steps with settings and chips, times, tips and image, under a new name. Optional: servings scales the leading amounts of the ingredient lines (times and settings stay); tools sets other devices. The original stays unchanged. If the steps do not fit the new devices (e.g. browning or steaming on a TM6), nothing is created: read the recipe with get_recipe and create the adapted version with create_recipe instead.",
      inputSchema: z
        .object({
          id: recipeId,
          name: z.string().min(1).describe("Name of the copy"),
          servings: z.number().positive().max(100).optional().describe("Servings of the copy; amounts are scaled from the original's yield"),
          tools: z.array(z.enum(DEVICES)).min(1).optional().describe('Devices of the copy, e.g. ["TM6"]; default: those of the original'),
        })
        .strict(),
      annotations: { idempotentHint: false },
    },
    async ({ id, name, servings, tools }) => {
      try {
        ctx.checkRate();
        return ok(await copyRecipe(store, id, { name, servings, tools }, { labels, lookup: ctx.lookup, explain: reason }));
      } catch (e) {
        if (e instanceof RecipeNotFilledError) {
          return fail(`${describeError(e.cause)}. The copy was created but not filled in; fix it with update_recipe or delete it.`, { id: e.id, url: e.url });
        }
        return fail(describeError(e), { id });
      }
    },
  );
}
