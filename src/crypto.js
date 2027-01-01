// ═══════════════════════════════════════════════════════════════════
//  ÉTHER — Crypto
//  - Identité   : paire ECDH P-256
//  - Échange    : ECDH → secret partagé
//  - Chiffrement: AES-GCM 256 bits
// ═══════════════════════════════════════════════════════════════════

const STORE_PRIV = 'ether_privkey';
const STORE_PUB  = 'ether_pubkey';

// Conversion octets → base64 par blocs : String.fromCharCode(...gros tableau)
// dépasse la pile (« Maximum call stack size exceeded ») au-delà de ~65 000 octets.
export function bytesToB64(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin);
}

async function generateKeypair() {
  return crypto.subtle.generateKey(
    { name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveKey', 'deriveBits'],
  );
}

export async function exportPub(publicKey) {
  const raw = await crypto.subtle.exportKey('raw', publicKey);
  return bytesToB64(new Uint8Array(raw));
}

async function exportPriv(privateKey) {
  return crypto.subtle.exportKey('jwk', privateKey);
}

async function importPub(b64) {
  const raw = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
  return crypto.subtle.importKey('raw', raw, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
}

async function importPriv(jwk) {
  return crypto.subtle.importKey('jwk', jwk, { name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveKey', 'deriveBits']);
}

export async function pubToId(b64) {
  const raw    = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
  const digest = await crypto.subtle.digest('SHA-256', raw);
  return 'e-' + Array.from(new Uint8Array(digest)).slice(0, 10)
    .map(b => b.toString(16).padStart(2, '0')).join('');
}

export async function loadOrGenerate({ ephemeral = false, stored = null } = {}) {
  if (ephemeral) {
    // Mode sans trace : clé jamais écrite sur l'appareil, nouvelle identité à chaque ouverture
    localStorage.removeItem(STORE_PUB);
    localStorage.removeItem(STORE_PRIV);
    const pair      = await crypto.subtle.generateKey(
      { name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveKey', 'deriveBits'],
    );
    const pubKeyB64 = await exportPub(pair.publicKey);
    return { privateKey: pair.privateKey, publicKey: pair.publicKey, pubKeyB64, id: await pubToId(pubKeyB64) };
  }

  const storedPub  = stored ? stored.pub  : localStorage.getItem(STORE_PUB);
  const storedPriv = stored ? stored.priv : localStorage.getItem(STORE_PRIV);

  if (storedPub && storedPriv) {
    try {
      const privateKey = await importPriv(JSON.parse(storedPriv));
      const publicKey  = await importPub(storedPub);
      const id         = await pubToId(storedPub);
      return { privateKey, publicKey, pubKeyB64: storedPub, id };
    } catch (e) { if (stored) throw e; /* sinon : régénérer */ }
  }

  const pair      = await generateKeypair();
  const pubKeyB64 = await exportPub(pair.publicKey);
  const privJwk   = await exportPriv(pair.privateKey);
  const id        = await pubToId(pubKeyB64);

  localStorage.setItem(STORE_PUB,  pubKeyB64);
  localStorage.setItem(STORE_PRIV, JSON.stringify(privJwk));

  return { privateKey: pair.privateKey, publicKey: pair.publicKey, pubKeyB64, id };
}

/** Clés enregistrées en clair (sans coffre). */
export const storedKeys = () => ({ pub: localStorage.getItem(STORE_PUB), priv: localStorage.getItem(STORE_PRIV) });
export function setStoredKeys(k) {
  if (k) { localStorage.setItem(STORE_PUB, k.pub); localStorage.setItem(STORE_PRIV, k.priv); }
  else   { localStorage.removeItem(STORE_PUB); localStorage.removeItem(STORE_PRIV); }
}

// Code de sécurité : empreinte des DEUX clés publiques, identique des deux côtés.
// À comparer de vive voix ; un intermédiaire produirait un code différent.
// 5 groupes de 5 chiffres (~83 bits).
export async function safetyCode(pubA, pubB) {
  const [x, y]  = [pubA, pubB].sort();
  const digest  = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(x + '|' + y)));
  const view    = new DataView(digest.buffer);
  const groups  = [];
  for (let i = 0; i < 5; i++) groups.push(String(view.getUint32(i * 4) % 100000).padStart(5, '0'));
  return groups.join(' ');
}

// Seules les photos produites par compressImage (JPEG en base64) sont affichées :
// une URL externe ferait fuiter l'adresse IP du destinataire.
const SAFE_IMAGE = /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/]+=*$/;
export function isSafeImage(src) {
  return typeof src === 'string' && src.length < 8_000_000 && SAFE_IMAGE.test(src);
}

// Message vocal : « data:audio/mp4;d=<secondes>;base64,… ». La nature du message se lit dans
// son texte chiffré : ni un porteur ni un champ en clair ne peut la changer.
const SAFE_VOICE = /^data:audio\/(mp4|webm|ogg);d=(\d{1,3});base64,([A-Za-z0-9+/]+=*)$/;
export const isVoice = t => typeof t === 'string' && t.startsWith('data:audio/');
/** { mime, seconds, data } ou null si le format n'est pas celui attendu. */
export function parseVoice(t) {
  const r = isVoice(t) && t.length < 1_500_000 && SAFE_VOICE.exec(t);
  return r ? { mime: 'audio/' + r[1], seconds: Number(r[2]), data: r[3] } : null;
}

export async function deriveSharedKey(ourPrivateKey, theirPubKeyB64) {
  const theirPubKey = await importPub(theirPubKeyB64);
  return crypto.subtle.deriveKey(
    { name: 'ECDH', public: theirPubKey },
    ourPrivateKey,
    { name: 'AES-GCM', length: 256 },
    false, ['encrypt', 'decrypt'],
  );
}

// Clé partagée avec un contact, gardée en mémoire (une seule dérivation par clé publique)
const _pairKeys = new Map();
export function pairKey(identity, theirPubB64) {
  if (!_pairKeys.has(theirPubB64)) {
    const p = deriveSharedKey(identity.privateKey, theirPubB64);
    p.catch(() => _pairKeys.delete(theirPubB64));
    _pairKeys.set(theirPubB64, p);
  }
  return _pairKeys.get(theirPubB64);
}

// ── Clés temporaires ──────────────────────────────────────────────────
// La clé d'identité prouve QUI parle ; une clé temporaire, détruite ensuite,
// empêche de relire les anciens échanges si l'identité est volée plus tard.

const _dh = async (priv, pubB64) => new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: await importPub(pubB64) }, priv, 256));

export async function tempPair(extractable = false) {
  const p = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, extractable, ['deriveBits']);
  return { priv: p.privateKey, pub: await exportPub(p.publicKey), jwk: extractable ? await exportPriv(p.privateKey) : null };
}
export const importTemp = jwk => crypto.subtle.importKey('jwk', jwk, { name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']);

/** Clé AES tirée de l'identité ET d'une paire temporaire. */
export async function mixedKey(identity, theirPub, tempPriv, theirTemp, info) {
  const a = await _dh(identity.privateKey, theirPub), b = await _dh(tempPriv, theirTemp);
  const both = new Uint8Array(64); both.set(a); both.set(b, 32);
  return crypto.subtle.importKey('raw', await hkdf(both, info, 256), 'AES-GCM', false, ['encrypt', 'decrypt']);
}

export async function hkdf(secret, info, bits) {
  const k = await crypto.subtle.importKey('raw', secret, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits(
    { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: new TextEncoder().encode(info) }, k, bits));
}

// Clé de signature courte (chemins radio), distincte de la clé de chiffrement
const _macKeys = new WeakMap(); // clé privée → Map(clé publique → clé)
export function pairMacKey(identity, theirPubB64) {
  if (!_macKeys.has(identity.privateKey)) _macKeys.set(identity.privateKey, new Map());
  const mine = _macKeys.get(identity.privateKey);
  if (!mine.has(theirPubB64)) {
    const p = (async () => {
      const bits = await crypto.subtle.deriveBits({ name: 'ECDH', public: await importPub(theirPubB64) }, identity.privateKey, 256);
      return crypto.subtle.importKey('raw', await hkdf(bits, 'ether-radio-mac', 256), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    })();
    p.catch(() => mine.delete(theirPubB64));
    mine.set(theirPubB64, p);
  }
  return mine.get(theirPubB64);
}

export function randomHex(bytes) {
  return Array.from(crypto.getRandomValues(new Uint8Array(bytes))).map(b => b.toString(16).padStart(2, '0')).join('');
}

// `context` (facultatif) est authentifié sans être chiffré : le message devient
// indéchiffrable s'il est rejoué ailleurs ou si ses métadonnées sont modifiées.
function _gcm(iv, context) {
  return context === undefined
    ? { name: 'AES-GCM', iv }
    : { name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(context) };
}

export async function encrypt(sharedKey, plaintext, context) {
  const iv      = crypto.getRandomValues(new Uint8Array(12));
  const encoded = new TextEncoder().encode(plaintext);
  const cipher  = await crypto.subtle.encrypt(_gcm(iv, context), sharedKey, encoded);
  const out     = new Uint8Array(12 + cipher.byteLength);
  out.set(iv); out.set(new Uint8Array(cipher), 12);
  return bytesToB64(out);
}

export async function decrypt(sharedKey, b64, context) {
  const data      = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
  const decrypted = await crypto.subtle.decrypt(
    _gcm(data.slice(0, 12), context), sharedKey, data.slice(12),
  );
  return new TextDecoder().decode(decrypted);
}

// ── Compression photo ─────────────────────────────────────────────────

export function compressImage(file, maxPx, quality) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      URL.revokeObjectURL(url);
      let { width, height } = img;
      if (width > maxPx || height > maxPx) {
        if (width > height) { height = Math.round(height * maxPx / width);  width = maxPx; }
        else                { width  = Math.round(width  * maxPx / height); height = maxPx; }
      }
      const canvas = document.createElement('canvas');
      canvas.width = width; canvas.height = height;
      canvas.getContext('2d').drawImage(img, 0, 0, width, height);
      resolve(canvas.toDataURL('image/jpeg', quality));
    };
    img.onerror = reject;
    img.src = url;
  });
}
