import path from 'node:path';
import { Express, RequestHandler } from 'express';
import { toNodeHandler } from 'better-auth/node';
import { auth } from './auth/auth';
import { requireAuth } from './auth/require-auth';
import { requireAdmin } from './auth/require-admin';
import { backoffice } from './backoffice';

const express = require('express');
const app: Express = express();

const BicingApi = require('./apis/bicing-api/index');
// Separate entry point from bicing-api's index: this is the only part of that
// service that needs a signed-in user, and the gate stays here rather than in
// the API's own repo.
const BicingConfigApi = require('./apis/bicing-api/config-api');
const TmbApi = require('./apis/tmb-api/index');

const Bicing2023App = express.static(__dirname + '/apps/bicing-2023/dist');
const Bicing2026Dir = __dirname + '/apps/bicing-2026/dist';
const Bicing2026App = express.static(Bicing2026Dir);
// Staging build of bicing-2026, a second clone of that repo deployed by hand.
// Kept on this origin rather than a stg. subdomain because the app resolves
// /api/auth/get-session, /api/auth/sign-out and /login as origin-relative
// literals — off negre.co they 404, and the app silently renders signed out.
const StagingBicing2026Dir = __dirname + '/apps/staging-bicing-2026/dist';
const StagingBicing2026App = express.static(StagingBicing2026Dir);
const Bicing2021App = require('./apps/bicing-2021/index');
const HomeApp = require('./apps/home/index');
const SlidesApp = require('./apps/slides/index');

// Staging is reachable without a session so it can be opened from a phone,
// so keep it out of search results.
const noIndex: RequestHandler = (_req, res, next) => {
  res.set('X-Robots-Tag', 'noindex, nofollow');
  next();
};

// bicing-2026 routes its tabs by pathname (/bicing/plan, /bicing/account), so a
// reload, a shared link or login's ?next= redirect asks for a path with no file
// behind it. Hand those index.html and let the client pick the tab. Anything
// with an extension is an asset and still 404s when missing, and /api/ is
// excluded so an unknown API route is not answered with a page.
const spaFallback = (dir: string): RequestHandler => (req, res, next) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') return next();
  if (path.extname(req.path) || req.path.startsWith('/api/')) return next();
  res.sendFile('index.html', { root: dir });
};

// Must be mounted before any express.json(): Better Auth reads the raw
// request body itself, and a JSON parser ahead of it leaves the client
// stuck on "pending" with no error. There is no express.json() in this
// router today — keep it that way, or mount it only on routes below this.
//
// toNodeHandler's plain (IncomingMessage, ServerResponse) signature doesn't
// structurally match Express's typed RequestHandler, even though Express's
// req/res are IncomingMessage/ServerResponse subclasses at runtime.
app.all('/api/auth/*', toNodeHandler(auth) as RequestHandler);

app.use('/login', express.static(__dirname + '/auth/public'));

app.use('/.well-known', express.static(__dirname + '/well-known-folder'));
app.use('/files', express.static(__dirname + '/public-files'));

// Mounted ahead of the rest of the API so requireAuth wraps only these routes.
// The express.json() they need lives inside that router, below the better-auth
// handler above — never hoist it to the top level.
app.use('/bicing/api/v2/config', requireAuth, BicingConfigApi);
app.use('/bicing/api/', BicingApi);
// These two are deliberately not given an nginx alias like /bicing-2023/ and
// /bicing-2021/: those set `expires 7d`, which would serve a week-old index.html
// after every rebuild.
app.use('/bicing/', Bicing2026App, spaFallback(Bicing2026Dir));
app.use('/staging-bicing/', noIndex, StagingBicing2026App, spaFallback(StagingBicing2026Dir));
app.use('/bicing-2023/', Bicing2023App);
app.use('/bicing-2021/', Bicing2021App);
app.use('/slides/', SlidesApp);
// Public, with no requireAuth: it feeds an iPhone widget, which has no session
// cookie and no safe place for a key. The API only serves two fixed stops, cached.
app.use('/tmb/api/', TmbApi);

// Placeholder until the concept-app sub-repo exists (apps/ is gitignored,
// checked out separately in production like the other apps). This proves
// the auth gate and single sign-on work end to end: log in once at
// /login, and this route sees the same session as any other app under
// negre.co.
app.get('/concept-app/', requireAuth, (req, res) => {
  res.type('text/plain').send(
    `Signed in as ${req.session?.user.email}\n\n` +
    'This is a placeholder route — replace with the real concept-app once its repo exists.',
  );
});

// Admin-only, and kept out of search results like the staging app above.
// requireAdmin must follow requireAuth: it reads the session requireAuth sets.
app.use('/backoffice', noIndex, requireAuth, requireAdmin, backoffice);

app.use('/', HomeApp);

const PORT = process.env.PORT || 8080;
app.listen(PORT, () => { console.log(`Listening on ${PORT}`); });
