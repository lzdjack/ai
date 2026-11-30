// People's notes to a running AI step (docs/06 §5.5 messages): handed to the engine mid-run when it
// can be steered; for one that cannot, the host tool server puts them after its next answer and holds
// the finishing tools until then. The model answers each with ack_supplement; one it read and did not
// answer for two turns is named once more. A note the step already knows is not handed on again.
import type { SupplementAck } from '@cloudcraft/core-protocol';
import { ACK_SUPPLEMENT, type AckSupplement } from '@cloudcraft/mcp-tool-host';

export interface Supplement {
  id: string;
  text: string;
}

/** turns without an answer before a note is named again */
const REMIND_AFTER = 2;

export const supplementText = (s: Supplement) =>
  `<supplement id="${s.id}">\n${s.text.replace(/<\/?supplement[^>]*>/gi, '')}\n</supplement>`;

export class SupplementInbox {
  /** ids the model has been given */
  readonly given = new Set<string>();
  readonly #queued = new Map<string, Supplement>();
  readonly #open = new Map<string, { turns: number; reminded: boolean }>();
  readonly #report: (a: SupplementAck) => void;
  #steer: ((text: string) => Promise<void>) | null = null;

  /** @param first notes that are in the task already */
  constructor(first: Supplement[], report: (a: SupplementAck) => void) {
    this.#report = report;
    for (const s of first) this.#hand(s.id);
  }

  add(s: Supplement) {
    if (this.given.has(s.id) || this.#queued.has(s.id)) return;
    this.#queued.set(s.id, s);
    this.#flush();
  }

  /** While a run goes on: how to reach the engine, null when it ended or cannot be steered. */
  attach(steer: ((text: string) => Promise<void>) | null) {
    this.#steer = steer;
    this.#flush();
  }

  /** What could not be steered in; taken once. */
  takeQueued(): string[] {
    const out = [...this.#queued.values()];
    this.#queued.clear();
    for (const s of out) this.#hand(s.id);
    return out.map(supplementText);
  }

  turnEnded() {
    for (const [id, o] of this.#open) {
      o.turns += 1;
      if (o.turns < REMIND_AFTER || o.reminded || !this.#steer) continue;
      o.reminded = true;
      void this.#steer(`Answer supplement ${id} with ${ACK_SUPPLEMENT}, then go on.`).catch(
        () => {},
      );
    }
  }

  answered(a: AckSupplement) {
    this.#open.delete(a.id);
    this.#report({ id: a.id, status: a.adopted ? 'adopted' : 'declined', note: a.note });
  }

  #hand(id: string) {
    this.given.add(id);
    this.#open.set(id, { turns: 0, reminded: false });
    this.#report({ id, status: 'read' });
  }

  #flush() {
    const steer = this.#steer;
    if (!steer) return;
    for (const s of this.#queued.values()) {
      this.#queued.delete(s.id);
      // known before the engine has it: it may answer before steer() resolves
      this.given.add(s.id);
      steer(supplementText(s)).then(
        () => {
          // answered already: the answer stands
          if (!this.#open.has(s.id)) this.#open.set(s.id, { turns: 0, reminded: false });
          this.#report({ id: s.id, status: 'read' });
        },
        () => {
          this.given.delete(s.id);
          this.#queued.set(s.id, s);
        },
      );
    }
  }
}
