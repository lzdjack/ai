// 单点登录 (docs/06 §10.1, M3p): the definer functions that cross workspaces before anyone is signed
// in — the provider of a mail domain or of a /sso/<slug>/ address, putting the person in its
// workspace, and whether a password sign-in is refused for them.
import { sql } from 'drizzle-orm';
import type { Orm, Tx } from '../db/client.ts';

/** a provider as the definer function returns it: the table's columns (snake_case) and its domain */
export interface SsoProviderRow {
  id: string;
  workspace_id: string;
  name: string;
  protocol: 'oidc' | 'saml';
  domain_id: string;
  domain: string;
  slug: string;
  enabled: boolean;
  enforced: boolean;
  auto_join: boolean;
  oidc_issuer: string | null;
  oidc_client_id: string | null;
  oidc_secret_ciphertext: string | null;
  oidc_secret_wrapped_dek: string | null;
  saml_metadata_url: string | null;
  saml_metadata_xml: string | null;
}

/** the switched-on provider of a verified domain, or the one at a /sso/<slug>/ address (on or off) */
export async function lookupProvider(
  db: Orm | Tx,
  by: { domain: string } | { slug: string },
): Promise<SsoProviderRow | null> {
  const domain = 'domain' in by ? by.domain : null;
  const slug = 'slug' in by ? by.slug : null;
  const r = await db.execute<{ p: SsoProviderRow | null }>(
    sql`select app_sso_lookup(${domain}::text, ${slug}::text) as p`,
  );
  return r.rows[0]?.p ?? null;
}

/** after a sign-in: in the workspace already, let in now, or left outside */
export async function admitBySso(
  tx: Tx,
  providerId: string,
  userId: string,
): Promise<'member' | 'joined' | 'outside'> {
  const r = await tx.execute<{ s: 'member' | 'joined' | 'outside' }>(
    sql`select app_sso_admit(${providerId}::uuid, ${userId}::uuid) as s`,
  );
  return r.rows[0]!.s;
}

/** the domain whose 「必须用单点登录」 keeps this person from a password sign-in; null: none */
export async function ssoEnforcedDomain(db: Orm | Tx, userId: string): Promise<string | null> {
  const r = await db.execute<{ d: string | null }>(
    sql`select app_sso_enforced(${userId}::uuid) as d`,
  );
  return r.rows[0]?.d ?? null;
}
