import { describe, expect, it } from "vitest";
import { normalizeRecipe, toPatchBody } from "../cookidoo/normalize.js";
import { buildSteps, stepToParts, type StepPart } from "./recipe-builder.js";

const line = "300 g Rüebli, in Stücken";
const build = (part: StepPart, ingredients = [line]) => buildSteps([{ parts: [part, { text: " zugeben." }] }], ingredients).steps;

describe("ingredient weight", () => {
  it("stores the amount as a VOLUME annotation in the chip's description", () => {
    const step = build({ ingredient: line, text: "Rüebli", weight: { amount: 300, unit: "g" } })[0]!;
    expect(step.annotations[0]).toEqual({
      type: "INGREDIENT",
      data: { description: { text: line, annotations: [{ type: "VOLUME", data: { amount: 300, amountMax: 300, unit: "g", unitText: "g" }, position: { offset: 0, length: 5 } }] } },
      position: { offset: 0, length: 6 },
    });
  });

  it("takes a range from the line", () => {
    const range = "300-320 g Rüebli";
    const step = build({ ingredient: range, weight: { amount: 300, amount_max: 320, unit: "g" } }, [range])[0]!;
    expect(step.annotations[0]!.data).toMatchObject({ description: { annotations: [{ data: { amount: 300, amountMax: 320 }, position: { offset: 0, length: 9 } }] } });
  });

  it("rejects a weight that differs from the line", () => {
    expect(() => build({ ingredient: line, weight: { amount: 200, unit: "g" } })).toThrow(/does not match/);
    expect(() => build({ ingredient: line, weight: { amount: 300, unit: "kg" } })).toThrow(/does not match/);
    expect(() => build({ ingredient: line, weight: { amount: 300, amount_max: 320, unit: "g" } })).toThrow(/does not match/);
  });

  it("survives writing, reading back and sending again", () => {
    const parts = [{ ingredient: line, text: "Rüebli", weight: { amount: 300, unit: "g" } }, { text: " zugeben." }];
    const body = toPatchBody({ ingredients: [line], steps: buildSteps([{ parts }], [line]).steps });
    const read = normalizeRecipe({ recipeId: "r1", recipeContent: body }, "r1");
    expect(stepToParts(read.steps[0]!)).toEqual({ parts });
  });

  it("reads a stored amount that differs from the line as no weight", () => {
    const description = { text: line, annotations: [{ type: "VOLUME", data: { amount: 1 } }] };
    const parts = stepToParts({ text: "Rüebli", annotations: [{ type: "INGREDIENT", data: { description }, position: { offset: 0, length: 6 } }] });
    expect(parts).toEqual({ parts: [{ ingredient: line, text: "Rüebli" }] });
  });

  it("without weight sends the plain line as before", () => {
    expect(build({ ingredient: line })[0]!.annotations[0]!.data).toEqual({ description: line });
  });
});
