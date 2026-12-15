// `node --import <this file>`: Daedala's loader hooks before anything else loads (`daedala bake` starts bake scripts so).
// It loads Daedala's run context first too: a process an MCP call started takes the call's root (DAEDALA_BOX, project/
// context.js) now, before any of the script's own code runs, and keeps it where every copy of Daedala in the process reads
// it (globalThis[Symbol.for('daedala.box')], which can be neither replaced nor deleted). So what that code does to its
// environment afterwards (removing DAEDALA_BOX, or changing it) changes nothing about the root Daedala holds it to,
// whichever copy of Daedala it then imports (this one, or a project's own node_modules/daedala of this version or later).
import { registerLoader } from './register-loader.js';
import '../project/context.js';

registerLoader();
