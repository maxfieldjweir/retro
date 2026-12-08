// Opaque identifiers.
//
// Card ids travel to every client, so they must NOT encode creation order —
// a sequential id would undo the shuffle at reveal and hint at who wrote what.
// Hence random ids, drawn from the injected RNG so tests stay deterministic.

const HEX = '0123456789abcdef';

export function makeId(random, length = 10) {
  let out = '';
  for (let i = 0; i < length; i += 1) {
    out += HEX[Math.min(15, Math.floor(random() * 16))];
  }
  return out;
}

export function uniqueId(random, taken, length = 10) {
  for (let attempt = 0; attempt < 1000; attempt += 1) {
    const id = makeId(random, length);
    if (!taken(id)) return id;
  }
  // Only reachable with a degenerate RNG; better to fail loudly than collide.
  throw new Error('exhausted attempts generating a unique id');
}
