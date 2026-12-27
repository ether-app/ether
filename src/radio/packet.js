// ═══════════════════════════════════════════════════════════════════
//  ÉTHER — Paquet compact, indépendant du chemin (LoRa, passerelle, Bluetooth)
//
//  Un « colis » est chiffré avec la clé radio du groupe : un seul envoi suffit
//  pour tout le monde. Cette clé étant partagée, elle ne prouve pas QUI écrit :
//  le colis porte donc une signature courte (8 octets) par destinataire, faite
//  avec la clé que lui seul partage avec l'auteur.
//
//  Colis   : aléa 12 · AES-GCM( genre 1 · auteur 4 · date 4 · n 1 · n × 8 · corps ) + 12
//  Message : corps = identifiant 16 · texte UTF-8      Accusé : corps = identifiant 16
//  Morceau : 0xE1 · étiquette du groupe 4 · numéro de colis 2 · (rang, total) 1 · 192 max
// ═══════════════════════════════════════════════════════════════════

import * as Crypto from '../crypto.js';

export const MSG = 1, ACK = 2;
export const PACKET_MAX = 200; // Meshtastic accepte 233 octets ; marge pour les boîtiers modifiés
const HEAD = 8, BODY = PACKET_MAX - HEAD, MAX_PARTS = 4, MAGIC = 0xe1;
const FIXED = 12 + 12 + 10;    // aléa, sceau AES-GCM, en-tête interne

const _utf8 = s => new TextEncoder().encode(s);
const _hex  = b => [...b].map(x => x.toString(16).padStart(2, '0')).join('');
const _unhex = h => Uint8Array.from(h.match(/../g), x => parseInt(x, 16));
const _join = (...parts) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let i = 0;
  for (const p of parts) { out.set(p, i); i += p.length; }
  return out;
};
const _u32 = n => Uint8Array.of(n >>> 24, n >>> 16, n >>> 8, n);
const _rd32 = (b, i) => ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0;
const _short = id => _unhex(id.slice(2, 10)); // 4 premiers octets de l'identifiant

const idBytes = uuid => _unhex(uuid.replace(/-/g, ''));
const idText  = b => _hex(b).replace(/(.{8})(.{4})(.{4})(.{4})(.{12})/, '$1-$2-$3-$4-$5');

// ── Clés ──────────────────────────────────────────────────────────────

const _groupKeys = new Map();
/** { key, tag } dérivés de la clé radio du groupe (32 caractères hexadécimaux). */
export function groupKey(gid, rk) {
  const k = gid + rk;
  if (!_groupKeys.has(k)) _groupKeys.set(k, (async () => {
    const bits = await Crypto.hkdf(_unhex(rk), 'ether-radio|' + gid, 288);
    return { key: await crypto.subtle.importKey('raw', bits.slice(0, 32), 'AES-GCM', false, ['encrypt', 'decrypt']), tag: bits.slice(32) };
  })());
  return _groupKeys.get(k);
}

async function _sign(me, pub, from, to, data) {
  const mac = await crypto.subtle.sign('HMAC', await Crypto.pairMacKey(me, pub), _join(_utf8(`${from}|${to}|`), data));
  return new Uint8Array(mac).slice(0, 8);
}

// ── Colis ─────────────────────────────────────────────────────────────

/** Octets de texte transmissibles à `n` destinataires. */
export const textRoom = n => MAX_PARTS * BODY - FIXED - 8 * n - 16;

/** to : { identifiant: cléPublique }. Texte absent = accusé de réception. */
export async function seal(me, gk, to, { id, ts, text }) {
  const nonce = crypto.getRandomValues(new Uint8Array(12));
  const kind  = text === undefined ? ACK : MSG;
  const body  = kind === MSG ? _join(idBytes(id), _utf8(text)) : idBytes(id);
  const lead  = _join(Uint8Array.of(kind), _short(me.id), _u32(Math.floor(ts / 1000)));
  const signed = _join(nonce, lead, body);
  const ids  = Object.keys(to);
  const macs = await Promise.all(ids.map(x => _sign(me, to[x], me.id, x, signed)));
  const plain = _join(lead, Uint8Array.of(ids.length), ...macs, body);
  const sealed = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce, tagLength: 96 }, gk.key, plain);
  const blob = _join(nonce, new Uint8Array(sealed));
  if (blob.length > MAX_PARTS * BODY) throw new Error('trop long pour la radio');
  return blob;
}

/**
 * Ouvre un colis du groupe. members : { identifiant: cléPublique }.
 * Renvoie null s'il n'est pas du groupe ; `trusted` dit si la signature m'est destinée et juste.
 */
export async function open(me, gk, members, blob) {
  let p;
  try {
    p = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: blob.slice(0, 12), tagLength: 96 }, gk.key, blob.slice(12)));
  } catch { return null; }
  const n = p[9], at = 10 + 8 * n;
  if (p.length < at + 16) return null;
  const from = Object.keys(members).find(id => _hex(_short(id)) === _hex(p.slice(1, 5)));
  const out = { kind: p[0], from, ts: _rd32(p, 5) * 1000, id: idText(p.slice(at, at + 16)), trusted: false };
  if (!from) return out;
  const mac = _hex(await _sign(me, members[from], from, me.id, _join(blob.slice(0, 12), p.slice(0, 9), p.slice(at))));
  for (let i = 0; i < n; i++) if (_hex(p.slice(10 + 8 * i, 18 + 8 * i)) === mac) out.trusted = true;
  if (out.kind === MSG) {
    try { out.text = new TextDecoder('utf-8', { fatal: true }).decode(p.slice(at + 16)); } catch { out.trusted = false; }
  }
  return out;
}

// ── Morceaux ──────────────────────────────────────────────────────────

export function split(tag, blob) {
  const num = crypto.getRandomValues(new Uint8Array(2));
  const n   = Math.ceil(blob.length / BODY);
  return Array.from({ length: n }, (_, i) =>
    _join(Uint8Array.of(MAGIC), tag, num, Uint8Array.of((i << 4) | n), blob.slice(i * BODY, (i + 1) * BODY)));
}

/** Réassemble les morceaux reçus. Renvoie { tag, blob } quand un colis est complet. */
export function createJoiner({ keepMs = 120_000, max = 50 } = {}) {
  const open = new Map();
  return (from, b, now = Date.now()) => {
    if (b.length <= HEAD || b[0] !== MAGIC) return null;
    const i = b[7] >> 4, n = b[7] & 15;
    if (!n || n > MAX_PARTS || i >= n) return null;
    const tag = _hex(b.slice(1, 5));
    if (n === 1) return { tag, blob: b.slice(HEAD) };
    for (const [k, v] of open) if (now - v.at > keepMs) open.delete(k);
    const key = `${from}|${_hex(b.slice(1, 7))}|${n}`;
    if (!open.has(key)) {
      if (open.size >= max) open.delete(open.keys().next().value);
      open.set(key, { at: now, parts: [] });
    }
    const e = open.get(key);
    e.parts[i] = b.slice(HEAD);
    if (Object.keys(e.parts).length < n) return null;
    open.delete(key);
    return { tag, blob: _join(...e.parts) };
  };
}

export const tagText = tag => _hex(tag);
