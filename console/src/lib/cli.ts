// The command line a console action stands for, as the user would type it ("Copy as CLI").
const SAFE = /^[A-Za-z0-9_\-+=.,/:@%^]+$/;
export const quote = (a: string) => (SAFE.test(a) ? a : `'${a.replace(/'/g, `'\\''`)}'`);
export function cli(argv: string[], { cwd }: { cwd?: string | null } = {}) {
  const line = ['daedala', ...argv.filter(a => a !== '--json')].map(quote).join(' ');
  return cwd ? `cd ${quote(cwd)} && ${line}` : line;
}
// a path relative to the project when it is inside it (shorter commands to copy)
export function rel(root: string, p: string) { return p.startsWith(root + '/') ? p.slice(root.length + 1) : p; }
