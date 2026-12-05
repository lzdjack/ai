// Saying what a refused plugin call said (the plugin's own interfaces, plugin-app-frame.tsx).

/** What a refused call said: the plugin puts the code in front of the message. */
export function refusal(e: unknown): { code: string; text: string } {
  const x = e as { code?: string; message?: string; data?: { error?: string } };
  const said = x.data?.error;
  if (!said) return { code: x.code ?? '', text: x.message ?? String(e) };
  const m = /^([a-z_]+\.[a-z_]+): ([\s\S]*)$/.exec(said);
  return m ? { code: m[1]!, text: m[2]! } : { code: '', text: said };
}
