// Database migration (docs/07 §3.2): drizzle migrations, then the repeatable SQL
// (generated builtin-roles.sql, functions.sql, event partitions, generated security.sql). Runs as
// cc_migrator.
import fs from 'node:fs';
import path from 'node:path';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';

const SERVER_ROOT = path.resolve(import.meta.dirname, '../..');
export const MIGRATIONS_DIR = path.join(SERVER_ROOT, 'drizzle');
export const BUILTIN_ROLES_SQL = path.join(import.meta.dirname, 'sql', 'builtin-roles.sql');
export const FUNCTIONS_SQL = path.join(import.meta.dirname, 'sql', 'functions.sql');
export const SECURITY_SQL = path.join(import.meta.dirname, 'sql', 'security.sql');
/** months of event partitions created ahead */
const PARTITIONS_AHEAD = 3;

/**
 * The check runner's account (06 §16.12), on a cluster set up before it had one; infra/postgres/init
 * creates it on a new one. Runs as the superuser, before migrating: security.sql grants to it.
 */
export async function ensureCheckerRole(superUrl: string, password: string): Promise<void> {
  const client = new pg.Client({ connectionString: superUrl });
  await client.connect();
  try {
    const pw = client.escapeLiteral(password);
    await client.query(`do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'cc_checker') then
    create role cc_checker login password ${pw} nosuperuser nocreatedb nocreaterole nobypassrls;
  else
    alter role cc_checker login password ${pw};
  end if;
end $$`);
  } catch (e) {
    // another process made it between the look and the create
    if ((e as { code?: string }).code !== '23505' && (e as { code?: string }).code !== '42710')
      throw e;
  } finally {
    await client.end();
  }
}

export async function migrateDatabase(migratorUrl: string): Promise<void> {
  const client = new pg.Client({ connectionString: migratorUrl });
  await client.connect();
  try {
    await migrate(drizzle({ client, casing: 'snake_case' }), { migrationsFolder: MIGRATIONS_DIR });
    await client.query(fs.readFileSync(BUILTIN_ROLES_SQL, 'utf8'));
    await client.query(fs.readFileSync(FUNCTIONS_SQL, 'utf8'));
    await client.query('select cc_events_ensure_partitions($1)', [PARTITIONS_AHEAD]);
    await client.query(fs.readFileSync(SECURITY_SQL, 'utf8'));
  } finally {
    await client.end();
  }
}
