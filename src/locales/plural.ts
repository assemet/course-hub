/** Shared by every language file: the entry type and plural helpers. */

export type Vars = Record<string, string | number>;

/** A text, or a function of the values passed to t() (for plurals). */
export type Entry = string | ((v: Vars) => string);

/** The `n` value passed to t(), as a number. */
export const num = (v: Vars) => Number(v.n ?? 0);

export function enPlural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

type ArForms = { zero: string; one: string; two: string; few: string; many: string; other: string };

const arRules = new Intl.PluralRules('ar');

/** Arabic has six plural forms; `{n}` in a form is replaced with the number. */
export function arPlural(n: number, forms: ArForms): string {
  const form = arRules.select(n) as keyof ArForms;
  return (forms[form] ?? forms.other).replace('{n}', String(n));
}
