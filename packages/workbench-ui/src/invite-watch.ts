// Recognising a copied invitation (06 §10.1, design PC-剪贴板识别邀请): when the client starts or
// comes back to the front it reads the clipboard quietly (never asking for permission), keeps only
// an invitation in this product's formats and hands that on — the rest of the text stays here. An
// invitation already answered (joined, ignored, closed, or one for a workspace the user is in) is
// remembered by its fingerprint only and never asked about again.
import { findInvitation } from '@cloudcraft/core-protocol';

/** where the fingerprints of answered invitations are kept (this device only) */
export interface SeenInvitations {
  load(): string[];
  save(fingerprints: string[]): void;
}

/** how many answered invitations are remembered: the oldest are dropped first */
const KEEP = 50;

/** SHA-256 of the invitation as sent to the server: the code or the link token itself is never stored */
export async function invitationFingerprint(invitation: string): Promise<string> {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(invitation));
  return Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, '0')).join('');
}

export interface InviteWatcher {
  /** looks at the clipboard once; calls onFound with a new invitation */
  check(): Promise<void>;
  /** the invitation was answered: it is not offered again */
  answered(invitation: string): Promise<void>;
  /** the card for it went away unanswered (signed out, switched account): it may be offered again */
  released(invitation: string): void;
}

export function createInviteWatcher(o: {
  /** null when the clipboard cannot be read without asking */
  read: () => Promise<string | null>;
  seen: SeenInvitations;
  onFound: (invitation: string) => void;
}): InviteWatcher {
  // the one on screen: coming back to the front while it is open does not offer it twice
  let showing: string | null = null;
  let busy = false;
  return {
    async check() {
      if (busy) return;
      busy = true;
      try {
        const text = await o.read().catch(() => null);
        const found = text ? findInvitation(text) : null;
        if (!found || found === showing) return;
        if (o.seen.load().includes(await invitationFingerprint(found))) return;
        showing = found;
        o.onFound(found);
      } finally {
        busy = false;
      }
    },
    async answered(invitation) {
      if (showing === invitation) showing = null;
      const fp = await invitationFingerprint(invitation);
      const list = o.seen.load().filter((x) => x !== fp);
      o.seen.save([...list, fp].slice(-KEEP));
    },
    released(invitation) {
      if (showing === invitation) showing = null;
    },
  };
}

/** The fingerprints in this browser's storage; storage blocked means nothing is remembered. */
export function storedSeenInvitations(key = 'cc.invite.seen'): SeenInvitations {
  return {
    load() {
      try {
        const v = JSON.parse(localStorage.getItem(key) ?? '[]') as unknown;
        return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
      } catch {
        return [];
      }
    },
    save(list) {
      try {
        localStorage.setItem(key, JSON.stringify(list));
      } catch {
        // blocked: the card may come back next time, which is harmless
      }
    },
  };
}
