/** main.ts imports this first, so the window's key leaves the environment before anything else runs. */
import './legacy-env.js';
import { takeEnv } from './take-env.js';

/** The window's key, when whoever started the server chose one (`make dev`, a test). The background server always makes its own. */
export const startToken = takeEnv('SURFERS_TOKEN');
