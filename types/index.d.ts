// Types for `import ... from 'daedala'`. The ops' settings are generated from their schemas into ./ops.d.ts
// (scripts/gen-types.mjs); this file is written by hand.
//
// Stability (0.x): `graph` and the builder (g.<op>, g.op, g.param, g.assert through its op, g.output, g.once, g.preset,
// g.get), `loadGraph`, `cook`, `DaedalaError` and its codes, `definePlugin`, `recordOutput` and the ops' settings are the
// stable surface: they change only with a minor version and a CHANGELOG entry. Everything else exported here is
// experimental and may change in any release; the page modules (daedala/solvers/*, daedala/nodes/*, daedala/collide,
// daedala/walk, daedala/pick, daedala/sound, daedala/cache, daedala/city, daedala/kit, daedala/pieces...) are experimental,
// declared in ./modules.d.ts (generated from their exports: every name each module exports, typed loosely) and found
// through each subpath's "types" condition, so `import { createCloth } from 'daedala/solvers/cloth'` type-checks alone.

/// <reference path="./modules.d.ts" />
import type { OpSettings, OpMethods } from './ops.js';
export type * from './ops.js';

// Vectors: a tuple of the right length; a plain number[] (a value kept in a variable) is accepted too, and its length is
// checked when the graph is built.
export type Vec2 = readonly [number, number] | readonly number[];
export type Vec3 = readonly [number, number, number] | readonly number[];
export type Vec4 = readonly [number, number, number, number] | readonly number[];
/** Code settings (wrangle, fieldwrangle, generate, kernel): a function Daedala calls with its own arguments. */
export type CodeFunction = (...args: any[]) => any;
/** An object setting: its fields are described by the op's docs (`daedala describe <op>`). */
export type SettingsObject = { readonly [key: string]: unknown };

/** A node of a graph: what g.<op>(...) returns, to pass as another node's input. */
export interface NodeRef {
  readonly name: string;
  readonly graph: Graph;
  toString(): string;
}
/** A node's input: a NodeRef, or the name of a node already in the graph. */
export type Input = NodeRef | string;
/** One input, or a list of them. */
export type Inputs = Input | readonly Input[];

export type ParamType = 'number' | 'int' | 'bool' | 'string' | 'enum' | 'vec2' | 'vec3' | 'vec4' | 'numbers' | 'strings';
export interface ParamSpec {
  type?: ParamType;
  default: unknown;
  min?: number;
  max?: number;
  step?: number;
  options?: readonly (string | number)[];
  doc?: string;
}

/** The graph builder a scene's function receives: a method per op, and a few of its own. */
export interface GraphBuilder extends OpMethods {
  /**
   * Any op by name, including a plugin's (`'contours:terrace'`). A core op's settings are type-checked; a plugin op's are
   * checked when the graph is built.
   */
  op<K extends string>(type: K, name: string, inputs?: Inputs | null, settings?: K extends keyof OpSettings ? OpSettings[K] : { [key: string]: unknown }): NodeRef;
  /** Run a builder only the first time in this graph and return what it returned. */
  once<T>(key: string, build: () => T): T;
  /** A node from a plugin's named settings for an op, the overrides merged over them. */
  preset(name: string, preset: string, inputs?: Inputs | null, overrides?: { [key: string]: unknown }): NodeRef;
  preset(name: string, preset: string, overrides?: { [key: string]: unknown }): NodeRef;
  /** Mark nodes as the graph's outputs (what a cook makes when no targets are given). */
  output(...nodes: (Input | readonly Input[])[]): void;
  /** A reference to a node already in the graph, by name. */
  get(name: string): NodeRef;
  /** A value from --set, the project's params file or the default, checked against its type and range. */
  param(name: string, spec: ParamSpec): any;
}

export declare class Graph {
  constructor(name: string, options?: GraphOptions);
  readonly name: string;
  /** The edition of Daedala's defaults its settings resolved through, fixed when it was built. */
  readonly edition: number;
  file: string | null;
  outputs: string[];
  readonly nodes: Map<string, { name: string; op: string; inputs: string[]; settings: { [key: string]: unknown } }>;
  readonly params: Map<string, ParamSpec & { value: unknown; from: 'default' | 'file' | 'set' }>;
  node(name: string): { name: string; op: string; inputs: string[]; settings: { [key: string]: unknown } };
  leaves(): string[];
  keys(): Map<string, string>;
  toJSON(): { graph: string; nodes: unknown[]; outputs: string[]; edition: number; params?: unknown[] };
}

/** How a graph is built: edition, the edition of Daedala's defaults its settings take (else its scene's project's). */
export interface GraphOptions { edition?: number }
/** A scene: `export default graph('name', g => { ... })`. */
export declare function graph(name: string, build: (g: GraphBuilder) => void, options?: GraphOptions): Graph;
export declare function graph(build: (g: GraphBuilder) => void, options?: GraphOptions): Graph;
export declare const ENGINE_VERSION: number;

/** Load a scene file (.ts, .js or .mjs) whose default export is a graph; edition: build it at that edition of Daedala's defaults (this load only), else its project's. */
export declare function loadGraph(file: string, options?: GraphOptions): Promise<Graph>;

export interface CookedNode { name: string; op: string; key: string; ms: number; cached: false | 'memory' | 'disk'; points: number; prims: number }
export interface AssertResult { node: string; ok: boolean; known?: string; checks?: { expect: string; ok: boolean }[]; values?: { [key: string]: unknown } }
export interface CookResult { values: Map<string, Geometry>; nodes: CookedNode[]; asserts: AssertResult[]; targets: string[] }
export interface CookOptions {
  /** Node names to make (default: the graph's outputs, or its leaves). */
  targets?: string[];
  /** Ignore every cache and cook everything again. */
  force?: boolean;
  /** Where the cache lives (default: the project's .daedala/cache). */
  cacheDir?: string;
  /** Record failed assertions and go on (as `daedala test` does). */
  keepGoing?: boolean;
  /**
   * Limits in place of GEO_LIMITS for every node of this cook (an op's own settings may still ask for more, never past
   * them); past them a cook fails with over_limit. `work` multiplies every op's work budget (WORK_LIMITS: the steps,
   * iterations and frames its settings ask for), at most 64; no setting or param reaches it.
   */
  limits?: { points?: number; prims?: number; vertices?: number; values?: number; chars?: number; work?: number };
  log?: (...args: unknown[]) => void;
}
export declare function cook(graph: Graph, options?: CookOptions): Promise<CookResult>;
export declare function clearMemo(): void;
export declare function cacheDirFor(graph: Graph): string;

/** A node's result: points, primitives, attributes, fields and frames. Experimental: its members may change. */
export declare class Geometry {
  readonly pointCount: number;
  readonly primCount: number;
  clone(): Geometry;
  validate(): void;
  [member: string]: any;
}
export declare class Field { constructor(o: { kind?: string; dims: number[]; origin?: number[]; dx?: number }); [member: string]: any }
export declare class AttribTable { [member: string]: any }
export declare function encode(geometry: Geometry): Uint8Array;
export declare function decode(bytes: Uint8Array): Geometry;
export declare function triangulate(...args: any[]): any;
export declare function stats(geometry: Geometry): { [key: string]: unknown };
/** A render's options: a view, or a camera of its own; a clip plane; one frame, or a filmstrip of several; checks drawn over. */
export interface RenderOptions {
  view?: 'persp' | 'top' | 'front' | 'side' | 'sheet';
  /** Pixels, whole; width x height x frames x nodes at most RENDER_LIMITS.pixels (2^26). Default 960 x 640. */
  width?: number;
  height?: number;
  /** False colour by this point attribute or volume layer (one scale over every geometry drawn). */
  color?: string;
  /** One recorded frame (negative: from the end). */
  frame?: number;
  /** A filmstrip: up to 16 frames, tiled in one picture and framed alike. */
  frames?: string | readonly number[];
  /** A checker texture through uv, this many squares across (1 to 1024). */
  checker?: number;
  /** A camera of its own: 'x,y,z,tx,ty,tz', or its eye and the point it looks at. Instead of the view. */
  cam?: string | { eye: Vec3; look: Vec3 };
  /** The camera's vertical field of view in degrees (5 to 150; 35). */
  fov?: number;
  /** Cut everything at an axis plane and keep one side: 'y<2.5', or { axis: 0 | 1 | 2, op, value }. */
  clip?: string | { axis: 0 | 1 | 2; op: '<' | '<=' | '>' | '>='; value: number };
  /** The edges drawn over the faces. */
  wireframe?: boolean;
  /** Faces coloured by their world normal (x red, y green, z blue). */
  normals?: boolean;
  /** The world's axes and a 1 m grid. */
  axes?: boolean;
}
export interface RenderResult { png: Uint8Array; width: number; height: number; views?: string[]; frames?: number[]; range?: { attrib: string; of: string; min: number; max: number } | null }
/** A PNG of a geometry, or of several drawn together (each in a tint of its own). */
export declare function render(geometry: Geometry | readonly Geometry[], options?: RenderOptions): Promise<RenderResult>;

/** A machine draw piece made from a geometry (daedala/solvers/machine-drawn's mesh piece). */
export interface DrawPiece { mesh: { vertices: number[]; indices: number[]; uvs?: number[] }; name?: string; look?: string; material?: string; collide?: boolean | 'hull' | 'decompose' | 'trimesh'; mass?: number; density?: number; at?: Vec3; rotate?: Vec3; quat?: Vec4 }
/** A geometry's polygons as machine draw pieces: one a group of its prims, by `by` (default mat, else part, else one piece). */
export declare function geoToDrawPieces(geometry: Geometry, options?: { by?: string; only?: string | readonly string[]; frame?: { at?: Vec3; quat?: Vec4 }; origin?: Vec3; material?: string; collide?: boolean | 'hull' | 'decompose' | 'trimesh'; look?: string; mass?: number; density?: number; at?: Vec3; rotate?: Vec3; quat?: Vec4 }): DrawPiece[];
/** A loaded model's empties (detail.load.empties) by name: each { position, quat, scale, extras? }, a copy. */
export declare function emptiesOf(geometry: Geometry): { [name: string]: { position: [number, number, number]; quat: [number, number, number, number]; scale: [number, number, number]; extras?: unknown } };

/** Every failure: a stable code, the node and op it happened in, a message and a hint. Codes are never renamed. */
export declare class DaedalaError extends Error {
  constructor(code: string, message: string, extra?: { node?: string; op?: string; hint?: string; details?: unknown });
  readonly code: string;
  node?: string;
  op?: string;
  hint?: string;
  details?: any;
  toJSON(): { code: string; message: string; node?: string; op?: string; hint?: string; details?: unknown };
}

/** Record that a file was made from nodes (a NodeRef, a list, a graph, { graph, nodes } or cache keys). Never throws. */
export declare function recordOutput(file: string, from: unknown, options?: { hash?: boolean; note?: string }): unknown;
export declare function setParamOverrides(values: { [name: string]: unknown }): void;

/** Editions of Daedala's defaults (daedala.json's "edition"): the newest, and what each turns on. */
export declare const LATEST_EDITION: number;
export declare const EDITIONS: { readonly [edition: number]: string };
/** The edition of the project holding a file or folder (the nearest project: a nested one is never its enclosing one's): its daedala.json's, 1 for a project without one, the newest for a loose file. */
export declare function editionAt(start: string): { edition: number; root: string | null; from: 'manifest' | 'missing' | 'project' | 'loose' };
/** The default a setting's spec gives at an edition: its editions' value for the highest edition at or below, else its default. */
export declare function editionDefault(spec: { default?: unknown; editions?: { [edition: number]: unknown } }, edition: number): unknown;

/** A plugin: ops, page modules, commands, presets and checks. The module's default export. */
export interface PluginSpec {
  name: string;
  version: string;
  description?: string;
  homepage?: string;
  license?: string;
  author?: string;
  requires?: { daedala?: string };
  ops?: readonly unknown[];
  solvers?: { [name: string]: string };
  nodes?: { [name: string]: string };
  commands?: { [name: string]: { summary: string; run: (args: { _: string[]; flags: { [k: string]: unknown }; argv: string[] }, ctx: { root: string; json: boolean; log: (...a: unknown[]) => void }) => unknown } };
  presets?: { [name: string]: { op: string; settings: { [key: string]: unknown }; summary?: string } };
  checks?: readonly string[];
  [field: string]: unknown;
}
export declare function definePlugin<T extends PluginSpec>(spec: T): T;

// Experimental: the registry, GPU, image writers, expressions, projects and plugin loading.
export declare const registry: Map<string, any>;
export declare function describeOp(op: unknown): any;
export declare function getGpu(): Promise<{ THREE: any; renderer: any; device: any; info: { vendor?: string; architecture?: string; device?: string; description?: string } }>;
export declare function closeGpu(): Promise<void>;
export declare function writeImage(...args: any[]): any;
export declare function encodePNG(rgba: Uint8Array, width: number, height: number): Uint8Array;
export declare function decodePng(buffer: Uint8Array): { width: number; height: number; data: Uint8Array };
export declare function resizeImage(img: { width: number; height: number; data: Uint8Array }, width: number, height: number): { width: number; height: number; data: Uint8Array };
export declare function writeImpostor(...args: any[]): any;
export declare function writeVat(...args: any[]): any;
export declare function parseExpression(text: string): any;
export declare function evaluateExpression(...args: any[]): any;
export declare const MANIFEST: string;
export declare function findProjectRoot(start: string): string | null;
export declare function readManifest(dir: string): { dir: string; file: string; manifest: any; raw: any };
export declare function validateManifest(manifest: unknown): { path: string; message: string }[];
export declare function addProject(dir: string, options?: { via?: string }): { added: boolean; project: any };
export declare function removeProject(ref: string): any;
export declare function listProjects(): any[];
export declare function discoverProjects(roots?: string[], options?: { depth?: number }): any;
export declare function showProject(dir: string, options?: { version?: string }): any;
export declare function usePlugins(dir: string): Promise<any>;
export declare function loadPluginSet(dir: string, options?: { strict?: boolean }): Promise<any>;
export declare function resolvePluginModule(...args: any[]): any;
export declare function findPluginRoot(...args: any[]): any;
export declare function activeSet(): any;
export declare function opSource(op: unknown): any;
export declare function listPlugins(dir: string): Promise<any>;
export declare function showPlugin(...args: any[]): Promise<any>;
