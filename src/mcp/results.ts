// Tool results: the JSON text Claude reads, and the error texts per error kind.

import { CookidooError } from "../cookidoo/errors.js";
import type { Recipe } from "../cookidoo/types.js";
import { RateLimitError, ValidationError } from "../domain/errors.js";
import { stepToParts } from "../domain/recipe-builder.js";

// A recipe as get_recipe and update_recipe return it, with steps as parts Claude can send back.
export function presentRecipe(recipe: Recipe, url: string) {
  return {
    id: recipe.id,
    url,
    name: recipe.name,
    ingredients: recipe.ingredients,
    steps: recipe.hasAnnotations ? recipe.steps.map(stepToParts) : recipe.steps.map((s) => ({ parts: [{ text: s.text }] })),
    ...(recipe.hasAnnotations ? {} : { note: "Cookidoo returned plain step text without settings or chips." }),
    tools: recipe.tools,
    prep_time_s: recipe.prepTime,
    total_time_s: recipe.totalTime,
    yield: recipe.yield ? { value: recipe.yield.value, unit: recipe.yield.unitText } : undefined,
    hints: recipe.hints ? recipe.hints.split("\n") : undefined,
    ...(recipe.image ? { image: recipe.image } : {}),
  };
}

// A successful tool result as pretty JSON.
export function ok(value: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(value, null, 2) }] };
}

// A failed tool result: the error text plus any ids Claude needs to fix it.
export function fail(message: string, extra: Record<string, unknown> = {}) {
  return { isError: true, content: [{ type: "text" as const, text: JSON.stringify({ error: message, ...extra }, null, 2) }] };
}

// The error text Claude sees; unknown errors stay "Unexpected error" so internals never leak.
export function describeError(e: unknown): string {
  if (e instanceof ValidationError) return e.message;
  if (e instanceof CookidooError) {
    if (e.moderated) return e.message;
    if (e.stage === "image-signature" || e.stage === "image-upload") return `Image upload failed at stage "${e.stage}" (${e.status}): ${e.message}`;
    if (e.stage === "api") {
      // A 4xx answer explains what Cookidoo rejected; pass a short, single-line excerpt on.
      const detail = e.status >= 400 && e.status < 500 && e.body ? ` Cookidoo said: ${e.body.replace(/\s+/g, " ").trim().slice(0, 300)}` : "";
      return `Cookidoo request failed (${e.status}): ${e.message}${detail}`;
    }
    return `Cookidoo login failed at stage "${e.stage}" (${e.status}): ${e.message}`;
  }
  if (e instanceof RateLimitError) return e.message;
  return "Unexpected error";
}

// For image steps: also passes on plain errors (download timeouts, Openverse failures).
export function reason(e: unknown): string {
  if (e instanceof ValidationError || e instanceof CookidooError || e instanceof RateLimitError) return describeError(e);
  return e instanceof Error ? e.message : String(e);
}
