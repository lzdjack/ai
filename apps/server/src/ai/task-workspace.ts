// 任务工作区里的仓库（docs/06 §16.2 D4、D6，§16.13；AC6-2）：任务的电脑第一次被用时，系统先把任务的仓库经 Git
// 代理检出到工作目录、切到任务自己的分支，AI 再用。电脑里没有仓库的凭据，只有这个任务的令牌（放在每个仓库自己的
// git 配置里，只能推任务分支，任务结束就失效）；分支在远端已有（电脑的盘没了、重建过）就接着它。脚本可以重复跑：
// 已经检出的只换令牌。
import type { TaskGit } from '../service/vault.ts';

/** 每个仓库放在工作目录下的哪个文件夹：取路径的最后一段，重名的用整条路径 */
export function repoDirs(paths: string[]): string[] {
  const last = paths.map((p) => p.split('/').pop()!);
  return paths.map((p, i) =>
    last.filter((x) => x === last[i]).length > 1 ? p.replaceAll('/', '-') : last[i]!,
  );
}

const q = (s: string) => `'${s.replaceAll("'", `'\\''`)}'`;

/** 代码目录的仓库推到哪：任务文件夹里的暂存仓库，每个仓库一个（相对任务文件夹） */
export const HOLDING = '.cc-outbox';
export const holdingOf = (g: TaskGit, repoId: string): string => {
  const i = g.repos.findIndex((r) => r.repo_id === repoId);
  return `${HOLDING}/${repoDirs(g.repos.map((r) => r.path))[i]!}.git`;
};

/** 检出脚本：`server` 是电脑里看到的服务端地址（经中继） */
export function checkoutScript(g: TaskGit, server: string): string {
  const dirs = repoDirs(g.repos.map((r) => r.path));
  const b = q(g.branch);
  const lines = ['set -e', 'export GIT_TERMINAL_PROMPT=0'];
  g.repos.forEach((r, i) => {
    const d = q(dirs[i]!);
    // a code folder (AC6-7f): fetched from as it is; pushes go to the holding repository in the task's
    // folder, and the system takes them on to the folder when the change is handed in
    const local = 'local_path' in r;
    const h = local ? '' : q(r.header);
    const url = q(local ? `file://${r.local_path}` : `${server}${r.url_path}`);
    const hold = q(`${HOLDING}/${dirs[i]!}.git`);
    lines.push(
      `if [ ! -d ${d}/.git ]; then`,
      `  rm -rf ${d}.cc-new`,
      `  git ${local ? '' : `-c http.extraHeader=${h} `}clone --quiet --branch ${q(r.default_branch)} ${url} ${d}.cc-new`,
      `  mv ${d}.cc-new ${d}`,
      'fi',
      `git -C ${d} remote set-url origin ${url}`,
      ...(local
        ? [
            `if [ ! -d ${hold} ]; then`,
            `  git init --quiet --bare ${hold}`,
            // from its own objects: the executor reads it too, where the folder may have another name
            `  echo ${q(`../../../${dirs[i]!}/.git/objects`)} > ${hold}/objects/info/alternates`,
            'fi',
            // ($PWD ends in a slash where the folder is a drive of the run's: Windows)
            `git -C ${d} remote set-url --push origin "\${PWD%/}/"${hold}`,
          ]
        : [`git -C ${d} config http.extraHeader ${h}`]),
      `git -C ${d} config user.name ${q(g.author.name)}`,
      `git -C ${d} config user.email ${q(g.author.email)}`,
      `if ! git -C ${d} rev-parse --verify --quiet refs/heads/${g.branch} >/dev/null; then`,
      `  if git -C ${d} ls-remote --exit-code --heads origin ${b} >/dev/null; then`,
      `    git -C ${d} fetch --quiet origin ${b}`,
      `    git -C ${d} checkout --quiet -b ${b} FETCH_HEAD`,
      ...(g.from
        ? [
            `  elif git -C ${d} ls-remote --exit-code --heads origin ${q(g.from)} >/dev/null; then`,
            `    git -C ${d} fetch --quiet origin ${q(g.from)}`,
            `    git -C ${d} checkout --quiet -b ${b} FETCH_HEAD`,
          ]
        : []),
      '  else',
      `    git -C ${d} checkout --quiet -b ${b}`,
      '  fi',
      // the task moved to another branch of its own (a port/ branch, 06 §6.5) and back
      `elif [ "$(git -C ${d} symbolic-ref --quiet --short HEAD)" != ${b} ]; then`,
      `  git -C ${d} checkout --quiet ${b}`,
      'fi',
      `git -C ${d} config branch.${g.branch}.remote origin`,
      `git -C ${d} config branch.${g.branch}.merge refs/heads/${g.branch}`,
      `echo "ready ${dirs[i]} $(git -C ${d} rev-parse HEAD)"`,
    );
  });
  return lines.join('\n');
}

/** 第一次用电脑时告诉模型：仓库在哪、在哪条分支、只能推这条 */
export function checkoutNote(g: TaskGit): string {
  const dirs = repoDirs(g.repos.map((r) => r.path));
  return [
    `This task's repositories are checked out in the working folder, on the task's own branch ${g.branch}:`,
    ...g.repos.map((r, i) => `- ${dirs[i]}/ (${r.path}, from ${r.default_branch})`),
    `Commit there and push with plain \`git push\`; only ${g.branch} can be pushed.`,
    ...(g.repos.some((r) => 'local_path' in r)
      ? [
          'They are code folders on this computer: the push goes to a holding copy here, and the system takes it into the folder when you hand the change in.',
        ]
      : []),
  ].join('\n');
}
