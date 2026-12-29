// Reading Cookidoo responses into Recipe, and writing the PATCH body.

import type { PatchFields, Recipe, RecipeAnnotation } from "./types.js";

// The value as a plain object, or undefined for anything else (arrays included).
export function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

// The start of a response body, for error messages.
export function snippet(text: string): string {
  return text.slice(0, 300);
}

function textOf(value: unknown): string {
  if (typeof value === "string") return value;
  const text = asRecord(value)?.text;
  return typeof text === "string" ? text : "";
}

function numberOf(value: unknown): number | undefined {
  return typeof value === "number" ? value : undefined;
}

// The PATCH body Cookidoo expects for the given fields; only fields that are set are sent.
export function toPatchBody(fields: PatchFields): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  if (fields.name !== undefined) body.name = fields.name;
  if (fields.ingredients) body.ingredients = fields.ingredients.map((text) => ({ type: "INGREDIENT", text }));
  if (fields.steps) body.instructions = fields.steps.map((s) => ({ type: "STEP", text: s.text, annotations: s.annotations }));
  for (const key of ["tools", "prepTime", "cookTime", "totalTime", "yield", "hints"] as const) {
    if (fields[key] !== undefined) body[key] = fields[key];
  }
  if (fields.image !== undefined) {
    body.image = fields.image;
    // Every uploaded image goes with this flag, as the editor sends it.
    body.isImageOwnedByUser = true;
  }
  return body;
}

function normalizeAnnotation(raw: unknown): RecipeAnnotation | undefined {
  const a = asRecord(raw);
  const pos = asRecord(a?.position);
  if (!a || typeof a.type !== "string" || !pos) return undefined;
  const data = { ...(asRecord(a.data) ?? {}) };
  // The full view returns an ingredient chip's description as {text, annotations}. Without
  // annotations it becomes the plain text; with them (a VOLUME, say) it is kept as it came.
  if (a.type === "INGREDIENT" && data.description !== undefined) {
    const nested = asRecord(data.description)?.annotations;
    if (!Array.isArray(nested) || nested.length === 0) data.description = textOf(data.description);
  }
  return {
    type: a.type,
    // MODE annotations need their name to be decoded back into a mode part.
    ...(typeof a.name === "string" ? { name: a.name } : {}),
    data,
    position: { offset: Number(pos.offset), length: Number(pos.length) },
  };
}

// Normalise the full-view/PATCH shape ({ingredients, instructions, tools}) and
// the flattened website shape ({recipeIngredient, recipeInstructions, tool}).
export function normalizeRecipe(raw: unknown, id: string): Recipe {
  const top = asRecord(raw) ?? {};
  const c = asRecord(top.recipeContent) ?? top;
  const ingredients = (Array.isArray(c.ingredients) ? c.ingredients : Array.isArray(c.recipeIngredient) ? c.recipeIngredient : []).map(textOf);
  const rawSteps: unknown[] = Array.isArray(c.instructions) ? c.instructions : Array.isArray(c.recipeInstructions) ? c.recipeInstructions : [];
  let hasAnnotations = rawSteps.length > 0;
  const steps = rawSteps.map((s) => {
    const step = asRecord(s);
    if (!step || !Array.isArray(step.annotations)) hasAnnotations = false;
    const annotations = Array.isArray(step?.annotations) ? step.annotations.map(normalizeAnnotation).filter((a) => a !== undefined) : [];
    return { text: textOf(s), annotations };
  });
  const tools = (Array.isArray(c.tools) ? c.tools : Array.isArray(c.tool) ? c.tool : []).map(String);
  const y = asRecord(c.yield) ?? asRecord(c.recipeYield);
  const hints = Array.isArray(c.hints) ? c.hints.map(String).join("\n") : typeof c.hints === "string" ? c.hints : undefined;
  return {
    id: typeof top.recipeId === "string" ? top.recipeId : id,
    name: typeof c.name === "string" ? c.name : "",
    ingredients,
    steps,
    tools,
    prepTime: numberOf(c.prepTime),
    cookTime: numberOf(c.cookTime),
    totalTime: numberOf(c.totalTime),
    yield: y && typeof y.value === "number" ? { value: y.value, unitText: String(y.unitText ?? "") } : undefined,
    hints,
    ...(typeof c.image === "string" && c.image ? { image: c.image } : {}),
    hasAnnotations,
  };
}
