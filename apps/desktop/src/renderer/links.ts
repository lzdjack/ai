// `cloudcraft://` links opened from outside or from a clicked notice, by kind (06 §10.1): one
// subscription to the host, so a link that came before its screen was up (a cold start from a link)
// waits for whoever handles that kind instead of going to the first listener of any kind.
import { parseDeepLink, type DeepLink } from '@cloudcraft/core-protocol';
import { host } from './host.ts';

type Kind = DeepLink['kind'];
type Of<K extends Kind> = Extract<DeepLink, { kind: K }>;

const handlers = new Map<Kind, Set<(l: DeepLink) => void>>();
const waiting: DeepLink[] = [];

if (host.notifications_deepLink.available)
  host.notifications_deepLink.onOpenLink((raw) => {
    const link = parseDeepLink(raw);
    if (!link) return;
    const hs = handlers.get(link.kind);
    if (hs?.size) for (const h of hs) h(link);
    else waiting.push(link);
  });

export function onLink<K extends Kind>(kind: K, fn: (link: Of<K>) => void): () => void {
  const h = fn as (l: DeepLink) => void;
  const hs = handlers.get(kind) ?? new Set();
  handlers.set(kind, hs);
  hs.add(h);
  for (let i = 0; i < waiting.length;) {
    if (waiting[i]!.kind === kind) h(waiting.splice(i, 1)[0]!);
    else i++;
  }
  return () => void hs.delete(h);
}
