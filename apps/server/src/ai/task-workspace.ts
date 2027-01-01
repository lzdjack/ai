// 任务工作区里的仓库（docs/06 §16.2 D4、D6，§16.13；AC6-2）：任务的电脑第一次被用时，系统先把任务的仓库经 Git
// 代理检出到工作目录、切到任务自己的分支，AI 再用。电脑里没有仓库的凭据，只有这个任务的令牌（放在每个仓库自己的
// git 配置里，只能推任务分支，任务结束就失效）；分支在远端已有（电脑的盘没了、重建过）就接着它。脚本可以重复跑：
// 已经检出的只换令牌。检出后按锁文件装一次依赖（§16.13），装不上不拦着干活，只告诉 AI。
import type { TaskGit } from '../service/vault.ts';

export const shellQuote = (s: string) => `'${s.replaceAll("'", `'\\''`)}'`;
const q = shellQuote;

/** 代码目录的仓库推到哪：任务文件夹里的暂存仓库，每个仓库一个（相对任务文件夹） */
export const HOLDING = '.cc-outbox';
export const holdingOf = (g: TaskGit, repoId: string): string =>
  `${HOLDING}/${g.repos.find((r) => r.repo_id === repoId)!.dir}.git`;

/** 检出脚本：`server` 是电脑里看到的服务端地址（经中继） */
export function checkoutScript(g: TaskGit, server: string): string {
  const b = q(g.branch);
  const lines = ['set -e', 'export GIT_TERMINAL_PROMPT=0'];
  g.repos.forEach((r) => {
    const d = q(r.dir);
    // a code folder (AC6-7f): fetched from as it is; pushes go to the holding repository in the task's
    // folder, and the system takes them on to the folder when the change is handed in
    const local = 'local_path' in r;
    const h = local ? '' : q(r.header);
    const url = q(local ? `file://${r.local_path}` : `${server}${r.url_path}`);
    const hold = q(`${HOLDING}/${r.dir}.git`);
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
            `  echo ${q(`../../../${r.dir}/.git/objects`)} > ${hold}/objects/info/alternates`,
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
      `echo "ready ${r.dir} $(git -C ${d} rev-parse HEAD)"`,
    );
  });
  return lines.join('\n');
}

/**
 * 检出后替每个仓库装依赖：严格按锁文件，不跑依赖包自带的脚本（和执行器的准备阶段一样，§5.3）。每个仓库只试一次，
 * 记在它的 .git 里；已经有 node_modules 的不动。每个仓库写一行 `deps ok|failed <文件夹>`，失败的后面跟原因。
 */
export function depsScript(g: TaskGit): string {
  return g.repos
    .map((r) => {
      const d = q(r.dir);
      return [
        `if [ -f ${d}/package.json ] && [ ! -e ${d}/node_modules ] && [ ! -e ${d}/.git/cc-deps ]; then`,
        '  set --',
        `  if [ -f ${d}/pnpm-lock.yaml ]; then set -- pnpm install --frozen-lockfile --ignore-scripts --reporter=append-only`,
        `  elif [ -f ${d}/package-lock.json ]; then set -- npm ci --ignore-scripts --no-audit --no-fund`,
        `  elif [ -f ${d}/yarn.lock ]; then set -- yarn install --frozen-lockfile --ignore-scripts --non-interactive`,
        '  fi',
        '  if [ $# -gt 0 ]; then',
        // the repository may not ignore it, and the AI commits with `git add .`
        `    mkdir -p ${d}/.git/info && echo node_modules >> ${d}/.git/info/exclude`,
        `    if (cd ${d} && "$@") > ${d}/.git/cc-deps 2>&1 < /dev/null; then echo ${q(`deps ok ${r.dir}`)}`,
        '    else',
        `      rm -rf ${d}/node_modules`,
        `      echo ${q(`deps failed ${r.dir}`)}`,
        `      tail -n 5 ${d}/.git/cc-deps | cut -c1-300`,
        '    fi',
        '  fi',
        'fi',
      ].join('\n');
    })
    .join('\n');
}

/** 依赖装得怎么样，告诉模型；没装完就到点的（`done` 为假）也算没装上 */
export function depsNote(out: string, done: boolean): string {
  const lines = out.split('\n');
  const of = (how: string) =>
    lines
      .flatMap((l) => (l.startsWith(`deps ${how} `) ? [`${l.slice(`deps ${how} `.length)}/`] : []))
      .join(', ');
  const ok = of('ok');
  const failed = of('failed');
  const notes: string[] = [];
  if (ok)
    notes.push(
      `Dependencies are installed from the lockfile, without their install scripts, in: ${ok}.`,
    );
  if (failed) notes.push(`Dependencies could not be installed in: ${failed}.`);
  if (!done)
    notes.push(
      'Installing the dependencies took too long and was stopped; a node_modules not named above is incomplete.',
    );
  if (failed || !done)
    notes.push(
      'Do not spend time on installing them yourself: check what you can without them, and say in the result which tests you could not run.',
    );
  if (failed)
    notes.push(
      'What the package manager said:',
      lines
        .slice(lines.findIndex((l) => l.startsWith('deps failed ')) + 1)
        .join('\n')
        .trim(),
    );
  return notes.join('\n');
}

/** 第一次用电脑时告诉模型：仓库在哪、在哪条分支、只能推这条 */
export function checkoutNote(g: TaskGit): string {
  return [
    `This task's repositories are checked out in the working folder, on the task's own branch ${g.branch}:`,
    ...g.repos.map((r) => `- ${r.dir}/ (${r.path}, from ${r.default_branch})`),
    `Commit there and push with plain \`git push\`; only ${g.branch} can be pushed.`,
    ...(g.repos.some((r) => 'local_path' in r)
      ? [
          'They are code folders on this computer: the push goes to a holding copy here, and the system takes it into the folder when you hand the change in.',
        ]
      : []),
  ].join('\n');
}
