// ═══════════════════════════════════════════════════════════════════
//  ÉTHER — Coffre : stockage chiffré par un code (facultatif)
//
//  Une clé aléatoire chiffre l'identité et les conversations ; le code ne sert
//  qu'à ouvrir cette clé. Le code n'est jamais enregistré : oublié, tout est
//  perdu. Quelqu'un qui copie le stockage peut essayer des codes ailleurs :
//  seul un code long le protège vraiment (PBKDF2 ralentit chaque essai).
// ═══════════════════════════════════════════════════════════════════

import * as Crypto from './crypto.js';

const META = 'ether_vault', BOX = 'ether_box';
const ITER = 600_000;
export const MIN = 6;

let _key = null, _keys = null; // clé des données, identité
let _next = null, _busy = null;

export const exists = () => { try { return !!localStorage.getItem(META); } catch { return false; } };
export const isOpen = () => !!_key;

async function _fromCode(code, salt, iter) {
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(code.normalize('NFKC')), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt: new TextEncoder().encode(salt), iterations: iter },
    base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}
const _import = hex => crypto.subtle.importKey('raw', Uint8Array.from(hex.match(/../g), h => parseInt(h, 16)), 'AES-GCM', false, ['encrypt', 'decrypt']);

/** Crée le coffre. `keys` : { pub, priv } de l'identité ; `state` : voir `write`. */
export async function create(code, keys, state) {
  const salt = Crypto.randomHex(16), hex = Crypto.randomHex(32);
  const meta = { v: 1, salt, iter: ITER, key: await Crypto.encrypt(await _fromCode(code, salt, ITER), hex, META) };
  _key = await _import(hex); _keys = keys;
  try {
    await _put(state);
    localStorage.setItem(META, JSON.stringify(meta)); // en dernier : avant, l'ancien stockage fait foi
  } catch (e) { _key = _keys = null; localStorage.removeItem(BOX); throw e; }
}

/** Ouvre le coffre : { keys, state }, ou null si le code est faux. */
export async function open(code) {
  const meta = JSON.parse(localStorage.getItem(META));
  let hex;
  try { hex = await Crypto.decrypt(await _fromCode(code, meta.salt, meta.iter), meta.key, META); } catch { return null; }
  _key = await _import(hex);
  const box = JSON.parse(await Crypto.decrypt(_key, localStorage.getItem(BOX), BOX));
  _keys = box.keys;
  return box;
}

async function _put(state) {
  const seal = light => Crypto.encrypt(_key, JSON.stringify({ keys: _keys, state: state(light) }), BOX);
  const full = await seal(false);
  try { localStorage.setItem(BOX, full); }
  catch { localStorage.setItem(BOX, await seal(true)); } // quota dépassé : sans les photos
}

/** Enregistre `state(sansPhotos)`. Des demandes rapprochées ne font qu'une écriture, toujours la plus récente. */
export function write(state) {
  _next = state;
  _busy ||= (async () => {
    while (_next && _key) { const s = _next; _next = null; try { await _put(s); } catch (e) { console.warn('[coffre]', e?.message); } }
    _busy = null;
  })();
  return _busy;
}

/** Retire le coffre et rend { pub, priv }. */
export async function remove() {
  await _busy;
  const keys = _keys;
  _key = _keys = _next = null;
  localStorage.removeItem(META); localStorage.removeItem(BOX);
  return keys;
}
