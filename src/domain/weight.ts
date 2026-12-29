// The amount of an ingredient line as structured data: a VOLUME annotation nested in the chip's
// description. Shape as Cookidoo stores it in recipes copied from official ones; whether the TM7 uses it
// (to tick off weighed ingredients, say) is not confirmed, so it is only sent when asked for.

import { ValidationError } from "./errors.js";

export interface WeightInput {
  amount: number;
  amount_max?: number;
  unit: string;
}

interface VolumeAnnotation {
  type: "VOLUME";
  data: { amount: number; amountMax?: number; unit: string; unitText: string };
  position: { offset: number; length: number };
}

// "300 g Rüebli", "2,5 dl Rahm", "300-320 g Kartoffeln"
const LEADING = /^(\d+(?:[.,]\d+)?)(?:\s*[-–]\s*(\d+(?:[.,]\d+)?))?\s*(\p{L}+)(?=[\s,]|$)/u;

const toNumber = (s: string) => Number(s.replace(",", "."));

// Builds the annotation; throws when the weight and the line disagree, so data and text cannot differ.
export function weightAnnotation(line: string, w: WeightInput, where: string): VolumeAnnotation {
  const m = LEADING.exec(line);
  const max = w.amount_max ?? w.amount;
  if (!m || toNumber(m[1]!) !== w.amount || toNumber(m[2] ?? m[1]!) !== max || m[3] !== w.unit) {
    throw new ValidationError(`${where}: weight ${w.amount}${w.amount_max !== undefined ? `-${w.amount_max}` : ""} ${w.unit} does not match the start of the ingredient line "${line}"`);
  }
  return {
    type: "VOLUME",
    // Cookidoo leaves amountMax out unless the line gives a range.
    data: { amount: w.amount, ...(max !== w.amount ? { amountMax: max } : {}), unit: w.unit, unitText: w.unit },
    position: { offset: 0, length: m[0].length },
  };
}

// The amount at the start of an ingredient line, or undefined.
export function weightOfLine(line: string): WeightInput | undefined {
  const m = LEADING.exec(line);
  if (!m) return undefined;
  const amount = toNumber(m[1]!);
  const max = toNumber(m[2] ?? m[1]!);
  return { amount, ...(max !== amount ? { amount_max: max } : {}), unit: m[3]! };
}

// The weight of a line whose stored description carries a VOLUME annotation with the same amount.
// Taken from the line, so what is read can always be sent back; anything else reads as no weight.
export function weightFromDescription(line: string, description: unknown): WeightInput | undefined {
  const nested = (description as { annotations?: unknown } | null | undefined)?.annotations;
  if (!Array.isArray(nested)) return undefined;
  const data = nested.find((a) => a?.type === "VOLUME")?.data;
  const weight = weightOfLine(line);
  return weight && data?.amount === weight.amount ? weight : undefined;
}
