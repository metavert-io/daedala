# Growth

![Gold veins branching over a dark glazed figure pierced by a hole, with beads and small white blossoms](thumbnail.jpg)

Something that grows. A vein network spreads over a dark ceramic figure with a hole through it, from three roots at its
foot: about 3,000 tips are routed to the roots by shortest paths over the surface, and the routes merge like rivers, the
trunks as wide as the tips they feed. The veins are drawn as gold tubes revealed by when each point is born, with a hot
front; the black glaze creeps out from them across the surface, beads (spores) gather along them, and small white blossoms
open at their ends. Time is a slider, and it loops: grow, hold, draw back to the roots.

## Run it

- **In the Daedala console:** open Growth. The first view bakes it and builds the page, then shows it at `/view/growth/`.
- **By hand**, in this folder:
  ```sh
  daedala bake                 # or: node bake.mjs   (writes web/public/data/)
  npx vite build web           # the page, to web/dist/ (any static server: paths are relative)
  npx vite preview web         # http://127.0.0.1:4442/
  npx vite web                 # or the dev server, with live reload, on the same port
  ```

URL switches: `?t=<s>` freezes the clock there, `?view=wide|mid|close` the tour's framing, `?cam=x,y,z,tx,ty,tz` a fixed
camera, `?notour`, `?blossoms=0..1`, `?bloom=<strength>`, `?dof=0`, `?bokeh=<scale>`, `?rot=<radians>` (where the figure's
turn starts), `?shot` (no text or controls).

## How it's made

**The figure** (`scenes/host.ts`) is blocked in the way a sculptor blocks a figure in clay: a heavy hip with a heel, a limb
that rises from it, arches over the top and comes down into it again (a closed loop of round cones, thick at the lower left,
thin over the top, twisting a little front to back), a shoulder where the arch turns down, and two shallow scoops. These are
signed distances (ellipsoids, round cones) joined by a polynomial smooth minimum, so they run into each other with broad
fillets, with a slow noise pressed into the surface. A `generate` evaluates the field on a 1.1 cm grid and finds its surface
(surface nets); `remesh` in voxel mode makes it one closed surface; a `wrangle` stands it on a softly flattened foot exactly
two metres tall; `remesh` in isotropic mode evens it out to 1.05 cm edges (60,356 points), the graph the veins are routed
over. The plinth is a `generate` lathe (a turned drum with a softened edge and a recessed foot, `scenes/set.ts`), and the
blossom is the `leaf` op's cherry blossom turned to face up.

**The growth** (`scenes/growth.ts`) routes veins over this figure:
- a `wrangle` writes a cost (veins prefer the valleys of a broad noise; fine noise makes them wander) and a tip density;
- `scatter` drops the tips by that density; a `wrangle` snaps them to the mesh and picks the roots, the points furthest out
  on three sides just above the foot, and a sparse 7% of the tips as arteries;
- `shortestpath` routes the arteries to the roots first; a `wrangle` makes their ground (and a 2.5 cm halo) cheaper, then
  `shortestpath` routes every tip, so later routes are drawn onto the arteries and the network merges;
- `smooth` relaxes the tree, and a `wrangle` lays it back onto the surface along the normal (it knows which way is out);
- a `wrangle` gives each point its birth (the length along the route from its root) and width (flow^0.4, Murray-like,
  softened along the veins);
- blossoms go at the vein ends (a `blast`, then a random number, size and a short delay); spores are 26,000 `scatter`
  points kept within a few centimetres of a vein, born after it passes; the surface's arrival is the nearest vein's birth
  plus four times the distance to it;
- the `occlusion` op measures how much sky each point of the figure sees (128 rays, with the plinth as an occluder).

**The bake** (`bake.mjs`) cooks those stages and writes raw little-endian arrays
(`vein_*`, `host_*`, `blossom_*`, `spore_*`, quantised to 16 bits where that is enough), with the plinth and the blossom
model as arrays too (`plinth_*`, `flower_*`) and 16-bit triangle indices where they fit. `meta.json` lists them, their
scales and the byte total for the loading bar.

**The page** (`web/src/main.js`; the shell is `web/src/shell.js`):
The veins are real seven-sided tubes built from the curves, revealed in the vertex shader by their birth, tapering at the
front and thickening behind it, with a hot amber front and slow pulses running out to the tips once grown. The figure's
material mixes a dry, unglazed grain into a wet black glaze with clearcoat as the arrival field passes, darkens next to
the veins and catches light spilled by the front; the occlusion darkens its folds and the hole. Spores and blossoms are
instanced, placed and turned in the shader; blossoms pop open (they are sorted by their random number, so the blossom
slider just changes how many are drawn). Depth of field follows the camera's distance, then bloom and a vignette. The tour
turns the figure slowly and pushes the camera in while it grows, and eases back out as it draws back.

Controls: **time** (drag; the button pauses), **blossoms** (the share of vein ends that open), **glow** (bloom strength),
**speed**, **depth of field**, the tour's framing (**wide**, **mid**, **close**) and **tour** (dragging the view stops it;
double-click resumes it).

Also here: `scenes/veins-ball.ts`, the smallest version of the idea: 600 tips over a lumpy ball drain to two roots along
the cheapest routes through a noise cost (`shortestpath`), swept into tubes as thick as the tips they feed. It is not
baked; render it with `daedala render scenes/veins-ball.ts veins --view persp --color width`.

## Change it

The params (`daedala params set tips=5000 roots=4 seed=11`, then `daedala bake`; the console's params view does the same):

| param | default | what it does |
|---|---|---|
| `tips` | 3200 | tips scattered over the figure, each routed to a root (200 to 12,000) |
| `roots` | 3 | where the veins start, spread round the foot (1 to 8) |
| `seed` | 7 | a different growth: the noise the veins follow, where the tips land, which become arteries |

To change the figure, edit the shapes in `scenes/host.ts` (`lobes`, `limb`, `scoops`, `blend`, `press`); its checks say if
it is no longer one closed surface with one hole. The veins' character is in `growth_fields` (how strongly they follow the
broad noise, how much they wander) and `artery_cost` (how strongly the network merges). The look is in `web/src/main.js`.

## Checks

`daedala test scenes` (about 19 s cold, 3 s cached):
- the figure is closed and manifold (`mesh.openEdges == 0`, no non-manifold edges), exactly two metres tall, with one hole
  through it and one piece (genus 1, from the `boolean` op's clean-up of it);
- the roots and tips are marked; every tip is reached; the routes merge (far fewer branches than tips); flow is conserved
  (what the roots carry is the number of ends); points come parents first and are born after their parents;
- relaxing moved the veins less than a centimetre off the surface, and every point was laid back onto it;
- there are blossoms and spores, with sizes in range; the whole surface is reached, no later than its nearest vein's birth
  plus the creep; the occlusion is within 0..1 and darker in the folds;
- the plinth is closed with its top at 2 cm; the blossom faces up and has its stamens;
- `veins-ball.ts`: every tip reached, the rivers merge.

## Bake time and size

The bake takes about 18 s from a cold cache on an M-series Mac mini (the figure's two remeshes about 9 s of it; `daedala
profile` shows the rest) and under 3 s cached. It writes 33 files, 3.05 MB.

## Files

```
daedala.json        the manifest: scenes, the bake, the page, the thumbnail
bake.mjs            cooks the scenes and writes web/public/data/ (git-ignored)
scenes/host.ts      the figure: smooth-blended signed distances, remeshed (checks: closed, genus 1)
scenes/growth.ts    the veins, blossoms, spores, arrival and occlusion (params tips, roots, seed)
scenes/set.ts       the plinth and the blossom model
scenes/veins-ball.ts  the small version: veins over a lumpy ball
web/index.html      the page
web/vite.config.js  its build (port 4442)
web/src/main.js     the viewer
web/src/shell.js    the shell every Daedala example shares (loading, about card, controls, clock, ?shot)
thumbnail.jpg       1280x720, from the built page
CREDITS.md
```
