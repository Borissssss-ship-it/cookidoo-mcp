// Scaling ingredient lines for a different number of servings ("200 g Mehl" × 1,5 → "300 g Mehl").

const FRACTIONS: Record<string, number> = { "½": 0.5, "¼": 0.25, "¾": 0.75, "⅓": 1 / 3, "⅔": 2 / 3, "⅛": 0.125 };

// A number at the start: 2, 2,5, 2.5, 1/2, ½, 1 ½, or a range 2-3 / 2–3.
const NUMBER = String.raw`(?:\d+(?:[.,]\d+)?(?:\s*[½¼¾⅓⅔⅛])?|\d+\s*/\s*\d+|[½¼¾⅓⅔⅛])`;
const LEADING = new RegExp(`^(\\s*)(${NUMBER})(?:\\s*[-–]\\s*(${NUMBER}))?(?=\\s|$|[A-Za-zÄÖÜäöü])`);

function parse(token: string): number {
  const t = token.replace(/\s+/g, "");
  if (t.includes("/")) {
    const [a, b] = t.split("/").map(Number);
    return b ? a! / b : NaN;
  }
  const frac = [...t].find((c) => c in FRACTIONS);
  const whole = t.replace(/[½¼¾⅓⅔⅛]/g, "");
  return (whole ? Number(whole.replace(",", ".")) : 0) + (frac ? FRACTIONS[frac]! : 0);
}

// Rounded to what a recipe would write: whole numbers from 10, steps of 5 from 100, one decimal below 10.
export function formatAmount(v: number): string {
  let r: number;
  if (v >= 100) r = Math.round(v / 5) * 5;
  else if (v >= 10) r = Math.round(v);
  else r = Math.round(v * 10) / 10;
  if (r === 0) r = Math.round(v * 100) / 100 || v;
  return String(r).replace(".", ",");
}

// The line with its leading amount multiplied, or unchanged when it starts without a number.
export function scaleLine(line: string, factor: number): { line: string; scaled: boolean } {
  const m = LEADING.exec(line);
  if (!m) return { line, scaled: false };
  const from = parse(m[2]!);
  if (!Number.isFinite(from)) return { line, scaled: false };
  let amount = formatAmount(from * factor);
  if (m[3] !== undefined) {
    const to = parse(m[3]);
    if (!Number.isFinite(to)) return { line, scaled: false };
    amount = `${amount}-${formatAmount(to * factor)}`;
  }
  return { line: m[1] + amount + line.slice(m[0].length), scaled: true };
}
