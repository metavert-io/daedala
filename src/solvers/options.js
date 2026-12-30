// For page modules that take their settings as an object: one they do not have stops the run, so a misspelt name is never passed over.
//   function createThing({ size = 1, ...rest }) { refuse('createThing', rest); }        for its own settings
//   coats.forEach(c => refuse('createGlass: a coat', c, ['glass', 'from', 'to']))       for an object among them
export function refuse(what, given, known = []) {
  const extra = Object.keys(given ?? {}).filter(k => !known.includes(k));
  if (extra.length) throw new Error(`${what} has no option '${extra[0]}'${known.length ? ` (it has ${known.join(', ')})` : ''}`);
}
