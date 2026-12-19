// Recipe work behind the tools: plan (validate, build) without touching Cookidoo, then save.
// The split follows the tools' error texts: plan errors mean nothing changed.

import type { RecipeStore } from "../cookidoo/client.js";
import type { PatchFields, Recipe } from "../cookidoo/types.js";
import { DEFAULT_DEVICES, type Device } from "../constants/devices.js";
import { ValidationError } from "../domain/errors.js";
import { metadataFields, type Metadata } from "../domain/metadata.js";
import { buildSteps, stepToParts, type BuildResult, type StepInput } from "../domain/recipe-builder.js";
import type { Labels } from "../i18n/index.js";
import { isCreditLine, prepareImage, withCredit, type ImageInput, type Lookup } from "./images.js";

export interface RecipeInput extends Metadata {
  name?: string;
  ingredients?: string[];
  steps?: StepInput[];
  image?: ImageInput;
}

export interface CreateInput extends RecipeInput {
  name: string;
  ingredients: string[];
  steps: StepInput[];
}

export interface ServiceDeps {
  labels: Labels;
  lookup?: Lookup;
  // Turns an image error into the text of its warning.
  explain: (e: unknown) => string;
}

export interface CreatePlan {
  meta: PatchFields;
  built: BuildResult;
}

// The recipe exists but could not be filled in; the tool returns its id and url.
export class RecipeNotFilledError extends Error {
  constructor(
    readonly id: string,
    readonly url: string,
    override readonly cause: unknown,
  ) {
    super("The recipe was created but not filled in");
    this.name = "RecipeNotFilledError";
  }
}

// Only recipes with "Claude" in the name may be created, changed or deleted through this server:
// the family account also holds recipes written by hand, and those stay untouched.
const CLAUDE_NAME = /\bClaude\b/;

export function assertClaudeName(name: string, action: string): void {
  if (!CLAUDE_NAME.test(name)) {
    throw new ValidationError(`${action} is only allowed for recipes with "Claude" in the name (e.g. "Linsensuppe (TM7, Claude 19.12.2026)"); "${name}" is not one of them`);
  }
}

// Checks metadata and builds the steps; no Cookidoo call.
export function planCreate(input: CreateInput, labels: Labels): CreatePlan {
  assertClaudeName(input.name, "Creating");
  const meta = metadataFields(input);
  const built = buildSteps(input.steps, input.ingredients, { labels, tools: input.tools ?? DEFAULT_DEVICES });
  return { meta, built };
}

// Creates the recipe, fills it in, sets the image (a failing image is only a warning) and reads it back.
export async function saveCreate(store: RecipeStore, input: CreateInput, plan: CreatePlan, deps: ServiceDeps) {
  const { meta, built } = plan;
  const id = await store.createRecipe(input.name);
  let url = "";
  try {
    url = store.recipeUrl(id);
    await store.patchRecipe(id, { ingredients: input.ingredients, steps: built.steps, ...meta, tools: meta.tools ?? DEFAULT_DEVICES });
    const warnings = [...built.warnings];
    // The recipe exists now; an image that fails only costs a warning.
    if (input.image) {
      try {
        const { path, credit } = await prepareImage(store, input.image, deps.labels, deps.lookup);
        await store.patchRecipe(id, { image: path, ...(credit ? { hints: withCredit(input.hints ?? [], credit) } : {}) });
      } catch (e) {
        warnings.push(`The image was not set: ${deps.explain(e)}. Try again with update_recipe and another image.`);
      }
    }
    const recipe = await store.getRecipe(id);
    if (recipe.steps.length !== built.steps.length) warnings.push(`Sent ${built.steps.length} steps but read back ${recipe.steps.length}`);
    return { id, url, steps: recipe.steps.length, warnings };
  } catch (e) {
    throw new RecipeNotFilledError(id, url, e);
  }
}

// Everything an update needs before the PATCH: validation, the stored devices, the image and its credit.
export async function planUpdate(store: RecipeStore, id: string, input: RecipeInput, deps: Omit<ServiceDeps, "explain">): Promise<{ fields: PatchFields; warnings: string[] }> {
  const { labels } = deps;
  let warnings: string[] = [];
  if ((input.ingredients === undefined) !== (input.steps === undefined)) throw new ValidationError("ingredients and steps must be sent together");
  const fields = metadataFields(input);
  if (Object.keys(fields).length === 0 && input.name === undefined && !input.ingredients && !input.image) throw new ValidationError("Nothing to update");
  if (input.name !== undefined) assertClaudeName(input.name, "Renaming");
  const current = await store.getRecipe(id);
  assertClaudeName(current.name, "Changing");
  if (input.name !== undefined) fields.name = input.name;
  if (input.ingredients && input.steps) {
    // Steps are checked against the devices the recipe is for: the new ones, or the stored ones.
    const tools = input.tools ?? current.tools;
    const built = buildSteps(input.steps, input.ingredients, { labels, tools });
    fields.ingredients = input.ingredients;
    fields.steps = built.steps;
    warnings = built.warnings;
  } else if (input.tools) {
    // New devices, old steps: the stored steps must still be valid on the new devices
    // (e.g. no browning on a TM6, no manual Varoma on a TM7). The editor rewrites steps
    // on a device switch; here the caller has to send fitting steps instead.
    const stored = current;
    if (stored.steps.length > 0) assertStoredStepsFit(stored, input.tools, labels);
  }
  let uploaded = false;
  if (input.image) {
    const image = await prepareImage(store, input.image, labels, deps.lookup);
    fields.image = image.path;
    uploaded = image.uploaded;
    if (uploaded) {
      // A new image replaces the old image's credit line (or removes it when the new one needs none).
      const hints = input.hints ?? current.hints?.split("\n") ?? [];
      if (image.credit || hints.some(isCreditLine)) fields.hints = withCredit(hints.filter((line) => !isCreditLine(line)), image.credit);
    }
  }
  // A Cookidoo image path (e.g. the image get_recipe returned) is not a new image: its credit stays.
  if (!uploaded && input.hints) {
    // Same image, new tips: keep the stored image credit, a license may require it.
    const stored = current.hints?.split("\n").filter(isCreditLine) ?? [];
    fields.hints = [...input.hints, ...stored.filter((line) => !input.hints!.includes(line))].join("\n");
  }
  if (Object.keys(fields).length === 0) throw new ValidationError("Nothing to update");
  return { fields, warnings };
}

function assertStoredStepsFit(stored: Recipe, tools: Device[], labels: Labels): void {
  try {
    buildSteps(stored.steps.map((step) => ({ parts: stepToParts(step).parts })), stored.ingredients, { labels, tools });
  } catch (e) {
    if (!(e instanceof ValidationError)) throw e;
    throw new ValidationError(`The stored steps do not fit ${tools.join(", ")}: ${e.message}. Send ingredients and steps that fit, together with tools.`);
  }
}

// Writes the planned fields and reads the recipe back.
export async function applyUpdate(store: RecipeStore, id: string, fields: PatchFields): Promise<Recipe> {
  await store.patchRecipe(id, fields);
  return store.getRecipe(id);
}

// Deletes the recipe only when confirmName is its exact current name.
export async function deleteConfirmed(store: RecipeStore, id: string, confirmName: string): Promise<{ deleted: boolean; name: string }> {
  const recipe = await store.getRecipe(id);
  assertClaudeName(recipe.name, "Deleting");
  if (recipe.name !== confirmName) return { deleted: false, name: recipe.name };
  await store.deleteRecipe(id);
  return { deleted: true, name: recipe.name };
}
