// The one rule for every command line that trusts a project or a plugin (which ones do: argv.js trusts, from which the
// console asks first and MCP refuses): what it will trust is shown first, then the person says yes, and only then is
// anything written (a manifest, a lockfile, a project's or a plugin's files, the trust stores).
//
//   the review   a project's: the commands, scenes and plugins it runs, and the npm scripts its commands run (project/
//                trust.js reviewLines); a plugin's: its source, its files and their hash, what it contributes and which
//                files changed since it was last trusted (plugins/cli.js reviewText). Shown on the command's output, or,
//                with --json, in its one answer.
//   the yes      answered at a [y/N] question when the command runs in a terminal (its output the terminal's, not
//                --json), or given on the command line: --yes (for `plugin add` and `plugin install`, --trust, which has
//                always been that answer there). The console asks in its dialog and passes the answer on as --yes.
//   no yes       nothing is written, and the answer says how: { ok: true, trusted: false, needs: 'yes', review }.
import { createInterface } from 'node:readline';
import { DaedalaError } from '../errors.js';
import { saysYes, trusts } from './argv.js';

// c: the command line as argv.js commandOf reads it ({ cmd, sub, words, opts, kind }). review: the text to show (not with
// --json, whose answer carries the review). question: what the [y/N] asks. say(text): prints a line on the command's
// output. interactive: that output is the person's terminal (not a capture: the console's in-process runs, MCP). ask: the
// question itself (tests give their own). Resolves true when the person said yes.
export async function consent(c, { review, question, say, interactive = false, ask = askYes }) {
  const json = !!c?.opts?.json;
  if (!json && review) say(review);
  if (saysYes(c)) {
    // (a command line that answers yes is one the console asks about first and MCP refuses: argv.js trusts lists it)
    if (!trusts(c)) throw new DaedalaError('crash', `\`daedala ${(c.words ?? []).join(' ')}\` answers yes to trusting, but argv.js trusts does not say it trusts: the console would not ask first.`);
    return true;
  }
  if (json || !interactive || !process.stdin.isTTY || !process.stdout.isTTY) return false;
  return ask(question);
}

export async function askYes(question) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = await new Promise(res => { rl.once('close', () => res('')); rl.question(`${question} [y/N] `, res); });
    return /^y(es)?$/i.test(String(answer).trim());
  } finally { rl.close(); }
}
