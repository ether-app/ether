// ═══════════════════════════════════════════════════════════════════
//  ÉTHER — État local : contacts, groupes, messages
//  La mémoire fait foi ; localStorage n'est qu'une copie (sauf en mode
//  sans trace, où rien n'est écrit). Chaque message appartient à UNE
//  conversation (`conv` = identifiant du contact ou du groupe).
// ═══════════════════════════════════════════════════════════════════

const KEY = 'ether_state';
const MAX_PER_CONV = 500;

const EMPTY = () => ({ name: '', contacts: {}, groups: {}, msgs: [], unread: {}, removed: {} });

let _s = EMPTY();
let _ephemeral = false;

export function init(ephemeral) {
  _ephemeral = ephemeral;
  _s = EMPTY();
  try {
    localStorage.removeItem('ether_messages'); // format ≤ 1.4 : conversations mélangées
    if (ephemeral) localStorage.removeItem(KEY);
    else _s = { ..._s, ...JSON.parse(localStorage.getItem(KEY) || '{}') };
  } catch { /* stockage indisponible ou abîmé : on repart de zéro */ }
  purge();
}

export const isEphemeral = () => _ephemeral;

export function save() {
  if (_ephemeral) return;
  // Jamais écrits : les messages à lecture unique, et les copies chiffrées de
  // photos destinées aux autres membres (trop lourdes pour localStorage).
  const light = _s.msgs.filter(m => !m.burn).map(m => (m.isImage && m.env ? { ...m, env: undefined } : m));
  try {
    localStorage.setItem(KEY, JSON.stringify({ ..._s, msgs: light }));
  } catch {
    // Quota dépassé : les photos restent en mémoire, le reste est sauvegardé
    try { localStorage.setItem(KEY, JSON.stringify({ ..._s, msgs: light.filter(m => !m.isImage) })); } catch {}
  }
}

export function purge() {
  const now  = Date.now();
  const live = _s.msgs.filter(m => m.expires > now);
  if (live.length !== _s.msgs.length) { _s.msgs = live; save(); }
}

// ── Profil ────────────────────────────────────────────────────────────
export const name = () => _s.name;
export function setName(n) { _s.name = n; save(); }

// ── Contacts ──────────────────────────────────────────────────────────
export const contacts = () => Object.values(_s.contacts);
export const contact  = id => _s.contacts[id];
export function addContact(id, patch = {}) {
  _s.contacts[id] = { id, name: '', verified: false, ...(_s.contacts[id] || {}), ...patch };
  delete _s.removed[id];
  save();
}
/** Contact supprimé par l'utilisateur : il ne réapparaît pas de lui-même. */
export const isRemoved = id => !!_s.removed[id];
export function removeContact(id) { _s.removed[id] = 1; removeConv(id); }

// ── Groupes ───────────────────────────────────────────────────────────
export const groups = () => Object.values(_s.groups);
export const group  = gid => _s.groups[gid];
export function addGroup(g) { _s.groups[g.gid] = g; save(); }

export function removeConv(conv) {
  delete _s.contacts[conv];
  delete _s.groups[conv];
  delete _s.unread[conv];
  _s.msgs = _s.msgs.filter(m => m.conv !== conv);
  save();
}

// ── Messages ──────────────────────────────────────────────────────────
export const messages = conv => _s.msgs.filter(m => m.conv === conv && m.expires > Date.now()).sort((a, b) => a.ts - b.ts);
export const message  = id => _s.msgs.find(m => m.id === id);

export function addMessage(m) {
  _s.msgs.push(m);
  const same = _s.msgs.filter(x => x.conv === m.conv);
  if (same.length > MAX_PER_CONV) _s.msgs.splice(_s.msgs.indexOf(same[0]), 1);
  save();
}
export function removeMessage(id) { _s.msgs = _s.msgs.filter(m => m.id !== id); save(); }

// ── Non lus ───────────────────────────────────────────────────────────
export const unread = conv => _s.unread[conv] || 0;
export function setUnread(conv, n) { _s.unread[conv] = n; save(); }
