import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { StepInput } from "../../domain/recipe-builder.js";
import { ValidationError } from "../../domain/errors.js";
import type { PatchFields } from "../../cookidoo/types.js";
import type { Labels } from "../../i18n/index.js";
import { applyUpdate, planUpdate } from "../../services/recipes.js";
import { guide } from "../guide.js";
import { describeError, fail, ok, presentRecipe, reason } from "../results.js";
import { updateSchema } from "../schemas.js";
import type { ToolContext } from "../server.js";

// The update_recipe tool.
export function registerUpdateRecipe(server: McpServer, ctx: ToolContext, labels: Labels): void {
  const { store } = ctx;
  server.registerTool(
    "update_recipe",
    {
      title: "Update a Thermomix recipe",
      description: `Replace content of an existing Created Recipe. Ingredients and steps must be sent together. Name, tools, times (prep_time_s with total_time_s), yield and hints can be sent alone.\n\n${guide(labels)}`,
      inputSchema: updateSchema,
    },
    async (input) => {
      let plan: { fields: PatchFields; warnings: string[] };
      try {
        ctx.checkRate();
        plan = await planUpdate(store, input.id, { ...input, steps: input.steps as StepInput[] | undefined }, { labels, lookup: ctx.lookup });
      } catch (e) {
        return fail(reason(e), e instanceof ValidationError ? {} : { id: input.id });
      }
      try {
        const recipe = await applyUpdate(store, input.id, plan.fields);
        return ok({ ...presentRecipe(recipe, store.recipeUrl(input.id)), warnings: plan.warnings });
      } catch (e) {
        return fail(describeError(e), { id: input.id });
      }
    },
  );
}
