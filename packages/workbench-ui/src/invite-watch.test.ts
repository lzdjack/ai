// Recognising a copied invitation (06 §10.1): only this product's formats, only the invitation goes
// on, and an answered one never comes back.
import { describe, expect, it } from 'vitest';
import {
  createInviteWatcher,
  invitationFingerprint,
  type SeenInvitations,
} from './invite-watch.ts';

const TOKEN = 'k3J9xQ2mZr8vT1bN5cW7yH4dF6gL0pAs';

function setup() {
  let clip: string | null = '';
  let stored: string[] = [];
  const found: string[] = [];
  const seen: SeenInvitations = { load: () => stored, save: (l) => void (stored = l) };
  const w = createInviteWatcher({ read: async () => clip, seen, onFound: (i) => found.push(i) });
  return {
    w,
    found,
    stored: () => stored,
    copy: (t: string | null) => void (clip = t),
  };
}

describe('剪贴板邀请识别（P10d）', () => {
  it('只认本产品的链接和口令，只交出邀请本身；看过的不重复弹，答复过的换设备前都不再问', async () => {
    const s = setup();
    // other things on the clipboard: nothing
    for (const t of [
      '明天下午三点开会',
      '#CC-1234-5678-ABCD#', // 0/1 are not in the code alphabet
      'https://example.com/join/short',
      'CC-8K4P-9M2X-Q7R5', // without the # marks
    ]) {
      s.copy(t);
      await s.w.check();
    }
    s.copy(null); // could not read without asking
    await s.w.check();
    expect(s.found).toEqual([]);

    // the share text from WeChat: the link's token goes on, not the text around it
    s.copy(
      `林某邀请你加入云匠「星辰研发中心」：https://cc.intra/join/${TOKEN} · 口令 #CC-8K4P-9M2X-Q7R5#`,
    );
    await s.w.check();
    expect(s.found).toEqual([TOKEN]);
    // back to the front while its card is open: not offered twice
    await s.w.check();
    expect(s.found).toEqual([TOKEN]);

    // ignored: the fingerprint is kept, never the token
    await s.w.answered(TOKEN);
    expect(s.stored()).toEqual([await invitationFingerprint(TOKEN)]);
    expect(JSON.stringify(s.stored())).not.toContain(TOKEN);
    await s.w.check();
    expect(s.found).toEqual([TOKEN]);

    // a short code on its own is a new one
    s.copy('口令 #CC-8K4P-9M2X-Q7R5#');
    await s.w.check();
    expect(s.found).toEqual([TOKEN, '#CC-8K4P-9M2X-Q7R5#']);
    // its card went away unanswered (switched account): offered again next time
    s.w.released('#CC-8K4P-9M2X-Q7R5#');
    await s.w.check();
    expect(s.found).toEqual([TOKEN, '#CC-8K4P-9M2X-Q7R5#', '#CC-8K4P-9M2X-Q7R5#']);
  });
});
