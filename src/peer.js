// ═══════════════════════════════════════════════════════════════════
//  ÉTHER — Liaisons (WebRTC via PeerJS)
//  Une liaison directe par personne, plusieurs personnes en parallèle.
//
//  Ouverture : chacun envoie sa clé publique + un nombre aléatoire. Tout le
//  reste est chiffré (ECDH P-256 → AES-GCM) et lié à ce nombre : une liaison
//  n'est « prête » qu'après un premier message déchiffré, ce qui prouve que
//  l'autre détient bien la clé privée et ne rejoue pas un ancien échange.
// ═══════════════════════════════════════════════════════════════════

import CONFIG from './config.js';
import * as Crypto from './crypto.js';
import * as Chunks from './chunks.js';

const DIAL_TIMEOUT = 15_000;
const PING_EVERY   = 10_000;
const DEAD_AFTER   = 90_000; // large : un onglet en arrière-plan ne parle qu'une fois par minute

let _peer     = null;
let _identity = null;
let _cb       = {};
let _targets  = () => [];
let _hiddenAt = 0;

const _links   = new Map(); // id → Set<liaison>
const _dialing = new Map(); // id → { promise, resolve, reject }
const _retry   = new Map(); // id → { fails, next }

export function init(identity, callbacks, targets) {
  _identity = identity;
  _cb       = callbacks;
  _targets  = targets;
  _boot();
  setInterval(_dialMissing, 3000);
  setInterval(_heartbeat, PING_EVERY);
  if (CONFIG.ICE_URL) setInterval(() => { if (Date.now() - _iceAt > 3 * 3600_000) _loadIce(); }, 30_000);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { _hiddenAt = Date.now(); return; }
    _wake(Date.now() - _hiddenAt > 30_000);
  });
  window.addEventListener('online', () => _wake(true));
  // Fermeture de la page : prévenir tout de suite, au lieu de laisser les autres attendre une coupure
  window.addEventListener('pagehide', () => {
    _links.forEach(set => [...set].forEach(l => l.c.close()));
    if (_peer && !_peer.destroyed) _peer.disconnect();
  });
  window.addEventListener('pageshow', e => { if (e.persisted) _wake(true); });
}

// ── Serveur de mise en relation ───────────────────────────────────────

// Jeton stable pour l'onglet : après un rechargement, le serveur reconnaît
// l'appareil au lieu de répondre « identifiant déjà pris ».
function _token() {
  try {
    let t = sessionStorage.getItem('ether_token');
    if (!t) { t = Crypto.randomHex(12); sessionStorage.setItem('ether_token', t); }
    return t;
  } catch { return Crypto.randomHex(12); }
}

// Relais à nous : identifiants valables quelques heures, demandés au démarrage
let _ice = null, _booting = false;
async function _loadIce() {
  if (!CONFIG.ICE_URL) return;
  let servers = [];
  try { servers = (await (await fetch(CONFIG.ICE_URL, { signal: AbortSignal.timeout(8000) })).json()).iceServers; } catch { /* hors ligne */ }
  // Sans relais, RELAY_ONLY ne se rabat jamais sur une liaison directe : l'adresse IP resterait visible
  if (servers?.length || !_ice) _ice = { iceServers: servers || [], ...(CONFIG.RELAY_ONLY ? { iceTransportPolicy: 'relay' } : {}) };
  _iceAt = servers?.length ? Date.now() : 0;
  if (_peer) _peer.options.config = _ice;
}
let _iceAt = 0;

async function _boot() {
  if (_booting) return;
  _booting = true;
  await _loadIce();
  _booting = false;
  const p = _peer = new Peer(_identity.id, {
    host: CONFIG.SIGNAL_HOST, port: CONFIG.SIGNAL_PORT, path: CONFIG.SIGNAL_PATH,
    secure: CONFIG.SIGNAL_SECURE, token: _token(), debug: 0, ...(_ice ? { config: _ice } : {}),
  });
  p.on('open',       () => { _cb.onStatus('online'); _retry.clear(); _dialMissing(); });
  p.on('connection', c  => _wire(c));
  p.on('disconnected', () => {
    _cb.onStatus('offline');
    setTimeout(() => { if (p === _peer && !p.destroyed && p.disconnected) p.reconnect(); }, 2000);
  });
  p.on('error', err => {
    if (err.type === 'peer-unavailable') {
      const id = /(e-[0-9a-f]{20})/.exec(err.message || '')?.[1];
      _dialing.get(id)?.reject(new Error('absent'));
      return;
    }
    if (err.type === 'unavailable-id') _cb.onStatus('duplicate');
    console.warn('[peer]', err.type);
    setTimeout(() => { if (p === _peer && p.destroyed) _boot(); }, 5000);
  });
}

// Retour au premier plan : iOS a pu couper les connexions sans prévenir
function _wake(long) {
  _retry.clear();
  if (!_peer) return;
  if (_peer.destroyed) _boot();
  else if (_peer.disconnected) _peer.reconnect();
  if (long) {
    const since = Date.now();
    _allReady().forEach(l => _write(l, { t: 'ping', r: 1 }).catch(() => {}));
    setTimeout(() => _allReady().forEach(l => { if (l.seen < since) l.c.close(); }), 5000);
  }
  _dialMissing();
}

// ── Liaisons ──────────────────────────────────────────────────────────

const _allReady = () => [..._links.values()].flatMap(s => [...s]).filter(l => l.ready);
const _best     = id => [...(_links.get(id) || [])].reverse().find(l => l.ready && l.c.open);

export const isLinked = id => !!_best(id);
export const pubOf    = id => _best(id)?.pub || null;

export function connect(id) {
  if (_best(id)) return Promise.resolve();
  if (_dialing.has(id)) return _dialing.get(id).promise;
  if (!_peer || _peer.destroyed || !_peer.open) return Promise.reject(new Error('hors ligne'));

  const c = _peer.connect(id, { reliable: true, serialization: 'json' });
  if (!c) return Promise.reject(new Error('hors ligne'));
  const d = {};
  d.promise = new Promise((resolve, reject) => {
    const end = fn => v => { clearTimeout(timer); _dialing.delete(id); fn(v); };
    const timer = setTimeout(() => d.reject(new Error('timeout')), DIAL_TIMEOUT);
    d.resolve = end(resolve);
    d.reject  = end(err => { c.close(); reject(err); });
  });
  _dialing.set(id, d);
  _wire(c);
  return d.promise;
}

function _dialMissing() {
  if (!_peer?.open || document.hidden) return;
  const now = Date.now();
  for (const id of _targets()) {
    if (_best(id) || _dialing.has(id)) continue;
    const r = _retry.get(id) || { fails: 0, next: 0 };
    if (now < r.next) continue;
    connect(id).then(() => _retry.delete(id), () => {
      _retry.set(id, { fails: r.fails + 1, next: Date.now() + Math.min(60_000, 5000 * 1.6 ** r.fails) });
    });
  }
}

function _heartbeat() {
  for (const l of _allReady()) {
    if (Date.now() - l.seen > DEAD_AFTER) l.c.close();
    else _write(l, { t: 'ping' }).catch(() => {});
  }
}

const _context = (from, to, nonce) => `x|${from}|${to}|${nonce}`;

function _wire(c) {
  const id = c.peer;
  const l  = { c, id, ready: false, key: null, pub: null, nonce: Crypto.randomHex(16), theirNonce: null,
               seen: Date.now(), queue: Promise.resolve() };
  if (!_links.has(id)) _links.set(id, new Set());
  _links.get(id).add(l);
  const assemble = Chunks.createAssembler();

  // Traitement un par un : le déchiffrement est asynchrone, l'ordre doit rester
  c.on('data', raw => {
    l.seen = Date.now();
    const data = assemble(raw);
    if (data) l.queue = l.queue.then(() => _read(l, data)).catch(e => console.warn('[liaison]', e?.message));
  });

  l.temp = Crypto.tempPair(); // clé jetée avec la liaison
  const hello = async () => { const { pub } = await l.temp; if (c.open) c.send({ type: 'pubkey', key: _identity.pubKeyB64, nonce: l.nonce, temp: pub }); };
  if (c.open) hello(); else c.on('open', hello);

  c.on('close', () => _drop(l));
  c.on('error', err => { if (err?.type !== 'message-too-big') c.close(); });
}

function _drop(l) {
  const set = _links.get(l.id);
  if (!set?.delete(l)) return;
  if (!set.size) _links.delete(l.id);
  if (l.ready && !_best(l.id)) _cb.onLost(l.id);
}

async function _read(l, data) {
  if (data.type === 'pubkey') {
    if (l.key) return;
    // L'identifiant d'une personne EST l'empreinte de sa clé publique
    let ok = false;
    try { ok = typeof data.key === 'string' && (await Crypto.pubToId(data.key)) === l.id; } catch {}
    if (!ok) { _cb.onAlert('La clé reçue ne correspond pas à l\'identifiant de ton contact. Connexion coupée : possible interception.'); l.c.close(); return; }
    if (typeof data.nonce !== 'string' || data.nonce.length > 64) {
      _cb.onAlert('Ton contact utilise une ancienne version d\'ÉTHER : il doit fermer puis rouvrir l\'application.');
      l.c.close(); return;
    }
    l.pub = data.key; l.theirNonce = data.nonce;
    if (typeof data.temp === 'string') {
      const mine = await l.temp;
      l.key = await Crypto.mixedKey(_identity, data.key, mine.priv, data.temp, 'ether-link|' + [mine.pub, data.temp].sort().join('|'));
      l.mixed = true;
    } else l.key = await Crypto.pairKey(_identity, data.key); // avant la v1.8
    await _write(l, { t: 'hello', name: _cb.myName(), temp: true });
    return;
  }
  if (data.type !== 'x' || !l.key || typeof data.d !== 'string') return;

  let msg;
  try { msg = JSON.parse(await Crypto.decrypt(l.key, data.d, _context(l.id, _identity.id, l.nonce))); } catch { return; }
  if (!msg || typeof msg !== 'object') return;

  if (!l.ready) {
    if (msg.t !== 'hello') return;
    if (msg.temp && !l.mixed) { _cb.onAlert('La protection de cette connexion a été affaiblie en route. Connexion coupée : possible interception.'); l.c.close(); return; }
    l.ready = true;
    _dialing.get(l.id)?.resolve();
    await _cb.onLink(l.id, msg.name);
    return;
  }
  if (msg.t === 'ping') { if (msg.r) await _write(l, { t: 'ping' }); return; }
  await _cb.onFrame(l.id, msg);
}

async function _write(l, obj) {
  const d = await Crypto.encrypt(l.key, JSON.stringify(obj), _context(_identity.id, l.id, l.theirNonce));
  if (!l.c.open) throw new Error('non connecté');
  for (const part of Chunks.split({ type: 'x', d }, 'd')) l.c.send(part);
}

export async function send(id, obj) {
  const l = _best(id);
  if (!l) throw new Error('non connecté');
  await _write(l, obj);
}

export function drop(id) { [...(_links.get(id) || [])].forEach(l => l.c.close()); }
