import { expect, it } from 'vitest';
import { resolutionFiles } from './release-map.ts';

// what `git show --remerge-diff` prints for a merge commit that resolved one conflict
const REMERGE = `diff --git a/l.ts b/l.ts
remerge CONFLICT (content): Merge conflict in l.ts
index 8a6a9a2..a69ada4 100644
--- a/l.ts
+++ b/l.ts
@@ -1,7 +1,3 @@
 a
-<<<<<<< d895aa6 (fix)
-return list.filter(visible)
-=======
-return list.sort(byName)
->>>>>>> d20d9f7 (test)
+return list.filter(visible).sort(byName)
 z
`;

it('解冲突的改动：去掉冲突标记，删掉的行标出是本单的还是目标分支的', () => {
  expect(resolutionFiles(REMERGE)).toEqual([
    {
      path: 'l.ts',
      add: 1,
      del: 2,
      lines: [
        { kind: 'ctx', text: 'a' },
        { kind: 'del', text: 'return list.filter(visible)', side: 'ours' },
        { kind: 'del', text: 'return list.sort(byName)', side: 'theirs' },
        { kind: 'add', text: 'return list.filter(visible).sort(byName)' },
        { kind: 'ctx', text: 'z' },
      ],
    },
  ]);
  expect(resolutionFiles('')).toEqual([]);
});
