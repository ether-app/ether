// ═══════════════════════════════════════════════════════════════════
//  ÉTHER — État local : contacts, groupes, messages
//  La mémoire fait foi ; localStorage n'est qu'une copie (sauf en mode
//  sans trace, où rien n'est écrit). Chaque message appartient à UNE
//  conversation (`conv` = identifiant du contact ou du groupe).
// ═══════════════════════════════════════════════════════════════════

import { isVoice } from './crypto.js';

const KEY = 'ether_state';
const MAX_PER_CONV = 500;

const EMPTY = () => ({ name: '', contacts: {}, groups: {}, msgs: [], unread: {}, removed: {}, myKeys: [], keys: {} });

let _s = EMPTY();
let _ephemeral = false;
let _vault = null; // écriture dans le coffre, si un code est choisi

export function init(ephemeral, vault = null, state = null) {
  _ephemeral = ephemeral;
  _vault = vault;
  _s = EMPTY();
  try {
    localStorage.removeItem('ether_messages'); // format ≤ 1.4 : conversations mélangées
    if (ephemeral) localStorage.removeItem(KEY);
    else if (vault) _s = { ..._s, ...JSON.parse(state) };
    else _s = { ..._s, ...JSON.parse(localStorage.getItem(KEY) || '{}') };
  } catch { /* stockage indisponible ou abîmé : on repart de zéro */ }
  purge();
}

export const isEphemeral = () => _ephemeral;

/** Passe du stockage en clair au coffre (`write`), ou l'inverse (null). */
export function setVault(write) {
  _vault = write;
  if (write) localStorage.removeItem(KEY); else save();
}

/** État à enregistrer, en texte. */
export function snapshot(drop = 0) { // 1 : sans les photos, 2 : sans les vocaux non plus
  // Jamais écrits : les messages à lecture unique, et les copies chiffrées de
  // photos et de vocaux destinées aux autres membres (trop lourdes pour localStorage).
  const light = _s.msgs.filter(m => !m.burn).map(m => ((m.isImage || isVoice(m.text)) && m.env ? { ...m, env: undefined } : m));
  return JSON.stringify({ ..._s, msgs: light.filter(m => !(drop && m.isImage) && !(drop > 1 && isVoice(m.text))) });
}

export function save() {
  if (_ephemeral) return;
  if (_vault) { _vault(snapshot); return; }
  for (const drop of [0, 1, 2]) { // quota dépassé : photos puis vocaux restent en mémoire
    try { localStorage.setItem(KEY, snapshot(drop)); return; } catch {}
  }
}

export function purge() {
  const now  = Date.now();
  const live = _s.msgs.filter(m => m.expires > now);
  let changed = live.length !== _s.msgs.length;
  _s.msgs = live;
  for (const g of Object.values(_s.groups)) for (const [id, p] of Object.entries(g.pins || {})) {
    if (p.exp <= now) { delete g.pins[id]; changed = true; }
  }
  if (changed) save();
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

// ── Clés temporaires ──────────────────────────────────────────────────
export const myKeys = () => _s.myKeys;
export function setMyKeys(list) { _s.myKeys = list; save(); }
export const keyOf = id => _s.keys[id];
export function setKeyOf(id, k) { _s.keys[id] = k; save(); }

// ── Non lus ───────────────────────────────────────────────────────────
export const unread = conv => _s.unread[conv] || 0;
export function setUnread(conv, n) { _s.unread[conv] = n; save(); }
