import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { expect, it, vi } from "vitest";
import { fakeStore } from "../../../test/support/fake-store.js";
import type { ToolContext } from "../server.js";
import { registerGetRecipe } from "./get-recipe.js";

it("returns the stored chip data only when asked", async () => {
  const fake = fakeStore();
  const id = await fake.store.createRecipe("Suppe");
  const description = { text: "300 g Mehl", annotations: [{ type: "VOLUME", data: { amount: 300, unit: "g" } }] };
  await fake.store.patchRecipe(id, { steps: [{ text: "Mehl", annotations: [{ type: "INGREDIENT", data: { description }, position: { offset: 0, length: 4 } }] }] });
  const server = new McpServer({ name: "t", version: "1" });
  const register = vi.spyOn(server, "registerTool");
  registerGetRecipe(server, { store: fake.store, checkRate: () => {} } as unknown as ToolContext);
  const handler = register.mock.calls[0]![2] as unknown as (a: object) => Promise<{ content: { text: string }[] }>;
  const read = async (args: object) => JSON.parse((await handler({ id, ...args })).content[0]!.text);
  expect(await read({})).not.toHaveProperty("raw_chips");
  expect((await read({ raw_chips: true })).raw_chips).toEqual([[{ description }]]);
});
