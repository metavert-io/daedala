// For page modules that take their settings as an object: one they do not have stops the run, so a misspelt name is never passed over.
//   function createThing({ size = 1, ...rest }) { refuse('createThing', rest); }        for its own settings
//   coats.forEach(c => refuse('createGlass: a coat', c, ['glass', 'from', 'to']))       for an object among them
export function refuse(what, given, known = []) {
  const extra = Object.keys(given ?? {}).filter(k => !known.includes(k));
  if (extra.length) throw new Error(`${what} has no option '${extra[0]}'${known.length ? ` (it has ${known.join(', ')})` : ''}`);
}

// A solver's options checked by name (internal): an option it does not know, or cannot do as asked, stops the run rather than
// being left out without a word. Asked for by the caller through a solver's own checker (swe checkSWE, surfboard checkRide,
// surfline checkPlan), imported by name: a solver too old to know the option is too old to export the checker, and the import
// itself fails, where a flag among the options would have been ignored like the rest.
export function known(o, names, who) {
  const odd = Object.keys(o ?? {}).filter(k => o[k] !== undefined && !names.includes(k));
  if (odd.length) throw new Error(`${who}: no option ${odd.map(k => `'${k}'`).join(', ')} (it knows ${names.join(', ')})`);
  return o;
}
