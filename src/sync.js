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

// ── Clés temporaires des enveloppes ───────────────────────────────────
// Une enveloppe attend parfois chez un porteur. Chaque appareil annonce donc une
// clé renouvelée chaque jour, et détruit l'ancienne après huit jours : une
// identité volée n'ouvre plus les enveloppes plus vieilles que cela.

const KEY_EVERY = 24 * 3600_000, KEY_KEEP = 8 * 24 * 3600_000;

export async function renewKeys(now = Date.now()) {
  if (Store.isEphemeral()) return;
  let list = Store.myKeys();
  const last = list.at(-1);
  if (!last || now - last.at >= KEY_EVERY) {
    const t = await Crypto.tempPair(true);
    list = [...list, { i: Crypto.randomHex(6), pub: t.pub, jwk: t.jwk, at: now }];
    // Gardée huit jours après son remplacement, même si l'app est restée fermée longtemps
    Store.setMyKeys(list.filter((k, n) => n === list.length - 1 || now - list[n + 1].at < KEY_KEEP));
    for (const id of targets()) if (Peer.isLinked(id)) _sendKey(id).catch(() => {});
  }
}
async function _sendKey(id) {
  const k = Store.myKeys().at(-1);
  if (k) await Peer.send(id, { t: 'key', i: k.i, pub: k.pub });
}
function _onKey(id, f) {
  if (/^[0-9a-f]{12}$/.test(f.i) && /^[A-Za-z0-9+/]{87}=$/.test(f.pub)) Store.setKeyOf(id, { i: f.i, pub: f.pub });
}

// Enveloppe « 2~clé~temporaire~chiffré » ; sans clé connue du destinataire, format d'avant la v1.8
async function _wrap(to, pub, text, ctx) {
  const k = Store.keyOf(to);
  if (!k) return Crypto.encrypt(await Crypto.pairKey(_me, pub), text, ctx);
  const t = await Crypto.tempPair(), head = `2~${k.i}~${t.pub}`;
  return head + '~' + await Crypto.encrypt(await Crypto.mixedKey(_me, pub, t.priv, k.pub, 'ether-env'), text, ctx + head);
}
async function _unwrap(pub, env, ctx) {
  if (!env.startsWith('2~')) return Crypto.decrypt(await Crypto.pairKey(_me, pub), env, ctx);
  const [v, i, temp, d] = env.split('~');
  const k = Store.myKeys().find(x => x.i === i);
  if (!k) throw new Error('clé détruite');
  return Crypto.decrypt(await Crypto.mixedKey(_me, pub, await Crypto.importTemp(k.jwk), temp, 'ether-env'), d, `${ctx}${v}~${i}~${temp}`);
}

// ── Capacités ─────────────────────────────────────────────────────────
// Une version d'avant la v1.10 refuserait un vocal puis le redemanderait sans fin :
// on n'en propose qu'aux appareils qui disent savoir les lire.

const _hears = new Set();
const _tooNew = (id, m) => Crypto.isVoice(m.text) && !_hears.has(id);

/** Personnes reliées dont l'application ne sait pas lire les vocaux. */
export const deafTo = conv => (Store.group(conv) ? Object.keys(Store.group(conv).members) : [conv])
  .filter(id => Peer.isLinked(id) && !_hears.has(id));

async function _onCan(id, f) {
  if (f.voice !== 1 || _hears.has(id)) return;
  _hears.add(id);
  for (const m of Store.messages(id)) if (Crypto.isVoice(m.text) && m.from === _me.id && !m.have.includes(id)) await _sendDirect(m);
  for (const g of Store.groups()) if (g.members[id] && Store.messages(g.gid).some(m => Crypto.isVoice(m.text))) await _sendSync(g, id);
}

export async function onLink(id, name) {
  await Peer.send(id, { t: 'can', voice: 1 });
  await _sendKey(id);
  _rename(id, _clean(name));
  if (Store.contact(id) && !Store.contact(id).gone) {
    await Peer.send(id, { t: 'contact' });
    for (const m of Store.messages(id)) if (m.from === _me.id && !m.burn && !m.have.includes(id)) await _sendDirect(m);
    for (const m of Store.messages(id)) if (m.rx?.[_me.id]) await _sendRx(null, m, _me.id, id);
  }
  for (const g of Store.groups()) {
    if (g.members[id]) {
      const known = !!g.members[id].pub;
      g.members[id].pub = Peer.pubOf(id) || g.members[id].pub;
      if (!known && isAdmin(g)) await _publish(g);
      await _sendSync(g, id);
    } else if (g.roster?.env[id]) await _sendRoster(g, id); // membre retiré qui ne le sait pas encore
  }
  Store.save();
  _cb.onPresence();
}

const _names = new Map(); // prénoms annoncés, avant même que la personne soit un contact
function _rename(id, name) {
  if (!name) return;
  _names.set(id, name);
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
    case 'key':     return _onKey(id, f);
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
    case 'roster':  return _onRoster(id, f);
    case 'denied':  return _onDenied(id, f);
    case 'past':    return _onPast(id, f);
    case 'past-ok': return _onPastOk(id, f);
    case 'radio':   return _cb.onRadio?.(id, f);
    case 'leave':   return _onLeave(id, f);
    case 'pin':     return _onPin(id, f);
    case 'rx':      return _onRx(id, f);
    case 'can':     return _onCan(id, f);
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
  const known = _names.get(id) || Store.groups().map(g => g.members[id]?.name).find(Boolean);
  Store.addContact(id, { gone: false, ...(c ? {} : { name: known || '' }) });
  _cb.onPresence();
}

function _newMessage(conv, text, isImage, re) {
  const limit = Store.group(conv)?.ttl || CONFIG.TTL.text;
  const ttl = isImage ? Math.min(CONFIG.TTL.image, limit) : limit;
  const ts  = Date.now();
  return { id: crypto.randomUUID(), conv, from: _me.id, text, isImage, ts, ttl, expires: ts + ttl, have: [], ...(re ? { re } : {}) };
}

const _sendDirect = async m => _tooNew(m.conv, m) ? undefined : Peer.send(m.conv, { t: 'dm', id: m.id, text: m.text, img: m.isImage, ts: m.ts, ttl: m.ttl, burn: !!m.burn, re: m.re });

/** Envoie, ou garde pour plus tard si le contact est absent. */
export async function sendDirect(peerId, text, isImage, burn, re) {
  if (Store.contact(peerId)?.gone) throw new Error('ce contact a supprimé la conversation');
  const m = _newMessage(peerId, text, isImage, re);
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
  return MSG_ID.test(f.id) && Number.isFinite(f.ts) && f.ttl > 0 && f.ttl <= Math.max(...CONFIG.GROUP_TTL);
}
function _validText(text, isImage) {
  return typeof text === 'string' && (isImage ? Crypto.isSafeImage(text) : Crypto.isVoice(text) ? !!Crypto.parseVoice(text) : text.length <= 20_000);
}
const _expiry = f => Math.min(f.ts, Date.now()) + f.ttl;

async function _onDirect(id, f) {
  if (Store.isRemoved(id) || !_validBody(f) || !_validText(f.text, f.img === true)) return;
  _ensureContact(id);
  if (!Store.message(f.id) && _expiry(f) > Date.now()) {
    const m = { id: f.id, conv: id, from: id, text: f.text, isImage: f.img === true, ts: f.ts, ttl: f.ttl,
                expires: _expiry(f), have: [], ...(f.burn === true ? { burn: true } : {}), ...(MSG_ID.test(f.re) ? { re: f.re } : {}) };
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

/** Le créateur est l'administrateur. */
export async function createGroup(name) {
  const g = { gid: 'g-' + Crypto.randomHex(16), name: _clean(name) || 'Groupe', members: {}, left: {} };
  Store.addGroup(g);
  await claimAdmin(g.gid);
  return g;
}

/** Rejoint par lien : identifiant du groupe, invitant, et code d'invitation (groupes avec administrateur). */
export function joinGroup(gid, inviter, code) {
  if (!Store.group(gid)) Store.addGroup({ gid, name: 'Groupe', pending: true, members: {}, left: {} });
  const g = Store.group(gid);
  if (g.pending && code) g.code = code;
  if (!g.members[inviter] && (g.pending || !g.admin)) {
    g.members[inviter] = { pub: Peer.pubOf(inviter), name: Store.contact(inviter)?.name || '' };
    Store.save();
  }
  if (g.pending && Peer.isLinked(inviter)) _sendSync(g, inviter).catch(() => {});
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
  delete g.members[id]; delete g.pins?.[id]; g.left[id] = 1; Store.save();
  if (isAdmin(g)) { g.rk = null; _publish(g).catch(() => {}); }
  _cb.onMembers(g, `${name || 'Un membre'} a quitté le groupe.`);
}

function _sendSync(g, to) {
  const members = { [_me.id]: { pub: _me.pubKeyB64, name: Store.name() } };
  for (const [id, m] of Object.entries(g.members)) if (m.pub) members[id] = { pub: m.pub, name: m.name };
  const have = {};
  for (const m of Store.messages(g.gid)) {
    if (_tooNew(to, m)) continue;
    if (m.from === to || m.to.includes(to)) have[m.id] = { f: m.from, h: [...new Set([_me.id, m.from, ...m.have])] };
  }
  return Peer.send(to, { t: 'sync', gid: g.gid, name: g.pending ? null : g.name, members, have,
                         ids: Store.messages(g.gid).map(m => m.id),
                         pins: Object.fromEntries(Object.entries(g.pins || {}).map(([a, p]) => [a, p.v])),
                         rx: Object.fromEntries(Store.messages(g.gid).filter(m => m.rx).map(m =>
                           [m.id, Object.fromEntries(Object.entries(m.rx).map(([a, r]) => [a, r.v]))])),
                         rv: g.roster?.v || 0, code: g.pending ? g.code : undefined });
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
  if (Object.keys(g.members).length + 1 >= (g.max || CONFIG.MAX_MEMBERS)) return false;
  g.members[id] = { pub, name: _clean(name) };
  _cb.onMembers(g, `${_clean(name) || 'Un membre'} a rejoint le groupe.`);
  return true;
}

async function _onSync(id, f) {
  const g = GROUP_ID.test(f.gid) && Store.group(f.gid);
  if (!g) return;
  let changed = false;

  if (!g.members[id] && g.admin) {
    // Seul l'administrateur fait entrer, et seulement avec le code en cours
    if (g.roster?.env[id] && !isAdmin(g)) return _sendRoster(g, id);
    // Sans code : lien d'avant l'administrateur (un membre déjà admis ignore ce refus)
    if (!isAdmin(g)) return f.code ? undefined : Peer.send(id, { t: 'denied', gid: g.gid });
    if (f.code !== g.invite) return Peer.send(id, { t: 'denied', gid: g.gid });
    delete g.left[id]; delete g.removed[id];
    if (!_addMember(g, id, Peer.pubOf(id), f.members?.[id]?.name)) return Peer.send(id, { t: 'denied', gid: g.gid, full: true });
    await _publish(g);
    changed = true;
  } else if (!g.members[id]) {
    // Groupe sans administrateur : connaître le gid (transmis par le lien) suffit
    delete g.left[id];
    if (!_addMember(g, id, Peer.pubOf(id), f.members?.[id]?.name)) return;
    changed = true;
  }
  // Listes de versions différentes : la plus récente l'emporte
  const rv = g.roster?.v || 0;
  if (rv > (f.rv || 0)) await _sendRoster(g, id);
  else if ((f.rv || 0) > rv && !g.pending) await _sendSync(g, id);

  for (const [mid, m] of g.admin ? [] : _entries(f.members)) {
    if (mid === _me.id || !PEER_ID.test(mid) || g.left[mid] || g.members[mid]?.pub) continue;
    let ok = false;
    try { ok = (await Crypto.pubToId(m.pub)) === mid; } catch {}
    if (!ok) continue;
    if (g.members[mid]) { g.members[mid].pub = m.pub; changed = true; }
    else if (_addMember(g, mid, m.pub, m.name)) changed = true;
  }
  if (g.pending && _clean(f.name)) { g.name = _clean(f.name); delete g.pending; delete g.code; Store.save(); _cb.onMembers(g, null); }

  const want = [];
  for (const [mid, info] of _entries(f.have)) {
    if (!MSG_ID.test(mid) || !Array.isArray(info?.h)) continue;
    const m = Store.message(mid);
    if (!m) { if (info.f !== _me.id) want.push(mid); continue; }
    if (m.conv !== g.gid) continue;
    const fresh = info.h.filter(x => m.to.includes(x) && x !== _me.id && !m.have.includes(x));
    if (fresh.length) { m.have.push(...new Set(fresh)); changed = true; _cb.onDelivery(m); }
  }
  // Ce que `id` n'a pas, d'après sa propre liste (absente avant la v1.6.2 : on ne sait pas)
  const held = Array.isArray(f.ids) ? new Set(f.ids) : null;
  let offer = false;
  for (const m of held ? Store.messages(g.gid) : []) {
    const lacks = !held.has(m.id);
    if (lacks === !!m.lacks?.includes(id)) continue;
    m.lacks = (m.lacks || []).filter(x => x !== id);
    if (lacks) m.lacks.push(id);
    offer = true;
  }
  if (offer) { Store.save(); _cb.onMembers(g, null); }
  if (want.length) await Peer.send(id, { t: 'want', gid: g.gid, ids: want });
  // Épingles plus récentes que les siennes (champ absent avant la v1.9 : il ne les connaît pas)
  if (f.pins && typeof f.pins === 'object') for (const [a, p] of Object.entries(g.pins || {})) {
    if (a !== id && p.v > (Number(f.pins[a]) || 0)) await _sendPin(g, a, id);
  }
  // Réactions plus récentes que les siennes (champ absent avant la v1.10)
  if (held && f.rx && typeof f.rx === 'object') for (const m of Store.messages(g.gid)) {
    if (m.rx && held.has(m.id)) for (const [a, r] of Object.entries(m.rx)) {
      if (a !== id && r.v > (Number(f.rx[m.id]?.[a]) || 0)) await _sendRx(g, m, a, id);
    }
  }
  if (changed) { Store.save(); _announce(g); }
}

// Contexte authentifié : ni le porteur ni un tiers ne peut toucher à ces champs
const _seal = (m, to) => JSON.stringify(['gm', m.conv, m.id, m.from, to, m.ts, m.ttl, m.isImage, m.to]);

async function _envelopes(g, m) {
  if (m.from !== _me.id) return m.env || {};
  const env = {};
  for (const id of m.to) {
    const pub = g.members[id]?.pub;
    if (pub) env[id] = await _wrap(id, pub, m.text, _seal(m, id));
  }
  return env;
}

// Réponse : l'identifiant du message cité, chiffré à part pour que les versions
// d'avant la v1.10 affichent simplement le texte. Un porteur peut l'ôter, pas le changer.
// Ni extrait ni prénom : une citation ne doit pas faire survivre un message effacé.
const _reSeal = (m, to) => JSON.stringify(['re', m.conv, m.id, m.from, to]);
async function _reEnvelopes(g, m) {
  if (m.from !== _me.id || !m.re) return m.renv;
  const env = {};
  for (const id of m.to) if (g.members[id]?.pub) env[id] = await _wrap(id, g.members[id].pub, m.re, _reSeal(m, id));
  return env;
}

async function _sendGroupMsg(g, m, to) {
  if (_tooNew(to, m)) return;
  const env = await _envelopes(g, m);
  if (!env[to]) return; // enveloppe non conservée (photo ou vocal après un redémarrage)
  // Un vocal est lourd : on ne confie à porter que les copies des absents
  if (Crypto.isVoice(m.text)) for (const x of Object.keys(env)) if (x !== to && m.from === _me.id && Peer.isLinked(x) && _hears.has(x)) delete env[x];
  await Peer.send(to, { t: 'gm', gid: g.gid, id: m.id, from: m.from, ts: m.ts, ttl: m.ttl, img: m.isImage, to: m.to, env, re: await _reEnvelopes(g, m) });
}

export async function sendGroup(gid, text, isImage, re) {
  const g  = Store.group(gid);
  if (_muted(g, _me.id, Date.now())) throw new Error('seul l\'administrateur écrit dans ce groupe');
  const to = Object.keys(g.members).filter(id => g.members[id].pub).sort();
  if (!to.length) throw new Error('personne n\'a encore rejoint le groupe');
  const m = { ..._newMessage(gid, text, isImage, re), to };
  Store.addMessage(m);
  // En arrière-plan : une photo lente vers l'un ne bloque pas les autres
  for (const id of to) if (Peer.isLinked(id)) _sendGroupMsg(g, m, id).catch(() => {});
  _cb.onSent?.(g, m);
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
  if (_muted(g, f.from, f.ts)) return;
  if (f.to.length > Math.max(...CONFIG.GROUP_MAX) || !f.to.every(x => PEER_ID.test(x)) || !PEER_ID.test(f.from)) return;
  const author = g.members[f.from];
  if (!author?.pub || Store.message(f.id) || _expiry(f) <= Date.now()) return;

  const m = { id: f.id, conv: g.gid, from: f.from, text: null, isImage: f.img === true, ts: f.ts, ttl: f.ttl,
              expires: _expiry(f), to: f.to, have: [] };
  try { m.text = await _unwrap(author.pub, f.env[_me.id], _seal(m, _me.id)); }
  catch { return; } // enveloppe abîmée ou falsifiée par le porteur
  if (typeof f.re?.[_me.id] === 'string') {
    try { const re = await _unwrap(author.pub, f.re[_me.id], _reSeal(m, _me.id)); if (MSG_ID.test(re)) m.re = re; } catch {}
    m.renv = Object.fromEntries(Object.entries(f.re).filter(([x, e]) => f.to.includes(x) && x !== _me.id && typeof e === 'string'));
  }
  if (!_validText(m.text, m.isImage) || Store.message(f.id)) return;

  m.env = {};
  for (const x of f.to) if (x !== _me.id && x !== id && typeof f.env[x] === 'string') m.env[x] = f.env[x];
  if (id !== f.from) m.have.push(id);
  Store.addMessage(m);
  _cb.onMessage(m);
  _announce(g); // accuse réception, et propose le message aux autres
}

// ── Épingles ──────────────────────────────────────────────────────────
// Chaque membre peut garder UN texte affiché en tête du groupe. Lui seul peut le
// remplacer ou le retirer. Comme un message, l'épingle est chiffrée pour chacun et
// portée par les autres aux absents ; la version la plus récente l'emporte.
// Une épingle retirée laisse un texte vide jusqu'à sa date de fin, pour que
// personne ne remette l'ancienne.

const PIN_MAX = 8000;
const _pinSeal = (g, from, to, p) => JSON.stringify(['pin', g.gid, from, to, p.v, p.exp]);

/** Épingles à afficher, la plus récente d'abord. */
export const pins = g => Object.entries(g.pins || {}).filter(([, p]) => p.text && p.exp > Date.now())
  .map(([from, p]) => ({ from, text: p.text, exp: p.exp, v: p.v })).sort((a, b) => b.v - a.v);

/** Épingle un texte, ou retire le sien (texte vide). */
export async function setPin(gid, text) {
  const g = Store.group(gid);
  if (!g || !canWrite(g)) throw new Error('seul l\'administrateur écrit dans ce groupe');
  g.pins ||= {};
  g.pins[_me.id] = { v: Math.max(Date.now(), (g.pins[_me.id]?.v || 0) + 1), exp: Date.now() + CONFIG.PIN_TTL, text: text.slice(0, PIN_MAX) };
  Store.save(); _cb.onMembers(g, null);
  for (const id of Object.keys(g.members)) if (Peer.isLinked(id)) _sendPin(g, _me.id, id).catch(() => {});
}

async function _sendPin(g, from, to) {
  const p = g.pins[from];
  let env = p.env;
  if (from === _me.id) {
    env = {};
    for (const [id, m] of Object.entries(g.members)) if (m.pub) env[id] = await _wrap(id, m.pub, p.text, _pinSeal(g, from, id, p));
  }
  if (env?.[to]) await Peer.send(to, { t: 'pin', gid: g.gid, from, v: p.v, exp: p.exp, env });
}

async function _onPin(id, f) {
  const g = GROUP_ID.test(f.gid) && Store.group(f.gid);
  const now = Date.now(), newer = () => f.v > (g.pins?.[f.from]?.v || 0);
  if (!g?.members[id] || f.from === _me.id || !g.members[f.from]?.pub) return;
  if (!Number.isSafeInteger(f.v) || !Number.isFinite(f.exp) || f.exp <= now || f.exp > now + CONFIG.PIN_TTL + 3600_000) return;
  if (_muted(g, f.from, f.v) || !newer()) return;
  const p = { v: f.v, exp: f.exp, env: {} };
  try { p.text = await _unwrap(g.members[f.from].pub, f.env[_me.id], _pinSeal(g, f.from, _me.id, p)); }
  catch { return; } // abîmée, ou pas écrite par `from`
  if (p.text.length > PIN_MAX || !newer() || !g.members[f.from]) return;
  for (const [x, e] of _entries(f.env)) if (PEER_ID.test(x) && x !== _me.id && typeof e === 'string') p.env[x] = e;
  (g.pins ||= {})[f.from] = p;
  Store.save(); _cb.onMembers(g, null);
  for (const x of Object.keys(g.members)) if (x !== id && x !== f.from && Peer.isLinked(x)) _sendPin(g, f.from, x).catch(() => {});
}

// ── Réactions ─────────────────────────────────────────────────────────
// Une par personne et par message, effacée avec lui. Même principe que les épingles :
// chiffrée pour chacun, portée aux absents, modifiable par son seul auteur.

export const REACTIONS = ['👍', '❤️', '😂', '😮', '😢', '🙏'];
const _rxSeal = (g, mid, from, to, v) => JSON.stringify(['rx', g.gid, mid, from, to, v]);

/** Réagit, ou retire sa réaction si c'est déjà la même. */
export async function react(mid, e) {
  const m = Store.message(mid), g = m && Store.group(m.conv);
  if (!m || !REACTIONS.includes(e)) return;
  const old = m.rx?.[_me.id];
  (m.rx ||= {})[_me.id] = { e: old?.e === e ? '' : e, v: Math.max(Date.now(), (old?.v || 0) + 1) };
  Store.save(); _cb.onReact?.(m);
  for (const id of g ? Object.keys(g.members) : [m.conv]) if (Peer.isLinked(id)) _sendRx(g, m, _me.id, id).catch(() => {});
}

async function _sendRx(g, m, from, to) {
  const r = m.rx[from];
  if (!g) return Peer.send(to, { t: 'rx', id: m.id, e: r.e, v: r.v });
  let env = r.env;
  if (from === _me.id) {
    env = {};
    for (const [id, x] of Object.entries(g.members)) if (x.pub) env[id] = await _wrap(id, x.pub, r.e, _rxSeal(g, m.id, from, id, r.v));
  }
  if (env?.[to]) await Peer.send(to, { t: 'rx', gid: g.gid, id: m.id, from, v: r.v, env });
}

async function _onRx(id, f) {
  const m = MSG_ID.test(f.id) && Store.message(f.id);
  if (!m || !Number.isSafeInteger(f.v)) return;
  const from = f.gid ? f.from : id, newer = () => f.v > (m.rx?.[from]?.v || 0);
  const g = f.gid ? Store.group(f.gid) : null;
  if (m.conv !== (f.gid || id) || from === _me.id || !newer()) return;
  const r = { e: f.e, v: f.v };
  if (f.gid) {
    if (!g?.members[id] || !g.members[from]?.pub) return;
    try { r.e = await _unwrap(g.members[from].pub, f.env[_me.id], _rxSeal(g, m.id, from, _me.id, f.v)); }
    catch { return; } // abîmée, ou pas écrite par `from`
    r.env = {};
    for (const [x, e] of _entries(f.env)) if (PEER_ID.test(x) && x !== _me.id && typeof e === 'string') r.env[x] = e;
  }
  if ((r.e !== '' && !REACTIONS.includes(r.e)) || !newer()) return;
  (m.rx ||= {})[from] = r;
  Store.save(); _cb.onReact?.(m);
  if (g) for (const x of Object.keys(g.members)) if (x !== id && x !== from && Peer.isLinked(x)) _sendRx(g, m, from, x).catch(() => {});
}

// ── Transmettre les messages d'avant l'arrivée d'un membre ────────────
// Décision explicite d'un membre. Contrairement aux enveloppes, l'auteur n'a
// rien chiffré pour le nouveau : celui-ci doit croire le transmetteur sur
// parole. Le message garde donc la trace `via`, affichée à l'écran.

// Une enveloppe chiffrée par l'auteur pour `id` existe ici : elle partira toute seule
const _arrivesAlone = (g, m, id) => m.to.includes(id) && m.from !== id
  && (m.from === _me.id ? !m.via : !!m.env?.[id] && !!g.members[m.from]);

/** Messages que `id` n'a pas et ne recevra pas tout seul. */
export function missingFor(gid, id) {
  const g = Store.group(gid);
  return Store.messages(gid).filter(m => m.lacks?.includes(id) && !_tooNew(id, m) && !_arrivesAlone(g, m, id));
}

/** Envoie ces messages à `id`. Renvoie le nombre réellement reçu. */
export async function sharePast(gid, id) {
  const list = missingFor(gid, id);
  for (const m of list) {
    await Peer.send(id, { t: 'past', gid, id: m.id, from: m.from, text: m.text, img: m.isImage, ts: m.ts, ttl: m.ttl, re: m.re });
  }
  for (let i = 0; i < 60 && list.some(m => m.lacks.includes(id)) && Peer.isLinked(id); i++) {
    await new Promise(ok => setTimeout(ok, 250));
  }
  return list.filter(m => !m.lacks.includes(id)).length;
}

async function _onPast(id, f) {
  const g = Store.group(f.gid);
  if (!g?.members[id] || !_validBody(f) || !_validText(f.text, f.img === true)) return;
  if (!PEER_ID.test(f.from) || _muted(g, f.from, f.ts)) return;
  if (!Store.message(f.id) && _expiry(f) > Date.now()) {
    const m = { id: f.id, conv: g.gid, from: f.from, text: f.text, isImage: f.img === true, ts: f.ts, ttl: f.ttl,
                expires: _expiry(f), to: [], have: [], via: id, ...(MSG_ID.test(f.re) ? { re: f.re } : {}) };
    Store.addMessage(m);
    _cb.onMessage(m);
    _announce(g); // les autres n'ont plus à le proposer
  }
  await Peer.send(id, { t: 'past-ok', gid: g.gid, id: f.id });
}

function _onPastOk(id, f) {
  const m = Store.message(f.id);
  if (!m || m.conv !== f.gid || !Store.group(f.gid)?.members[id] || !m.lacks?.includes(id)) return;
  m.lacks = m.lacks.filter(x => x !== id);
  Store.save();
}

// ── Administrateur ────────────────────────────────────────────────────
// L'administrateur publie la liste des membres, numérotée et chiffrée pour
// chacun avec sa clé. N'importe quel membre peut la transmettre à un absent,
// personne d'autre ne peut l'écrire. Un membre retiré la reçoit aussi : il
// apprend son retrait et son application efface la conversation.
//
// Groupe d'avant la v1.6 (sans administrateur) : le premier qui prend le rôle
// est retenu par les autres, qui n'en acceptent plus de second.

export const isAdmin   = g => g.admin === _me.id;
export const canInvite = g => !g.pending && (!g.admin || isAdmin(g));

// Groupe d'annonces : `quiet` est l'heure d'activation, les messages d'avant restent valables
const _muted = (g, from, ts) => !!g.quiet && from !== g.admin && ts >= g.quiet;
export const canWrite = g => !_muted(g, _me.id, Date.now());

const _settings = o => ({
  ttl:   CONFIG.GROUP_TTL.includes(o.ttl) ? o.ttl : undefined,
  max:   CONFIG.GROUP_MAX.includes(o.max) ? o.max : undefined,
  quiet: Number.isFinite(o.quiet) && o.quiet > 0 ? o.quiet : undefined,
});

/** Réglages du groupe, publiés avec la liste des membres. Valables pour les prochains messages. */
export async function setSettings(gid, patch) {
  const g = Store.group(gid);
  if (!g || !isAdmin(g)) return;
  Object.assign(g, _settings({ ...g, ...patch }));
  await _publish(g);
}

const _rosterCtx = (gid, admin, to, v) => JSON.stringify(['roster', gid, admin, to, v]);

export async function claimAdmin(gid) {
  const g = Store.group(gid);
  if (!g || g.admin || g.pending) return;
  g.admin   = _me.id;
  g.removed = {};
  g.invite  = Crypto.randomHex(8);
  await _publish(g);
}

export async function removeMember(gid, id) {
  const g = Store.group(gid);
  const m = g?.members[id];
  if (!m || !isAdmin(g)) return;
  delete g.members[id]; delete g.pins?.[id];
  if (m.pub) g.removed[id] = m.pub;
  g.invite = Crypto.randomHex(8); // les anciens liens ne marchent plus
  g.rk = null;                    // ni l'ancienne clé radio
  await _publish(g);
  _cb.onMembers(g, `${m.name || 'Un membre'} a été retiré du groupe.`);
}

async function _publish(g) {
  const v = g.v = (g.v || 0) + 1;
  const members = { [_me.id]: { pub: _me.pubKeyB64, name: Store.name() } };
  const to = { ...g.removed };
  for (const [id, m] of Object.entries(g.members)) if (m.pub) { members[id] = { pub: m.pub, name: m.name }; to[id] = m.pub; }
  g.rk ||= Crypto.randomHex(16);
  const text = id => JSON.stringify({ name: g.name, members, ..._settings(g), ...(members[id] ? { radio: g.rk } : {}) });
  const env  = {};
  for (const [id, pub] of Object.entries(to)) {
    env[id] = await Crypto.encrypt(await Crypto.pairKey(_me, pub), text(id), _rosterCtx(g.gid, _me.id, id, v));
  }
  if (g.v !== v) return; // une version plus récente est déjà en cours
  g.roster = { v, env };
  Store.save();
  for (const id of Object.keys(env)) if (Peer.isLinked(id)) _sendRoster(g, id).catch(() => {});
}

const _sendRoster = (g, to) => Peer.send(to, { t: 'roster', gid: g.gid, admin: g.admin, v: g.roster.v, env: g.roster.env });

async function _onRoster(id, f) {
  const g = GROUP_ID.test(f.gid) && Store.group(f.gid);
  if (!g?.members[id] || !PEER_ID.test(f.admin) || !Number.isSafeInteger(f.v)) return;
  if ((g.admin && g.admin !== f.admin) || isAdmin(g) || f.v <= (g.roster?.v || 0)) return;
  const pub = f.admin === id ? Peer.pubOf(id) : g.members[f.admin]?.pub;
  if (!pub) return;

  let list;
  try { list = JSON.parse(await Crypto.decrypt(await Crypto.pairKey(_me, pub), f.env[_me.id], _rosterCtx(g.gid, f.admin, _me.id, f.v))); }
  catch { return; } // pas écrite par l'administrateur, ou abîmée
  if (f.v <= (g.roster?.v || 0)) return; // une plus récente est arrivée pendant le déchiffrement

  if (!list.members?.[_me.id]) { Store.removeConv(g.gid); _cb.onRemoved(g); return; }

  const next = {};
  for (const [mid, m] of _entries(list.members).slice(0, Math.max(...CONFIG.GROUP_MAX))) {
    if (mid === _me.id || !PEER_ID.test(mid)) continue;
    let ok = false;
    try { ok = (await Crypto.pubToId(m.pub)) === mid; } catch {}
    if (ok) next[mid] = { pub: m.pub, name: g.members[mid]?.name || _clean(m.name) };
  }
  const before = g.members, wasPending = g.pending, hadAdmin = g.admin, wasQuiet = g.quiet, oldTtl = g.ttl;
  const env = {};
  for (const [mid, e] of _entries(f.env)) if (PEER_ID.test(mid) && typeof e === 'string') env[mid] = e;
  Object.assign(g, { admin: f.admin, members: next, left: {}, roster: { v: f.v, env } });
  for (const a of Object.keys(g.pins || {})) if (a !== _me.id && !next[a]) delete g.pins[a];
  Object.assign(g, _settings(list));
  g.rk = /^[0-9a-f]{32}$/.test(list.radio) ? list.radio : null;
  if (_clean(list.name)) g.name = _clean(list.name);
  delete g.pending; delete g.code;
  Store.save();

  const say = [];
  if (!wasPending) {
    for (const mid of Object.keys(next)) if (!before[mid]) say.push(`${next[mid].name || 'Un membre'} a rejoint le groupe.`);
    for (const mid of Object.keys(before)) if (!next[mid]) say.push(`${before[mid].name || 'Un membre'} ne fait plus partie du groupe.`);
    if (!!g.quiet !== !!wasQuiet) say.push(g.quiet ? 'Groupe d\'annonces : seul l\'administrateur peut écrire.' : 'Tout le monde peut de nouveau écrire.');
    if (g.ttl !== oldTtl) say.push('L\'administrateur a changé la durée des prochains messages.');
    if (!hadAdmin) say.push(`${next[f.admin]?.name || 'Un membre'} est l'administrateur du groupe.`);
  }
  _cb.onMembers(g, null);
  say.forEach(t => _cb.onMembers(g, t));
  // Transmettre aux autres, y compris à un membre retiré relié ici
  for (const mid of Object.keys(env)) if (mid !== id && mid !== f.admin && Peer.isLinked(mid)) _sendRoster(g, mid).catch(() => {});
  _announce(g);
}

function _onDenied(id, f) {
  const g = Store.group(f.gid);
  if (!g?.pending || !g.members[id]) return;
  Store.removeConv(g.gid);
  _cb.onRemoved(g, f.full ? 'Ce groupe est complet.' : 'Ce lien n\'est plus valable. Demande un nouveau lien à l\'administrateur du groupe.');
}

// ── Chemins de secours (voir radio/) ──────────────────────────────────

/** Administrateur d'un groupe d'avant la v1.7 : distribue la clé radio. */
export async function ensureRadioKeys() {
  for (const g of Store.groups()) if (isAdmin(g) && !g.rk) await _publish(g);
}

/** Message arrivé par un chemin de secours, signature déjà vérifiée. Vrai s'il est (ou était) bien reçu. */
export function radioMessage(g, p) {
  const f = { id: p.id, ts: p.ts, ttl: g.ttl || CONFIG.TTL.text };
  if (_muted(g, p.from, p.ts)) return false;
  if (!_validBody(f) || !_validText(p.text, false) || _expiry(f) <= Date.now()) return false;
  const known = Store.message(p.id);
  if (known) return known.conv === g.gid && known.from === p.from;
  const m = { ...f, conv: g.gid, from: p.from, text: p.text, isImage: false, expires: _expiry(f), radio: true,
              to: [_me.id, ...Object.keys(g.members)].filter(id => id !== p.from).sort(), have: [] };
  Store.addMessage(m);
  _cb.onMessage(m);
  _announce(g);
  return true;
}

export function radioAck(g, from, id) {
  const m = Store.message(id);
  if (!m || m.conv !== g.gid || m.from !== _me.id || !m.to?.includes(from) || m.have.includes(from)) return;
  m.have.push(from); Store.save(); _cb.onDelivery(m);
}
