// `node --import <this file>`: Daedala's loader hooks before anything else loads (`daedala bake` starts bake scripts so).
import { registerLoader } from './register-loader.js';

registerLoader();
