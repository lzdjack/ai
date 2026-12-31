import type { ActorPolicyView } from '@cloudcraft/core-protocol';
import type { Translate } from '@cloudcraft/ui-kit';

/** Names of a policy, as the settings write it: 修复人, 任何人, or the people it names. */
export function policyText(
  p: ActorPolicyView | undefined,
  people: Record<string, string>,
  t: Translate,
) {
  if (!p) return '';
  if (p.type === 'users')
    return (p.users ?? []).map((u) => people[u] ?? u).join(t('ob.list_sep')) || t('rel.nobody');
  return t(`rel.policy.${p.type}`);
}
