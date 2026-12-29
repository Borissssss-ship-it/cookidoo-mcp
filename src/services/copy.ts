// Copying a Created Recipe: same content under a new name, optionally for other devices or servings.

import type { RecipeStore } from "../cookidoo/client.js";
import { IMAGE_PATH_PATTERN, YIELD_UNITS } from "../constants/cookidoo.js";
import type { Device } from "../constants/devices.js";
import { ValidationError } from "../domain/errors.js";
import { stepToParts, type StepInput, type StepPart } from "../domain/recipe-builder.js";
import { scaleLine } from "../domain/scale.js";
import { weightOfLine } from "../domain/weight.js";
import { planCreate, saveCreate, type CreateInput, type ServiceDeps } from "./recipes.js";

const IMAGE_PATH_IN_URL = new RegExp(`(${IMAGE_PATH_PATTERN})`);

export interface CopyOptions {
  name: string;
  servings?: number;
  tools?: Device[];
}

// Reads the recipe, builds the copy (checked before anything is created) and saves it.
export async function copyRecipe(store: RecipeStore, id: string, opts: CopyOptions, deps: ServiceDeps) {
  const stored = await store.getRecipe(id);
  if (stored.ingredients.length === 0 || stored.steps.length === 0) throw new ValidationError("The recipe has no ingredients or steps to copy");
  const warnings: string[] = [];

  let factor = 1;
  if (opts.servings !== undefined) {
    if (!stored.yield?.value) throw new ValidationError("The recipe has no servings to scale from; set its yield first with update_recipe");
    factor = opts.servings / stored.yield.value;
  }

  const renamed = new Map<string, string>();
  const unscaled: string[] = [];
  const ingredients = stored.ingredients.map((line) => {
    if (factor === 1) return line;
    const r = scaleLine(line, factor);
    if (!r.scaled) unscaled.push(line);
    renamed.set(line, r.line);
    return r.line;
  });
  // Two lines that become the same text would make the chips ambiguous.
  if (new Set(ingredients).size !== ingredients.length) throw new ValidationError("Scaling makes two ingredient lines identical; copy without servings and adjust the amounts with update_recipe");

  let dropped = 0;
  const steps: StepInput[] = stored.steps.map((step) => {
    if (!stored.hasAnnotations) return { parts: [{ text: step.text }] };
    const { parts, other_annotations } = stepToParts(step);
    dropped += other_annotations?.length ?? 0;
    return {
      parts: parts.map((p): StepPart => {
        if (!("ingredient" in p)) return p;
        const line = renamed.get(p.ingredient) ?? p.ingredient;
        // A stored weight follows the scaled line.
        const weight = p.weight && weightOfLine(line);
        return { ingredient: line, ...(p.text === undefined ? {} : { text: p.text }), ...(weight ? { weight } : {}) };
      }),
    };
  });
  if (!stored.hasAnnotations) warnings.push("Cookidoo returned the steps as plain text: the copy has no settings or chips.");
  if (dropped) warnings.push(`${dropped} marker(s) the server cannot copy were left out of the steps.`);

  const hints = stored.hints ? stored.hints.split("\n") : [];
  hints.push(`Kopie von "${stored.name}"`);
  if (factor !== 1) {
    hints.push(`Mengen von ${stored.yield!.value} auf ${opts.servings} Portionen umgerechnet; Garzeiten und Einstellungen unverändert.`);
    warnings.push("Times and settings were not changed. Check the bowl capacity, cooking times and any amounts written in the step text.");
    if (unscaled.length) warnings.push(`Lines without a leading amount were not scaled: ${unscaled.join("; ")}`);
  }

  const unit = (YIELD_UNITS as readonly string[]).includes(stored.yield?.unitText ?? "") ? (stored.yield!.unitText as (typeof YIELD_UNITS)[number]) : "portion";
  const image = stored.image ? IMAGE_PATH_IN_URL.exec(stored.image)?.[1] : undefined;
  const input: CreateInput = {
    name: opts.name,
    ingredients,
    steps,
    tools: opts.tools ?? (stored.tools as Device[]),
    ...(stored.yield ? { yield: { value: opts.servings ?? stored.yield.value, unit } } : {}),
    ...(stored.prepTime !== undefined && stored.totalTime !== undefined && stored.prepTime <= stored.totalTime ? { prep_time_s: stored.prepTime, total_time_s: stored.totalTime } : {}),
    hints,
    ...(image ? { image } : {}),
  };
  // Throws a ValidationError before anything is created, e.g. browning steps copied to a TM6.
  const plan = planCreate(input, deps.labels);
  const saved = await saveCreate(store, input, plan, deps);
  return { ...saved, warnings: [...warnings, ...saved.warnings], ...(factor !== 1 ? { ingredients } : {}) };
}
