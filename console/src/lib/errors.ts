// Errors in plain words: what went wrong and what to do, for the codes people meet most. Anything else shows the CLI's own
// message and hint (they are written for people too); technical details (stacks) stay behind a disclosure.
export type Err = { code?: string; message?: string; hint?: string; node?: string; op?: string; details?: unknown } | null | undefined;

const PLAIN: Record<string, (e: NonNullable<Err>) => { message: string; hint?: string }> = {
  bad_graph_file: e => ({ message: `${fileOf(e.message) ?? 'That file'} is not a scene: it has no graph as its default export (it is probably a helper other scenes import).`, hint: 'Pick a scene file; a scene ends with export default graph(\'name\', g => { ... }).' }),
  graph_not_found: () => ({ message: 'The scene file is not there any more.', hint: 'It may have been moved or renamed; reload the project.' }),
  graph_load_failed: e => ({ message: `The scene could not be loaded: ${shortMsg(e.message)}`, hint: e.hint ?? 'Run the command shown with Copy as CLI in a terminal for the whole error.' }),
  not_cooked: () => ({ message: 'This node has not been cooked with its current settings yet.', hint: 'Cook it, then look again.' }),
  signed_out: () => ({ message: 'This browser is not signed in to the console any more.', hint: 'Pair it again from the sign-in page.' }),
  no_result: e => ({ message: 'The command ended without an answer.', hint: e.hint ?? 'Run it in a terminal (Copy as CLI) to see what it printed.' }),
  spawn_failed: () => ({ message: 'The console could not start the command.', hint: 'Check that Node is installed where the console runs.' }),
  cancelled: () => ({ message: 'Cancelled.' }),
  crash: e => ({ message: `Daedala hit an unexpected problem: ${shortMsg(e.message)}`, hint: 'This is a bug: the details below help to report it.' }),
};
const fileOf = (m?: string) => m?.match(/(\S+\.(?:ts|js|mjs))/)?.[1]?.split('/').slice(-2).join('/');
const shortMsg = (m?: string) => (m ?? '').split('\n')[0].slice(0, 240);

export function plain(e: Err): { message: string; hint?: string; code?: string; technical?: string } | null {
  if (!e) return null;
  const f = e.code ? PLAIN[e.code] : undefined;
  const p = f ? f(e) : { message: shortMsg(e.message) || 'Something went wrong.', hint: e.hint };
  const stack = (e.details as { stack?: string } | undefined)?.stack;
  const technical = [e.code, f ? e.message : null, stack].filter(Boolean).join('\n') || undefined;
  return { ...p, code: e.code, technical };
}
