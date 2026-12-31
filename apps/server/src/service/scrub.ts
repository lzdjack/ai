// Taking secrets out of what goes to people and models (docs/06 §16.2 D9).

/** What a secret is replaced with. */
export const HIDDEN = '[hidden]';

/** Shorter than this it is not told apart from ordinary words, and taking it out would garble the answer. */
const MIN_SECRET = 6;

/** Every occurrence of the given values taken out, wherever in `x` they stand. */
export function scrub<T>(x: T, secrets: string[]): T {
  const known = [...new Set(secrets)]
    .filter((v) => v.length >= MIN_SECRET)
    .sort((a, b) => b.length - a.length);
  if (!known.length) return x;
  const text = JSON.stringify(x);
  let out = text;
  // as it stands inside a JSON string, so a value with quotes or line breaks is found too
  for (const v of known) out = out.split(JSON.stringify(v).slice(1, -1)).join(HIDDEN);
  return out === text ? x : (JSON.parse(out) as T);
}
