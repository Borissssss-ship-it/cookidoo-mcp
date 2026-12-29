// Turns structured steps into Cookidoo step text plus annotations.
// The caller writes all text; the server only computes positions (UTF-16
// code units, which is what JS string indices are) and validates values.

import type { RecipeAnnotation, RecipeStep } from "../cookidoo/types.js";
import { ValidationError } from "./errors.js";
import { GERMAN, type Labels } from "../i18n/index.js";
import { assertManualVaroma, assertModeOnDevices, varomaTemperature } from "./device-rules.js";
import { buildMode, modeFromAnnotation, type ModeInput } from "./modes.js";
import { DEFAULT_DEVICES } from "../constants/devices.js";
import { weightAnnotation, weightFromDescription, type WeightInput } from "./weight.js";

export interface SettingInput {
  // Optional: the web editor also saves settings without a time (speed and direction only).
  time_s?: number;
  temp?: number | string;
  speed: string;
  reverse?: boolean;
  text: string;
}

// `text` on an ingredient part is the chip text shown in the step ("Zwiebeln");
// `ingredient` stays the exact ingredient line it weighs ("2 Zwiebeln, halbiert").
// `weight` is optional structured data for the amount in that line; see weightAnnotation.
export type StepPart = { text: string } | { ingredient: string; text?: string; weight?: WeightInput } | { setting: SettingInput } | { mode: ModeInput };

export interface BuildOptions {
  labels?: Labels;
  // Devices the recipe is for; decides which modes and temperatures are allowed. Default TM7.
  tools?: readonly string[];
}

export interface StepInput {
  parts: StepPart[];
}

export interface BuildResult {
  steps: RecipeStep[];
  warnings: string[];
}

// Manual settings in the editor: 37, 40–120 in 5° steps, 98; Varoma only on TM6/TM5. 140–160 °C exists only in the browning mode.
const ALLOWED_TEMPS = new Set<number>([37, 98, ...range(40, 120, 5)]);
const ALLOWED_TEMPS_TEXT = '37, 40–120 in 5° steps, 98, or "varoma" on TM6/TM5 (140–160 °C: use the browning mode)';
// The editor's longest manual setting.
const MAX_MANUAL_S = 99 * 60;
const ALLOWED_SPEEDS_TEXT = '"soft" or 0.5–10 in 0.5 steps';

function range(from: number, to: number, step: number): number[] {
  const out: number[] = [];
  for (let v = from; v <= to; v += step) out.push(v);
  return out;
}

// Returns the speed as Cookidoo stores it ("soft", "0.5", "5", …) or undefined if not allowed.
function normalizeSpeed(speed: string): string | undefined {
  if (speed.trim().toLowerCase() === "soft") return "soft";
  const n = Number(speed.trim().replace(",", "."));
  if (!Number.isFinite(n) || n < 0.5 || n > 10 || !Number.isInteger(n * 2)) return undefined;
  return String(n);
}

function levenshtein(a: string, b: string): number {
  const dp = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = dp[0]!;
    dp[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = dp[j]!;
      dp[j] = Math.min(dp[j]! + 1, dp[j - 1]! + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = tmp;
    }
  }
  return dp[b.length]!;
}

function closest(value: string, options: string[]): string | undefined {
  // The hint is a convenience; skip it for very long input rather than spend seconds on it.
  if (value.length > 200) return undefined;
  let best: string | undefined;
  let bestScore = Infinity;
  for (const o of options) {
    const score = levenshtein(value.toLowerCase(), o.toLowerCase());
    if (score < bestScore) {
      best = o;
      bestScore = score;
    }
  }
  return best;
}

function settingData(s: SettingInput, where: string, tools: readonly string[]): Record<string, unknown> {
  if (typeof s.text !== "string" || s.text.trim() === "") throw new ValidationError(`${where}: setting needs a non-empty "text" (the label the user sees, e.g. "3 Sek./Stufe 5")`);
  if (s.time_s !== undefined && (!Number.isInteger(s.time_s) || s.time_s <= 0)) throw new ValidationError(`${where}: time_s must be a positive whole number of seconds`);
  if (s.time_s !== undefined && s.time_s > MAX_MANUAL_S) throw new ValidationError(`${where}: time_s ${s.time_s} is longer than the Cookidoo editor's 99 minutes (${MAX_MANUAL_S} s)`);
  const varoma = typeof s.temp === "string" && s.temp.trim().toLowerCase() === "varoma";
  if (typeof s.temp === "string" && !varoma) throw new ValidationError(`${where}: temperature must be a number (${ALLOWED_TEMPS_TEXT})`);
  if (varoma) assertManualVaroma(tools, where);
  if (typeof s.temp === "number" && !ALLOWED_TEMPS.has(s.temp)) throw new ValidationError(`${where}: temperature ${s.temp} °C is not allowed; use ${ALLOWED_TEMPS_TEXT}`);
  const speed = normalizeSpeed(String(s.speed));
  if (!speed) throw new ValidationError(`${where}: speed "${s.speed}" is not allowed; use ${ALLOWED_SPEEDS_TEXT}`);
  // Basis: the Cookidoo web editor disables speeds above 6 whenever a temperature is set.
  if (s.temp !== undefined && speed !== "soft" && Number(speed) > 6) {
    throw new ValidationError(`${where}: speed ${speed} with heat is not allowed; the Cookidoo web editor disables speeds above 6 when a temperature is set`);
  }
  const data: Record<string, unknown> = { ...(s.time_s !== undefined ? { time: s.time_s } : {}), speed };
  if (varoma) data.temperature = varomaTemperature(tools);
  else if (s.temp !== undefined) data.temperature = { value: String(s.temp), unit: "C" };
  if (s.reverse) data.direction = "CCW";
  return data;
}

const REVERSE_SYMBOL = "";
const SOFT_SYMBOL = "";

// German and English words for reverse and soft stirring in a label.
const REVERSE_WORD = /linkslauf|reverse/i;
const SOFT_WORD = /\b(?:soft|sanft\S*|gentle(?:\s+stir\S*)?)/i;

// Fill in the Thermomix symbols as official recipes write them, e.g.
// "20 Min./120°C//Stufe " (r784904). Claude may write readable
// text ("Linkslauf", "Stufe soft") or leave the symbol out.
function normalizeLabel(text: string, opts: { reverse?: boolean; soft?: boolean; speedWord?: string }): string {
  const speedWord = opts.speedWord ?? GERMAN.speed;
  let out = text;
  if (opts.reverse && !out.includes(REVERSE_SYMBOL)) {
    if (REVERSE_WORD.test(out)) out = out.replace(REVERSE_WORD, REVERSE_SYMBOL);
    else if (out.includes("//")) out = out.replace("//", `/${REVERSE_SYMBOL}/`);
    else if (/Stufe|speed/i.test(out)) out = out.replace(/Stufe|speed/i, (m) => `${REVERSE_SYMBOL}/${m}`);
    else out = `${out}/${REVERSE_SYMBOL}`;
  }
  if (opts.soft && !out.includes(SOFT_SYMBOL)) {
    const speedPart = /(Stufe|speed)(?:\s+(?:\d+(?:[.,]\d+)?|soft|sanft\S*|gentle))?/i;
    if (speedPart.test(out)) out = out.replace(speedPart, (_m, word: string) => `${word} ${SOFT_SYMBOL}`);
    else if (SOFT_WORD.test(out)) out = out.replace(SOFT_WORD, `${speedWord} ${SOFT_SYMBOL}`);
    else out = `${out}/${speedWord} ${SOFT_SYMBOL}`;
  }
  return out;
}

// Checks that the label mentions the values, each next to its own unit (German or English),
// so "Stufe 5.5" does not count as speed 5 and the time's 5 does not count as speed 5.
// `original` is the text Claude sent, before the soft and reverse symbols were filled in.
function mismatchWarnings(s: SettingInput, where: string, original = s.text): string[] {
  const text = s.text.replace(/,/g, ".");
  // n, not followed by another digit or by a decimal other than .0 ("Stufe 1.0" is speed 1).
  const num = (n: number | string) => `(?<![0-9.])${String(n).replace(".", "\\.")}(?![0-9])(?!\\.[1-9])`;
  const has = (pattern: string) => new RegExp(pattern, "i").test(text);
  const out: string[] = [];
  const speed = normalizeSpeed(String(s.speed));
  if (speed && speed !== "soft" && !has(`(?:stufe|speed)[^0-9]{0,12}${num(speed)}`)) out.push(`${where}: setting text "${s.text}" does not mention speed ${speed}`);
  if (typeof s.temp === "number" && !has(`${num(s.temp)}\\s*°`)) out.push(`${where}: setting text "${s.text}" does not mention ${s.temp} °C`);
  if (typeof s.temp === "string" && !/varoma/i.test(s.text)) out.push(`${where}: setting text "${s.text}" does not mention Varoma`);
  if (speed === "soft" && /(?:stufe|speed)\s*\d/i.test(original)) {
    out.push(`${where}: setting text "${original}" names a speed number, but speed is soft; the label now shows soft stirring`);
  }
  const unit = `\\s*(?:min|sek|sec|s\\b)`;
  const minutes = Math.floor((s.time_s ?? 0) / 60);
  const seconds = (s.time_s ?? 0) % 60;
  const timeOk =
    s.time_s === undefined ||
    has(num(s.time_s) + unit) ||
    (minutes > 0 && has(num(minutes) + unit) && (seconds === 0 || has(num(seconds) + unit)));
  if (!timeOk) out.push(`${where}: setting text "${s.text}" does not mention the time (${s.time_s} s)`);
  // The flags drive the machine; the words only label it. Catch labels that promise what the flags don't set.
  if (!s.reverse && (REVERSE_WORD.test(s.text) || s.text.includes(REVERSE_SYMBOL))) {
    out.push(`${where}: setting text "${s.text}" says reverse, but reverse is not set; add "reverse": true or remove the word`);
  }
  if (speed !== "soft" && (SOFT_WORD.test(s.text) || s.text.includes(SOFT_SYMBOL))) {
    out.push(`${where}: setting text "${s.text}" says soft stirring, but speed is ${speed}; use "speed": "soft" or remove the word`);
  }
  return out;
}

// Builds Cookidoo steps (text plus annotations) and warnings; throws ValidationError on bad input.
export function buildSteps(steps: StepInput[], ingredients: string[], options: BuildOptions = {}): BuildResult {
  const labels = options.labels ?? GERMAN;
  const tools = options.tools ?? DEFAULT_DEVICES;
  if (steps.length === 0) throw new ValidationError("A recipe needs at least one step");
  const known = new Set(ingredients);
  const warnings: string[] = [];
  const built = steps.map((step, i) => {
    const where = `Step ${i + 1}`;
    if (step.parts.length === 0) throw new ValidationError(`${where} has no parts`);
    let text = "";
    const annotations: RecipeAnnotation[] = [];
    step.parts.forEach((part, j) => {
      const at = `${where}, part ${j + 1}`;
      if ("ingredient" in part) {
        if (!known.has(part.ingredient)) {
          const hint = closest(part.ingredient, ingredients);
          throw new ValidationError(`${at}: ingredient "${part.ingredient}" is not in the ingredient list${hint ? `; closest is "${hint}"` : ""}. Chips must match an ingredient line exactly.`);
        }
        const chip = part.text ?? part.ingredient;
        if (chip.trim() === "") throw new ValidationError(`${at}: chip text must not be empty`);
        // Offsets and lengths are UTF-16 code units, which is what String.length counts;
        // the Thermomix symbols are single BMP private-use characters, so each counts as 1.
        annotations.push({ type: "INGREDIENT", data: { description: part.weight ? { text: part.ingredient, annotations: [weightAnnotation(part.ingredient, part.weight, at)] } : part.ingredient }, position: { offset: text.length, length: chip.length } });
        text += chip;
      } else if ("mode" in part) {
        assertModeOnDevices(part.mode.name, tools, at);
        const mode = buildMode(part.mode, labels, at);
        annotations.push({ type: "MODE", name: part.mode.name, ...(mode.data ? { data: mode.data } : {}), position: { offset: text.length, length: mode.label.length } });
        text += mode.label;
      } else if ("setting" in part) {
        const data = settingData(part.setting, at, tools);
        const label = normalizeLabel(part.setting.text, { reverse: part.setting.reverse, soft: data.speed === "soft", speedWord: labels.speed });
        warnings.push(...mismatchWarnings({ ...part.setting, text: label }, at, part.setting.text));
        annotations.push({ type: "TTS", data, position: { offset: text.length, length: label.length } });
        text += label;
      } else {
        text += part.text;
      }
    });
    if (text.trim() === "") throw new ValidationError(`${where} has no text`);
    const actions = annotations.filter((a) => a.type !== "INGREDIENT").length;
    if (actions > 1) {
      warnings.push(`${where} has ${actions} cooking actions; recommended: one action per step (e.g. mix in one step, cook in the next) so the TM7 screen stays short. Not required.`);
    }
    return { text, annotations };
  });
  return { steps: built, warnings };
}

// Inverse of buildSteps, so Claude can read a recipe and send it back edited.
export function stepToParts(step: RecipeStep): { parts: StepPart[]; other_annotations?: unknown[] } {
  const parts: StepPart[] = [];
  const other: unknown[] = [];
  // Same units as buildSteps: UTF-16 code units, so slicing step.text matches the offsets.
  let cursor = 0;
  for (const a of [...step.annotations].sort((x, y) => x.position.offset - y.position.offset)) {
    const { offset, length } = a.position;
    const mode = a.type === "MODE" ? modeFromAnnotation(a.name, a.data) : undefined;
    if (offset < cursor || (a.type !== "INGREDIENT" && a.type !== "TTS" && !mode)) {
      other.push(a);
      continue;
    }
    if (offset > cursor) parts.push({ text: step.text.slice(cursor, offset) });
    const covered = step.text.slice(offset, offset + length);
    const data = a.data ?? {};
    if (mode) {
      parts.push({ mode });
    } else if (a.type === "INGREDIENT") {
      const described = data.description as string | { text?: unknown } | undefined;
      const ingredient = String((typeof described === "object" ? described.text : described) ?? covered);
      const weight = weightFromDescription(ingredient, data.description);
      parts.push({ ingredient, ...(covered === ingredient ? {} : { text: covered }), ...(weight ? { weight } : {}) });
    } else {
      const value = (data.temperature as { value?: unknown } | undefined)?.value;
      const temp = value === "varoma" ? "varoma" : value === undefined ? undefined : Number(value);
      parts.push({
        setting: {
          ...(data.time !== undefined ? { time_s: Number(data.time) } : {}),
          speed: String(data.speed),
          ...(temp === "varoma" || (temp !== undefined && Number.isFinite(temp)) ? { temp } : {}),
          ...(data.direction === "CCW" ? { reverse: true } : {}),
          text: covered,
        },
      });
    }
    cursor = offset + length;
  }
  if (cursor < step.text.length) parts.push({ text: step.text.slice(cursor) });
  return other.length ? { parts, other_annotations: other } : { parts };
}
