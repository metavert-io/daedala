// Type-checked by test/unit/types.test.js (tsc -p test/types/subpaths): a page that imports only Daedala's subpaths, never
// 'daedala' itself. Each is typed through its "types" condition (types/modules.d.ts), with every name its module exports,
// those of a declaration that exports several (collide's flags) and those a module re-exports included; a name a module
// does not export is an error.
import { createCollider, SOLID, STEP, RAY, ALL } from 'daedala/collide';
import { createCloth } from 'daedala/solvers/cloth';
import { TRACKS_VERSION } from 'daedala/tracks/format';
import { VERSION } from 'daedala/cache/format';
import { geoToDrawPieces, emptiesOf } from 'daedala/pieces';
import { hear } from 'daedala/sound';
import { writeTracks } from 'daedala/tracks/writer';
import daedalaVite from 'daedala/vite';
// @ts-expect-error: the cloth solver exports no such name
import { createClothe } from 'daedala/solvers/cloth';

const collider = createCollider({ leaf: 4 });
const flags: number = SOLID | STEP | RAY | ALL;
const cloth = createCloth;
const versions = [TRACKS_VERSION, VERSION];
const pieces = geoToDrawPieces(null, { by: 'mat' });
const empties = emptiesOf(null);
const heard = hear({ at: [0, 0, 0] }, { position: [1, 0, 0] });
// (a function with several destructured options: each parameter of its own name)
const tracks = writeTracks('out/tracks', { fps: 30, frames: 2, parts: [] }, { root: '.' });
const plugin = daedalaVite;
void [collider, flags, cloth, versions, pieces, empties, heard, tracks, plugin, createClothe];
