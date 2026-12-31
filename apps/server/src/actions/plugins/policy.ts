// 谁能用上一个插件：说角色和部门的名字，页面给编号
import { InstallPolicy } from '@cloudcraft/core-protocol';
import { Type } from 'typebox';
import type { Tx } from '../../db/client.ts';
import { EVERYBODY } from '../../service/install-policy.ts';
import { ORG_UNIT, ROLE } from '../members/targets.ts';
import { idsOf } from './targets.ts';

const names = (description: string) =>
  Type.Optional(
    Type.Array(Type.String({ minLength: 1, maxLength: 200 }), { maxItems: 200, description }),
  );
export const PolicyFields = {
  mode: Type.Optional({
    ...InstallPolicy.properties.mode,
    description: 'auto 替选中的人装好，self 选中的人自己在市场里装；人没说就不写',
  }),
  roles: names('给哪些角色，用人说的名字；空的数组是不按角色挑；人没说就不写'),
  departments: names('给哪些部门，用人说的名字；空的数组是不按部门挑；人没说就不写'),
};

/** 没说的照原来；角色和部门都空就是所有人 */
export async function policyAsked(
  tx: Tx,
  now: InstallPolicy | null,
  a: { mode?: InstallPolicy['mode']; roles?: string[]; departments?: string[] },
): Promise<InstallPolicy> {
  const was = now ?? EVERYBODY;
  return {
    mode: a.mode ?? was.mode,
    role_ids: a.roles ? await idsOf(tx, ROLE, a.roles) : was.role_ids,
    department_ids: a.departments ? await idsOf(tx, ORG_UNIT, a.departments) : was.department_ids,
  };
}
