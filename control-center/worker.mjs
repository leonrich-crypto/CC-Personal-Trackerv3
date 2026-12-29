// What gets deployed: the Control Center with its page files packed inside, so
// nothing can be served without passing the sign-in check in src/index.mjs.
import app from './src/index.mjs';
import page from './public/index.html';
import script from './public/app.js';
import style from './public/style.css';
import icon from './public/icon.svg';

const FILES = { '/': [page, 'text/html; charset=utf-8'], '/app.js': [script, 'text/javascript; charset=utf-8'], '/style.css': [style, 'text/css; charset=utf-8'], '/icon.svg': [icon, 'image/svg+xml'] };
const ASSETS = { fetch: async (request) => { const f = FILES[new URL(request.url).pathname]; return f ? new Response(f[0], { headers: { 'Content-Type': f[1] } }) : new Response('Not found', { status: 404 }); } };

export default {
  fetch: (request, env, ctx) => app.fetch(request, { ...env, ASSETS }, ctx),
  scheduled: (event, env, ctx) => app.scheduled(event, env, ctx)
};
