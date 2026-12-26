// AI 说的话（06 §11.3）：只认 `**加粗**`，其余（代码、列表、链接、HTML）都按原文显示。
// 手机端同一套规则在 apps/mobile/lib/core/ai_text.dart，改这里要一起改。

/** 代码块和行内代码先认出来、原样留着：里面的 `**` 是代码 */
const CODE_OR_BOLD = /```[\s\S]*?(?:```|$)|`[^`\n]+`|\*\*(?=[^\s*])([^\n]*?[^\s*])\*\*(?!\*)/g;

export interface AiTextPart {
  text: string;
  bold: boolean;
}

export function aiTextParts(text: string): AiTextPart[] {
  const parts: AiTextPart[] = [];
  let from = 0;
  for (const m of text.matchAll(CODE_OR_BOLD)) {
    if (m[1] === undefined) continue;
    if (m.index > from) parts.push({ text: text.slice(from, m.index), bold: false });
    parts.push({ text: m[1], bold: true });
    from = m.index + m[0].length;
  }
  if (from < text.length) parts.push({ text: text.slice(from), bold: false });
  return parts;
}

export function AiText({ text }: { text: string }) {
  return aiTextParts(text).map((x, i) => (x.bold ? <strong key={i}>{x.text}</strong> : x.text));
}
