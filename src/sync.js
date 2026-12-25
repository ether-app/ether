// ═══════════════════════════════════════════════════════════════════
//  ÉTHER — Messages directs et groupes, avec distribution différée
//
//  Aucun membre n'est central. Chaque message de groupe est chiffré une fois
//  par destinataire, avec la clé qu'il partage avec l'auteur. Un membre peut
//  donc PORTER l'enveloppe d'un absent et la lui remettre plus tard, sans
//  pouvoir la modifier ni se faire passer pour l'auteur.
//
//  À chaque liaison, on échange la liste de ce que chacun possède (`sync`) ;
//  celui à qui il manque un message le demande (`want`).
// ═══════════════════════════════════════════════════════════════════

import CONFIG from './config.js';
import * as Crypto from './crypto.js';
import * as Store from './store.js';
import * as Peer from './peer.js';

export const PEER_ID  = /^e-[0-9a-f]{20}$/;
export const GROUP_ID = /^g-[0-9a-f]{32}$/;
const MSG_ID = /^[0-9a-f-]{36}$/;

let _me = null;
let _cb = {};

export function init(identity, callbacks) { _me = identity; _cb = callbacks; }

const _clean = n => (typeof n === 'string' ? n.replace(/\s+/g, ' ').trim().slice(0, 24) : '');
const _entries = o => (o && typeof o === 'object' ? Object.entries(o).slice(0, 1000) : []);

/** Personnes avec qui rester relié. */
export function targets() {
  const ids = new Set(Store.contacts().filter(c => !c.gone).map(c => c.id));
  Store.groups().forEach(g => Object.keys(g.members).forEach(id => ids.add(id)));
  return ids;
}

// ── Liaison établie ───────────────────────────────────────────────────

export async function onLink(id, name) {
  _rename(id, _clean(name));
  if (Store.contact(id) && !Store.contact(id).gone) {
    await Peer.send(id, { t: 'contact' });
    for (const m of Store.messages(id)) if (m.from === _me.id && !m.burn && !m.have.includes(id)) await _sendDirect(m);
  }
  for (const g of Store.groups()) if (g.members[id]) {
    g.members[id].pub = Peer.pubOf(id) || g.members[id].pub;
    await _sendSync(g, id);
  }
  Store.save();
  _cb.onPresence();
}

function _rename(id, name) {
  if (!name) return;
  if (Store.contact(id)) Store.contact(id).name = name;
  Store.groups().forEach(g => { if (g.members[id]) g.members[id].name = name; });
}

/** Prévient les personnes reliées d'un changement de nom. */
export function announceName() {
  for (const id of targets()) if (Peer.isLinked(id)) Peer.send(id, { t: 'name', name: Store.name() }).catch(() => {});
}

export async function onFrame(id, f) {
  switch (f.t) {
    case 'name':    _rename(id, _clean(f.name)); Store.save(); _cb.onPresence(); return;
    case 'contact':
      if (Store.isRemoved(id)) return Peer.send(id, { t: 'bye' });
      return _ensureContact(id);
    case 'bye':     return _onBye(id);
    case 'dm':      return _onDirect(id, f);
    case 'ack':     return _onAck(id, f);
    case 'burned':  return _onBurned(id, f);
    case 'sync':    return _onSync(id, f);
    case 'want':    return _onWant(id, f);
    case 'gm':      return _onGroupMsg(id, f);
    case 'leave':   return _onLeave(id, f);
  }
}

// ── Messages directs ──────────────────────────────────────────────────

/** Ajout voulu par l'utilisateur (lien, QR code). */
export function addContact(id) {
  Store.addContact(id, { gone: false });
  if (Peer.isLinked(id)) Peer.send(id, { t: 'contact' }).catch(() => {});
}

export function removeContact(id) {
  Peer.send(id, { t: 'bye' }).catch(() => {});
  Store.removeContact(id);
}
function _onBye(id) {
  if (!Store.contact(id)) return;
  Store.addContact(id, { gone: true });
  _cb.onPresence();
}

function _ensureContact(id) {
  const c = Store.contact(id);
  if (c && !c.gone) return;
  const known = Store.groups().map(g => g.members[id]?.name).find(Boolean);
  Store.addContact(id, { gone: false, ...(c ? {} : { name: known || '' }) });
  _cb.onPresence();
}

function _newMessage(conv, text, isImage) {
  const ttl = isImage ? CONFIG.TTL.image : CONFIG.TTL.text;
  const ts  = Date.now();
  return { id: crypto.randomUUID(), conv, from: _me.id, text, isImage, ts, ttl, expires: ts + ttl, have: [] };
}

const _sendDirect = m => Peer.send(m.conv, { t: 'dm', id: m.id, text: m.text, img: m.isImage, ts: m.ts, ttl: m.ttl, burn: !!m.burn });

/** Envoie, ou garde pour plus tard si le contact est absent. */
export async function sendDirect(peerId, text, isImage, burn) {
  if (Store.contact(peerId)?.gone) throw new Error('ce contact a supprimé la conversation');
  const m = _newMessage(peerId, text, isImage);
  if (burn) {
    if (!Peer.isLinked(peerId)) throw new Error('la lecture unique demande que ton contact soit en ligne');
    m.burn = true;
    await _sendDirect(m);
    Store.addMessage(m);
    return m;
  }
  Store.addMessage(m);
  if (Peer.isLinked(peerId)) await _sendDirect(m).catch(() => {});
  return m;
}

function _validBody(f) {
  return MSG_ID.test(f.id) && Number.isFinite(f.ts) && f.ttl > 0 && f.ttl <= CONFIG.TTL.text;
}
function _validText(text, isImage) {
  return typeof text === 'string' && (isImage ? Crypto.isSafeImage(text) : text.length <= 20_000);
}
const _expiry = f => Math.min(f.ts, Date.now()) + f.ttl;

async function _onDirect(id, f) {
  if (Store.isRemoved(id) || !_validBody(f) || !_validText(f.text, f.img === true)) return;
  _ensureContact(id);
  if (!Store.message(f.id) && _expiry(f) > Date.now()) {
    const m = { id: f.id, conv: id, from: id, text: f.text, isImage: f.img === true, ts: f.ts, ttl: f.ttl,
                expires: _expiry(f), have: [], ...(f.burn === true ? { burn: true } : {}) };
    Store.addMessage(m);
    _cb.onMessage(m);
  }
  await Peer.send(id, { t: 'ack', id: f.id });
}

function _onAck(id, f) {
  const m = Store.message(f.id);
  if (!m || m.conv !== id || m.from !== _me.id || m.have.includes(id)) return;
  m.have.push(id); Store.save(); _cb.onDelivery(m);
}

export function burned(m) {
  Store.removeMessage(m.id);
  Peer.send(m.conv, { t: 'burned', id: m.id }).catch(() => {});
}
function _onBurned(id, f) {
  const m = Store.message(f.id);
  if (!m || !m.burn || m.conv !== id || m.from !== _me.id) return;
  Store.removeMessage(m.id); _cb.onBurned(m);
}

// ── Groupes ───────────────────────────────────────────────────────────

export function createGroup(name) {
  const g = { gid: 'g-' + Crypto.randomHex(16), name: _clean(name) || 'Groupe', members: {}, left: {} };
  Store.addGroup(g);
  return g;
}

/** Rejoint par lien : le secret du groupe (gid) + l'identifiant de l'invitant. */
export function joinGroup(gid, inviter) {
  if (!Store.group(gid)) Store.addGroup({ gid, name: 'Groupe', pending: true, members: {}, left: {} });
  const g = Store.group(gid);
  if (!g.members[inviter]) {
    g.members[inviter] = { pub: Peer.pubOf(inviter), name: Store.contact(inviter)?.name || '' };
    Store.save();
    if (Peer.isLinked(inviter)) _sendSync(g, inviter).catch(() => {});
  }
  return g;
}

export function leaveGroup(gid) {
  const g = Store.group(gid);
  if (!g) return;
  for (const id of Object.keys(g.members)) Peer.send(id, { t: 'leave', gid }).catch(() => {});
  Store.removeConv(gid);
}

function _onLeave(id, f) {
  const g = Store.group(f.gid);
  if (!g?.members[id]) return;
  const name = g.members[id].name;
  delete g.members[id]; g.left[id] = 1; Store.save();
  _cb.onMembers(g, `${name || 'Un membre'} a quitté le groupe.`);
}

function _sendSync(g, to) {
  const members = { [_me.id]: { pub: _me.pubKeyB64, name: Store.name() } };
  for (const [id, m] of Object.entries(g.members)) if (m.pub) members[id] = { pub: m.pub, name: m.name };
  const have = {};
  for (const m of Store.messages(g.gid)) {
    if (m.from === to || m.to.includes(to)) have[m.id] = { f: m.from, h: [...new Set([_me.id, m.from, ...m.have])] };
  }
  return Peer.send(to, { t: 'sync', gid: g.gid, name: g.pending ? null : g.name, members, have });
}

const _timers = new Map();
function _announce(g) { // regroupé : une seule annonce par rafale
  if (_timers.has(g.gid)) return;
  _timers.set(g.gid, setTimeout(() => {
    _timers.delete(g.gid);
    if (!Store.group(g.gid)) return;
    for (const id of Object.keys(g.members)) if (Peer.isLinked(id)) _sendSync(g, id).catch(() => {});
  }, 1200));
}

function _addMember(g, id, pub, name) {
  if (Object.keys(g.members).length + 1 >= CONFIG.MAX_MEMBERS) return false;
  g.members[id] = { pub, name: _clean(name) };
  _cb.onMembers(g, `${_clean(name) || 'Un membre'} a rejoint le groupe.`);
  return true;
}

async function _onSync(id, f) {
  // Connaître le gid (128 bits, transmis seulement par le lien) vaut invitation
  const g = GROUP_ID.test(f.gid) && Store.group(f.gid);
  if (!g) return;
  let changed = false;

  if (!g.members[id]) {
    delete g.left[id];
    if (!_addMember(g, id, Peer.pubOf(id), f.members?.[id]?.name)) return;
    changed = true;
  }
  for (const [mid, m] of _entries(f.members)) {
    if (mid === _me.id || !PEER_ID.test(mid) || g.left[mid] || g.members[mid]?.pub) continue;
    let ok = false;
    try { ok = (await Crypto.pubToId(m.pub)) === mid; } catch {}
    if (!ok) continue;
    if (g.members[mid]) { g.members[mid].pub = m.pub; changed = true; }
    else if (_addMember(g, mid, m.pub, m.name)) changed = true;
  }
  if (g.pending && _clean(f.name)) { g.name = _clean(f.name); delete g.pending; _cb.onMembers(g, null); }

  const want = [];
  for (const [mid, info] of _entries(f.have)) {
    if (!MSG_ID.test(mid) || !Array.isArray(info?.h)) continue;
    const m = Store.message(mid);
    if (!m) { if (info.f !== _me.id) want.push(mid); continue; }
    if (m.conv !== g.gid) continue;
    const fresh = info.h.filter(x => m.to.includes(x) && x !== _me.id && !m.have.includes(x));
    if (fresh.length) { m.have.push(...new Set(fresh)); changed = true; _cb.onDelivery(m); }
  }
  if (want.length) await Peer.send(id, { t: 'want', gid: g.gid, ids: want });
  if (changed) { Store.save(); _announce(g); }
}

// Contexte authentifié : ni le porteur ni un tiers ne peut toucher à ces champs
const _seal = (m, to) => JSON.stringify(['gm', m.conv, m.id, m.from, to, m.ts, m.ttl, m.isImage, m.to]);

async function _envelopes(g, m) {
  if (m.from !== _me.id) return m.env || {};
  const env = {};
  for (const id of m.to) {
    const pub = g.members[id]?.pub;
    if (pub) env[id] = await Crypto.encrypt(await Crypto.pairKey(_me, pub), m.text, _seal(m, id));
  }
  return env;
}

async function _sendGroupMsg(g, m, to) {
  const env = await _envelopes(g, m);
  if (!env[to]) return; // enveloppe non conservée (photo après un redémarrage)
  await Peer.send(to, { t: 'gm', gid: g.gid, id: m.id, from: m.from, ts: m.ts, ttl: m.ttl, img: m.isImage, to: m.to, env });
}

export async function sendGroup(gid, text, isImage) {
  const g  = Store.group(gid);
  const to = Object.keys(g.members).filter(id => g.members[id].pub).sort();
  if (!to.length) throw new Error('personne n\'a encore rejoint le groupe');
  const m = { ..._newMessage(gid, text, isImage), to };
  Store.addMessage(m);
  // En arrière-plan : une photo lente vers l'un ne bloque pas les autres
  for (const id of to) if (Peer.isLinked(id)) _sendGroupMsg(g, m, id).catch(() => {});
  return m;
}

async function _onWant(id, f) {
  const g = Store.group(f.gid);
  if (!g?.members[id] || !Array.isArray(f.ids)) return;
  for (const mid of f.ids.slice(0, 1000)) {
    const m = Store.message(mid);
    if (m && m.conv === g.gid && m.to.includes(id)) await _sendGroupMsg(g, m, id);
  }
}

async function _onGroupMsg(id, f) {
  const g = Store.group(f.gid);
  if (!g?.members[id] || !_validBody(f) || !Array.isArray(f.to) || !f.to.includes(_me.id)) return;
  if (f.to.length > CONFIG.MAX_MEMBERS || !f.to.every(x => PEER_ID.test(x)) || !PEER_ID.test(f.from)) return;
  const author = g.members[f.from];
  if (!author?.pub || Store.message(f.id) || _expiry(f) <= Date.now()) return;

  const m = { id: f.id, conv: g.gid, from: f.from, text: null, isImage: f.img === true, ts: f.ts, ttl: f.ttl,
              expires: _expiry(f), to: f.to, have: [] };
  try { m.text = await Crypto.decrypt(await Crypto.pairKey(_me, author.pub), f.env[_me.id], _seal(m, _me.id)); }
  catch { return; } // enveloppe abîmée ou falsifiée par le porteur
  if (!_validText(m.text, m.isImage) || Store.message(f.id)) return;

  m.env = {};
  for (const x of f.to) if (x !== _me.id && x !== id && typeof f.env[x] === 'string') m.env[x] = f.env[x];
  if (id !== f.from) m.have.push(id);
  Store.addMessage(m);
  _cb.onMessage(m);
  _announce(g); // accuse réception, et propose le message aux autres
}
