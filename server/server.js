// ═══════════════════════════════════════════════════════════════════
//  ÉTHER — Serveur de mise en relation
//
//  Aide deux appareils à se trouver et leur donne accès au relais (coturn).
//  Ne reçoit jamais le contenu des messages. N'écrit rien : ni adresse IP, ni
//  identifiant, ni horaire. Les compteurs anti-abus vivent en mémoire, une minute.
// ═══════════════════════════════════════════════════════════════════

const express               = require('express');
const http                  = require('http');
const crypto                = require('crypto');
const { ExpressPeerServer } = require('peer');

const PORT        = process.env.PORT || 9000;
const ORIGINS     = (process.env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean); // vide : tout accepter (essais)
const TURN_SECRET = process.env.TURN_SECRET || '';
const TURN_URLS   = (process.env.TURN_URLS || '').split(',').map(s => s.trim()).filter(Boolean);
const PER_MINUTE  = Number(process.env.PER_MINUTE) || 120;
const TURN_HOURS  = 6;

const app    = express();
const server = http.createServer(app);
app.disable('x-powered-by');

const allowed = origin => !ORIGINS.length || ORIGINS.includes(origin);

let hits = new Map();
setInterval(() => { hits = new Map(); }, 60_000).unref();
// Derrière notre proxy, la dernière adresse de l'en-tête est celle qu'il a ajoutée lui-même
const ipOf = req => (process.env.BEHIND_PROXY && req.headers['x-forwarded-for']?.split(',').at(-1).trim()) || req.socket.remoteAddress;
function tooMany(req) {
  const ip = ipOf(req), n = (hits.get(ip) || 0) + 1;
  hits.set(ip, n);
  return n > PER_MINUTE;
}

app.use((req, res, next) => {
  const o = req.headers.origin;
  if (o && allowed(o)) { res.setHeader('Access-Control-Allow-Origin', o); res.setHeader('Vary', 'Origin'); }
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'no-store');
  if (tooMany(req)) return res.sendStatus(429);
  next();
});

app.get('/', (_req, res) => res.json({ status: 'ok' }));

// Identifiants de relais temporaires (coturn « use-auth-secret »), sans lien avec la personne
app.get('/ice', (req, res) => {
  if (!TURN_SECRET || !TURN_URLS.length) return res.sendStatus(503);
  if (!allowed(req.headers.origin)) return res.sendStatus(403);
  const username   = `${Math.floor(Date.now() / 1000) + TURN_HOURS * 3600}:${crypto.randomBytes(6).toString('hex')}`;
  const credential = crypto.createHmac('sha1', TURN_SECRET).update(username).digest('base64');
  res.json({ iceServers: [{ urls: TURN_URLS, username, credential }] });
});

// Avant PeerJS : refuser les autres sites et les rafales
server.prependListener('upgrade', (req, socket) => {
  if (!allowed(req.headers.origin) || tooMany(req)) socket.destroy();
});

app.use('/signal', ExpressPeerServer(server, { path: '/', allow_discovery: false, proxied: !!process.env.BEHIND_PROXY }));

server.listen(PORT, () => console.log(`ÉTHER prêt sur le port ${PORT}`));
