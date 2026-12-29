// Input schemas of the recipe tools. The domain checks the values; these check the shape.

import { z } from "zod";
import { RECIPE_ID, YIELD_UNITS } from "../constants/cookidoo.js";
import { DEVICES } from "../constants/devices.js";
import { MODE_NAMES } from "../constants/modes.js";

const setting = z
  .object({
    time_s: z.number().int().positive().optional().describe("Duration in seconds; omit only for a setting without a time (the editor allows that)"),
    temp: z.union([z.number(), z.string()]).optional().describe('Temperature in °C, or "varoma" (TM6/TM5 only); omit for no heat'),
    speed: z.string().describe('"soft" or "0.5" … "10"'),
    reverse: z.boolean().optional().describe("Reverse rotation (stir without chopping)"),
    text: z.string().describe('Label shown in the step, e.g. "3 Sek./Stufe 5"'),
  })
  .strict();

const mode = z
  .object({
    name: z.enum(MODE_NAMES),
    time_s: z.number().positive().optional().describe("Duration in seconds (turbo: 0.5, 1 or 2)"),
    temp: z.number().optional().describe("browning: 140–160; warm_up: 37–90"),
    speed: z.string().optional().describe('steaming: "soft", 0.5–5; blend: 6–8; warm_up: "soft", 1, 2'),
    reverse: z.boolean().optional().describe("steaming only"),
    power: z.enum(["gentle", "intense"]).optional().describe("browning only, required"),
    pulses: z.number().int().optional().describe("turbo only, 1–9"),
    accessory: z.enum(["varoma", "basket", "both"]).optional().describe("steaming only, default varoma"),
  })
  .strict();

const part = z.union([
  z.object({ text: z.string() }).strict(),
  z
    .object({
      ingredient: z.string().describe("Exact ingredient line"),
      text: z.string().optional().describe('Chip text shown in the step, e.g. "Zwiebeln"; default: the ingredient line'),
      weight: z
        .strictObject({
          amount: z.number().positive(),
          amount_max: z.number().positive().optional().describe('Upper end when the line gives a range ("300-320 g")'),
          unit: z.string().min(1).describe('Unit as written in the line, e.g. "g"'),
        })
        .optional()
        .describe("Experimental: also store the amount of the ingredient line as data. It must match the start of the line. Leave it out unless the user wants to test it."),
    })
    .strict(),
  z.object({ setting }).strict(),
  z.object({ mode }).strict(),
]);

const step = z.object({ parts: z.array(part).min(1) }).strict();

export const recipeId = z.string().regex(RECIPE_ID, "a recipe id from create_recipe, get_recipe or list_recipes");

const metadata = {
  prep_time_s: z.number().int().nonnegative().optional().describe("Preparation time in seconds; send together with total_time_s"),
  total_time_s: z.number().int().nonnegative().optional().describe("Total time in seconds; send together with prep_time_s"),
  yield: z
    .object({
      // The editor saves decimals (e.g. 2.75 cups); allow up to two.
      value: z
        .number()
        .positive()
        .refine((v) => Math.abs(v * 100 - Math.round(v * 100)) < 1e-9, "at most two decimals"),
      unit: z.enum(YIELD_UNITS).default("portion"),
    })
    .strict()
    .optional()
    .describe('Servings, e.g. {"value": 4, "unit": "portion"}'),
  hints: z.array(z.string()).optional().describe("Tips; put the source and image credit here"),
  image: z
    .union([
      z.string().min(1),
      z
        .object({
          url: z.string().min(1),
          title: z.string().optional(),
          creator: z.string().optional(),
          license: z.string().min(1),
          license_version: z.string().optional(),
          license_url: z.string().optional(),
          source: z.string().optional(),
        })
        .strict(),
    ])
    .optional()
    .describe("Recipe image: an https URL, base64 JPEG/PNG data, a find_image result (its credit goes into the hints), or the image get_recipe returned. Cropped to a centred square."),
  tools: z
    .array(z.enum(DEVICES))
    .min(1)
    .optional()
    .describe('Thermomix devices the recipe is for, e.g. ["TM7"] or ["TM7", "TM6"]; default ["TM7"] on create'),
};

export const createSchema = z
  .object({
    name: z.string().min(1),
    ingredients: z.array(z.string().min(1)).min(1),
    steps: z.array(step).min(1),
    ...metadata,
  })
  .strict();

export const updateSchema = z
  .object({
    id: recipeId,
    name: z.string().min(1).optional().describe("New name; keep the (device, Claude date) suffix"),
    ingredients: z.array(z.string().min(1)).min(1).optional().describe("Send together with steps"),
    steps: z.array(step).min(1).optional().describe("Send together with ingredients"),
    ...metadata,
  })
  .strict();

