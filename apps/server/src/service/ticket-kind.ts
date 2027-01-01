// 一件事是哪一种：固定 Bug、需求、其他（docs/10 §17.7），只当标记用。
import { TICKET_KINDS, type TicketKind } from '@cloudcraft/core-protocol';
import { tr } from './i18n.ts';
import { namedIn } from './named.ts';

export const kindName = (kind: string) => tr(`item_kind.${kind}.name`);

/** AI 填的是哪一种；认不出就当没填 */
export const kindSaid = (said: unknown): TicketKind | undefined =>
  TICKET_KINDS.find((k) => k === said);

/** 人说的是哪一种：编号、名字都认 */
export const kindIn = (said: string): TicketKind =>
  namedIn(
    TICKET_KINDS.map((id) => ({ id, name: kindName(id) })),
    said,
    'item_kind.named',
  ).id;

/** 告诉 AI 有哪几种、各是什么意思 */
export const kindLines = (): string[] => [
  'Kinds of ticket (hand in the code before the colon):',
  ...TICKET_KINDS.map((k) => `- ${k}: ${kindName(k)}. ${tr(`item_kind.${k}.hint`)}`),
];
