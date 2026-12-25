/**
 * The folder each repository is checked out into beside the others, which is also its name in an
 * execution plan. The last part of its path; one that comes later and whose name is taken goes by its
 * whole path (`other/lib` → `other-lib`), so what links to `../lib` keeps meaning the one that was there
 * first. Names that differ only in case are the same folder on Windows and macOS. `taken`: names
 * already given out.
 */
export function repoDirs(paths: string[], taken: string[] = []): string[] {
  const used = new Set(taken.map((x) => x.toLowerCase()));
  return paths.map((p) => {
    const whole = p.replace(/^\/+/, '').replaceAll('/', '-');
    let dir = p.split('/').pop()!;
    for (let n = 1; used.has(dir.toLowerCase()); n++) dir = n === 1 ? whole : `${whole}-${n}`;
    used.add(dir.toLowerCase());
    return dir;
  });
}
