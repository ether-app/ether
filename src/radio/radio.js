// ═══════════════════════════════════════════════════════════════════
//  ÉTHER — Chemins de secours
//
//  Quand un membre n'est pas joignable par Internet, le message part aussi en
//  colis compact :
//    · par le boîtier radio relié à cet appareil ;
//    · vers les membres joignables, dont le boîtier le rediffuse.
//  Tout appareil qui a À LA FOIS un boîtier et Internet (fibre, 4G, satellite)
//  sert donc de passerelle, sans pouvoir modifier ce qu'il transporte.
//
//  Un nouveau chemin (Bluetooth entre téléphones, appli native) n'a qu'à fournir
//  { name, send(octets), close() } à `attach` et appeler `receive`.
// ═══════════════════════════════════════════════════════════════════

import * as Crypto from '../crypto.js';
import * as Store from '../store.js';
import * as Peer from '../peer.js';
import * as Sync from '../sync.js';
import * as Packet from './packet.js';

const SEEN_MS = 30 * 60_000;
const QUEUE_MAX = 40;

let _me, _onChange = () => {};
let _t = null, _opt = {};
let _queue = [], _sending = false;
let _join = Packet.createJoiner();
const _seen = new Map(); // aléa du colis → { at, acked }

export function init(identity, onChange) { _me = identity; _onChange = onChange; }

export const isOn = () => !!_t;
export const name = () => _t?.name || '';

export function attach(transport, { gap = 4000, ackDelay = 8000, retry = [45_000, 120_000] } = {}) {
  _t = transport; _opt = { gap, ackDelay, retry }; _queue = []; _onChange();
}
export function detach() { const t = _t; _t = null; _queue = []; _onChange(); return t; }

const _away  = g => Object.keys(g.members).filter(id => g.members[id].pub && !Peer.isLinked(id));
const _pubs  = g => Object.fromEntries(Object.entries(g.members).filter(([, m]) => m.pub).map(([id, m]) => [id, m.pub]));
const _wait  = ms => new Promise(ok => setTimeout(ok, ms));
const _nonce = blob => Crypto.bytesToB64(blob.slice(0, 12));

// ── Émission ──────────────────────────────────────────────────────────

// Un paquet à la fois, espacés : le temps d'émission est limité par la loi
async function _broadcast(tag, blob) {
  if (!_t) return;
  const parts = Packet.split(tag, blob);
  if (_queue.length + parts.length > QUEUE_MAX) return;
  _queue.push(...parts);
  if (_sending) return;
  _sending = true;
  while (_t && _queue.length) {
    try { await _t.send(_queue.shift()); } catch (e) { console.warn('[radio] envoi', e?.message); }
    await _wait(_opt.gap);
  }
  _sending = false;
}

function _forward(g, blob, except) {
  const b = Crypto.bytesToB64(blob);
  for (const id of Object.keys(g.members)) {
    if (id !== except && Peer.isLinked(id)) Peer.send(id, { t: 'radio', gid: g.gid, b }).catch(() => {});
  }
}

async function _launch(g, blob) {
  _remember(blob);
  const gk = await Packet.groupKey(g.gid, g.rk);
  _broadcast(gk.tag, blob);
  _forward(g, blob);
}

/** Message de groupe envoyé : prend un chemin de secours si quelqu'un manque. */
export async function outgoing(g, m) {
  if (!g.rk || m.isImage || Crypto.isVoice(m.text) || !_away(g).length) return;
  let blob;
  try { blob = await Packet.seal(_me, await Packet.groupKey(g.gid, g.rk), _pubs(g), m); }
  catch { return; } // trop long : il attendra Internet
  const missing = () => Store.group(g.gid) === g && m.expires > Date.now() && _away(g).some(id => m.to.includes(id) && !m.have.includes(id));
  await _launch(g, blob);
  for (const ms of _opt.retry || []) {
    await _wait(ms);
    if (!_t || !missing()) return;
    await _launch(g, blob);
  }
}

// ── Réception ─────────────────────────────────────────────────────────

function _remember(blob) {
  const now = Date.now();
  for (const [k, v] of _seen) if (now - v.at > SEEN_MS) _seen.delete(k);
  const k = _nonce(blob), known = _seen.get(k);
  if (!known) _seen.set(k, { at: now, acked: 0 });
  return !known;
}

/** Paquet reçu par un boîtier. */
export async function receive(from, bytes) {
  const whole = _join(from, bytes);
  if (!whole) return;
  for (const g of Store.groups()) {
    if (!g.rk) continue;
    const gk = await Packet.groupKey(g.gid, g.rk);
    if (Packet.tagText(gk.tag) === whole.tag) await _onBlob(g, whole.blob, null);
  }
}

/** Colis confié par un membre joignable. */
export async function onFrame(id, f) {
  const g = Store.group(f.gid);
  if (!g?.rk || !g.members[id] || typeof f.b !== 'string' || f.b.length > 1100) return;
  let blob;
  try { blob = Uint8Array.from(atob(f.b), c => c.charCodeAt(0)); } catch { return; }
  await _onBlob(g, blob, id);
}

async function _onBlob(g, blob, carrier) {
  const gk = await Packet.groupKey(g.gid, g.rk);
  const p  = await Packet.open(_me, gk, _pubs(g), blob);
  if (!p?.from) return;

  if (_remember(blob)) { // première fois : passer sur l'autre chemin
    if (carrier === null) _forward(g, blob, p.from);
    else if (_away(g).some(id => id !== p.from)) _broadcast(gk.tag, blob);
  }
  if (!p.trusted) return;
  if (p.kind === Packet.ACK) return Sync.radioAck(g, p.from, p.id);
  if (p.kind !== Packet.MSG || !Sync.radioMessage(g, p)) return;

  // Accusé, décalé au hasard pour que tous ne répondent pas en même temps
  const s = _seen.get(_nonce(blob));
  if (!s || Date.now() - s.acked < 20_000) return;
  s.acked = Date.now();
  await _wait(Math.random() * (_opt.ackDelay || 0));
  if (Peer.isLinked(p.from) || !g.members[p.from]) return; // la synchronisation normale suffit
  await _launch(g, await Packet.seal(_me, gk, { [p.from]: g.members[p.from].pub }, { id: p.id, ts: Date.now() }));
}
