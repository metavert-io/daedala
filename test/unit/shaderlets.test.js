// What a shader sets once, as a value (src/perf/shaderlets.js): written so only where that says the same, and small enough for Safari then.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PRIVATE_BYTES, onceAsLet, privateBytes, shaderLets } from '../../src/perf/shaderlets.js';

const shader = (vars, main, before = '') => `// vars\n${vars.map(([n, t]) => `var<private> nodeVar${n} : ${t};`).join('\n')}\n\n${before}@fragment\nfn main( @location( 0 ) p : vec3<f32> ) -> @location( 0 ) vec4<f32> {\n${main}\n}\n`;
const left = code => [...code.matchAll(/var<private> (nodeVar\d+)/g)].map(m => m[1]), lets = code => [...code.matchAll(/let (nodeVar\d+)/g)].map(m => m[1]);

test('a step that is set once and read further on is a value, in its own block and in those inside it', () => {
  const out = onceAsLet(shader([[0, 'f32'], [1, 'vec3<f32>']], '\tnodeVar0 = ( p.x * 2.0 );\n\tif ( ( nodeVar0 > 1.0 ) ) {\n\n\t\tnodeVar1 = vec3<f32>( nodeVar0 );\n\t\treturn vec4<f32>( nodeVar1, nodeVar0 );\n\n\t}\n\treturn vec4<f32>( nodeVar0 );'));
  assert.deepEqual(left(out), []); assert.deepEqual(lets(out), ['nodeVar0', 'nodeVar1']); assert.match(out, /\n\tlet nodeVar0 : f32 = \( p\.x \* 2\.0 \);\n/); assert.match(out, /\n\t\tlet nodeVar1 : vec3<f32> = /);
});

test('what would not be the same as a value stays a variable', () => {
  const cases = {
    'set in both arms of an if, read after it': ['f32', '\tif ( ( p.x > 0.0 ) ) {\n\t\tnodeVar0 = 1.0;\n\t} else {\n\t\tnodeVar0 = 2.0;\n\t}\n\treturn vec4<f32>( nodeVar0 );'],
    'set in one block and read outside of it': ['f32', '\tif ( ( p.x > 0.0 ) ) {\n\t\tnodeVar0 = 1.0;\n\t}\n\treturn vec4<f32>( nodeVar0 );'],
    'read in a loop before it is set there, as the last turn left it': ['f32', '\tfor ( var i : i32 = 0; i < 4; i ++ ) {\n\t\tif ( ( nodeVar0 > 2.0 ) ) {\n\t\t\tbreak;\n\t\t}\n\t\tnodeVar0 = f32( i );\n\t}\n\treturn vec4<f32>( 1.0 );'],
    'made from itself': ['f32', '\tnodeVar0 = ( nodeVar0 + 1.0 );\n\treturn vec4<f32>( nodeVar0 );'],
    'set, and then set again': ['f32', '\tnodeVar0 = 1.0;\n\tnodeVar0 = ( nodeVar0 + p.x );\n\treturn vec4<f32>( nodeVar0 );'],
    'one part of it set later': ['vec3<f32>', '\tnodeVar0 = p;\n\tnodeVar0.x = 1.0;\n\treturn vec4<f32>( nodeVar0, 1.0 );'],
    'one part of it added to': ['vec3<f32>', '\tnodeVar0 = p;\n\tnodeVar0.y += 1.0;\n\treturn vec4<f32>( nodeVar0, 1.0 );'],
    'pointed at': ['f32', '\tnodeVar0 = 1.0;\n\tchange( &nodeVar0 );\n\treturn vec4<f32>( nodeVar0 );'],
    'an array, of which an entry is looked up by number': ['array< vec4<f32>, 4 >', '\tnodeVar0 = array< vec4<f32>, 4 >( );\n\treturn nodeVar0[ i32( p.x ) ];'],
    'never set': ['f32', '\treturn vec4<f32>( nodeVar0 );'],
  };
  for (const [what, [type, main]] of Object.entries(cases)) { const code = shader([[0, type]], main); assert.equal(onceAsLet(code), code, what); }
});

test('one that another function reads stays; a function\'s own variable of the same name is no reason to', () => {
  const main = '\tnodeVar0 = p.x;\n\treturn vec4<f32>( help( nodeVar0 ) );', reads = 'fn help ( a : f32 ) -> f32 {\n\treturn ( a + nodeVar0 );\n}\n\n', own = 'fn help ( a : f32 ) -> f32 {\n\tvar nodeVar0 : f32;\n\tnodeVar0 = a;\n\treturn nodeVar0;\n}\n\n';
  assert.deepEqual(left(onceAsLet(shader([[0, 'f32']], main, reads))), ['nodeVar0']); assert.deepEqual(left(onceAsLet(shader([[0, 'f32']], main, own))), []);
});

test('a comparison is not taken for setting it', () => {
  const out = onceAsLet(shader([[0, 'i32'], [1, 'bool']], '\tnodeVar0 = i32( p.x );\n\tnodeVar1 = ( nodeVar0 == 3 );\n\treturn vec4<f32>( f32( nodeVar1 ) );')); assert.deepEqual(left(out), []);
});

test('a thousand steps fit where they did not', () => {
  const n = 1000, vars = Array.from({ length: n }, (_, i) => [i, 'vec3<f32>']), main = Array.from({ length: n }, (_, i) => `\tnodeVar${i} = ( ${i ? `nodeVar${i - 1}` : 'p'} * vec3<f32>( 1.01 ) );`).join('\n'), code = shader(vars, `${main}\n\treturn vec4<f32>( nodeVar${n - 1}, 1.0 );`);
  assert.equal(privateBytes(code), n * 16 - 4); assert.ok(privateBytes(code) > PRIVATE_BYTES); assert.equal(privateBytes(onceAsLet(code)), 0);
});

test('room is counted as WGSL lays a struct out', () => {
  assert.equal(privateBytes('var<private> a : f32;\nvar<private> b : vec3<f32>;\nvar<private> c : f32;\nvar<private> d : vec2<f32>;\nvar<private> e : array< vec3<f32>, 3 >;\nvar<private> f : mat3x3<f32>;'), 144);   // a 0, b 16-28, c 28, d 32-40, e 48-96, f 96-144
});

test('a renderer\'s shaders go through it, and its own record of them stays as it was', () => {
  const made = [], renderer = { backend: { createProgram(p) { made.push(p.code); } } }, code = shader([[0, 'f32']], '\tnodeVar0 = p.x;\n\treturn vec4<f32>( nodeVar0 );'), program = { code };
  shaderLets(renderer); renderer.backend.createProgram(program); assert.equal(made[0], onceAsLet(code)); assert.notEqual(made[0], code); assert.equal(program.code, code);
  assert.throws(() => shaderLets({ backend: null }), /WebGPU backend/);
});
