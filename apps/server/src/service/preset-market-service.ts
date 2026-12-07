// The deployment's own market (docs/06 §12.5, §12.7 第 5 条, M2w-4): CC_PLUGIN_MARKET is the address of a
// market file served over http(s), by default the official integrations service's. Its plugins are
// packages of nobody, public and certified (官方认证), under the ids the file gives; every workspace
// installs them like any. cc-sys reads it after start and then every CC_MARKET_SYNC_HOURS; a market
// that cannot be reached is read again a minute later and never holds the core up: only its plugins
// are missing until then. Read outside any transaction, written in one under an advisory lock, so
// several cc-sys processes take it once.
import { MARKET_FILE_LIMIT } from '@cloudcraft/core-protocol';
import { sql } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { urlAllowed, outboundDispatcher } from './outbound.ts';
import { apply, errText, fileOf, type FileRead, type Problem } from './plugin-market-service.ts';
import type { SourceSettings } from './source-service.ts';

const READ_TIMEOUT_MS = 30_000;

export interface PresetSync {
  /** whether the file was read and taken; false: read again soon */
  read: boolean;
  /** what was not taken, the file as a whole or one plugin of it */
  problems: Problem[];
}

/** The market file at the address: at most MARKET_FILE_LIMIT bytes, no redirect. */
async function readPreset(url: string): Promise<FileRead | { problem: Problem }> {
  if (!urlAllowed(url)) return { problem: { id: null, code: 'market.url_refused' } };
  let raw: string;
  try {
    const res = await fetch(url, {
      dispatcher: outboundDispatcher,
      redirect: 'error',
      signal: AbortSignal.timeout(READ_TIMEOUT_MS),
      headers: { accept: 'application/json' },
    } as RequestInit);
    if (!res.ok) {
      await res.body?.cancel();
      return {
        problem: { id: null, code: 'market.unreachable', params: { error: `HTTP ${res.status}` } },
      };
    }
    raw = await limited(res);
  } catch (e) {
    return { problem: { id: null, code: 'market.unreachable', params: { error: errText(e) } } };
  }
  const file = fileOf(raw);
  if ('code' in file) return { problem: file };
  // YAML files are a repository's: an address serves none
  const problems: Problem[] = file.plugins
    .filter((e) => e.kind === 'yaml')
    .map((e) => ({ id: e.id, code: 'market.no_source', params: { file: e.source } }));
  return { sha: '', file, sources: new Map(), problems };
}

async function limited(res: Response): Promise<string> {
  const reader = res.body!.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MARKET_FILE_LIMIT) {
      await reader.cancel();
      throw new Error(`larger than ${MARKET_FILE_LIMIT} bytes`);
    }
    parts.push(value);
  }
  return Buffer.concat(parts).toString('utf8');
}

/** Reads the deployment's market once and takes what it lists. */
export async function syncPresetMarket(db: Db, s: SourceSettings): Promise<PresetSync> {
  if (!s.presetMarket) return { read: true, problems: [] };
  const read = await readPreset(s.presetMarket);
  if ('problem' in read) return { read: false, problems: [read.problem] };
  const problems = await db.orm.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('cc:preset-market'))`);
    return apply(tx, { m: null, ctx: null }, read);
  });
  return { read: true, problems };
}
