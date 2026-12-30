/**
 * GROOPY — Dev entry point
 *
 * Runs Vite as Express middleware so the app, API, and OAuth all share
 * a single origin (localhost:3000). This avoids cross-origin session
 * cookie issues that occur when Vite (5173) and Express (3000) are separate.
 *
 * Usage:  node --env-file=.env server/dev.js
 */

import { createServer as createViteServer } from 'vite';
import { app, PORT } from './index.js';

const vite = await createViteServer({
  configFile: new URL('../vite.config.js', import.meta.url).pathname,
  server: { middlewareMode: true },
  appType: 'spa',
});

// Vite handles all non-API requests (HTML, JS, CSS, HMR websocket)
app.use(vite.middlewares);

app.listen(PORT, () => {
  console.log(`Groopy dev server on http://localhost:${PORT}`);
});
