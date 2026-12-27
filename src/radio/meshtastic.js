// ═══════════════════════════════════════════════════════════════════
//  ÉTHER — Boîtier Meshtastic relié en Bluetooth
//  Safari n'a pas Web Bluetooth : sur iPhone, ouvrir ÉTHER dans Bluefy ;
//  ailleurs, Chrome. L'appli native remplacera seulement `connect`.
// ═══════════════════════════════════════════════════════════════════

export const PORT = 301; // plage privée 256-511
const HOPS = 3;

const SERVICE   = '6ba1b218-15a8-461f-9fa8-5dcae273eafd';
const TORADIO   = 'f75c76d2-129e-4dad-a1dd-7866124401e7';
const FROMRADIO = '2c55e69e-4993-11ed-b878-0242ac120002';
const FROMNUM   = 'ed9da18c-a800-4f66-a670-aa7547e34453';

// ── Protobuf minimal ──────────────────────────────────────────────────

function _varint(out, v) { while (v > 127) { out.push((v % 128) | 128); v = Math.floor(v / 128); } out.push(v); }
const _int   = (out, f, v) => { _varint(out, f * 8); _varint(out, v); };
const _fix32 = (out, f, v) => { _varint(out, f * 8 + 5); out.push(v & 255, (v >>> 8) & 255, (v >>> 16) & 255, (v >>> 24) & 255); };
const _bytes = (out, f, b) => { _varint(out, f * 8 + 2); _varint(out, b.length); for (const x of b) out.push(x); };

/** ToRadio { packet { to: tous, decoded { portnum, payload }, id, hop_limit } } */
export function encodePacket(payload, id = crypto.getRandomValues(new Uint32Array(1))[0] || 1) {
  const data = [], packet = [], out = [];
  _int(data, 1, PORT); _bytes(data, 2, payload);
  _fix32(packet, 2, 0xffffffff); _bytes(packet, 4, data); _fix32(packet, 6, id); _int(packet, 9, HOPS);
  _bytes(out, 1, packet);
  return Uint8Array.from(out);
}
export function encodeWantConfig(id) { const out = []; _int(out, 3, id); return Uint8Array.from(out); }

function _parse(b) {
  const f = {};
  let i = 0;
  const num = () => {
    let r = 0, m = 1, x;
    do { if (i >= b.length) throw new Error('tronqué'); x = b[i++]; r += (x & 127) * m; m *= 128; } while (x & 128);
    return r;
  };
  while (i < b.length) {
    const k = num(), type = k % 8;
    let v;
    if (type === 0) v = num();
    else if (type === 5) { v = (b[i] | (b[i + 1] << 8) | (b[i + 2] << 16) | (b[i + 3] << 24)) >>> 0; i += 4; }
    else if (type === 1) i += 8;
    else if (type === 2) { const n = num(); v = b.slice(i, i + n); i += n; }
    else throw new Error('type inconnu');
    if (i > b.length) throw new Error('tronqué');
    f[Math.floor(k / 8)] = v;
  }
  return f;
}

/** FromRadio → { from, payload } pour nos paquets, sinon null. */
export function decodePacket(bytes) {
  try {
    const top = _parse(bytes);
    if (!top[2]) return null;
    const p = _parse(top[2]);
    if (!p[4]) return null; // chiffré pour un autre canal
    const d = _parse(p[4]);
    return d[1] === PORT && d[2] ? { from: p[1] || 0, payload: d[2] } : null;
  } catch { return null; }
}

// ── Liaison Bluetooth ─────────────────────────────────────────────────

export const isSupported = () => !!globalThis.navigator?.bluetooth;

/** Ouvre le sélecteur de boîtiers (doit suivre un appui). onPacket(émetteur, octets), onClose(). */
export async function connect({ onPacket, onClose }) {
  const device = await navigator.bluetooth.requestDevice({ filters: [{ services: [SERVICE] }] });
  try {
    const service = await (await device.gatt.connect()).getPrimaryService(SERVICE);
    const [toRadio, fromRadio, fromNum] = await Promise.all([TORADIO, FROMRADIO, FROMNUM].map(u => service.getCharacteristic(u)));

    // Une seule opération Bluetooth à la fois
    let last = Promise.resolve();
    const op = fn => { const p = last.then(fn); last = p.catch(() => {}); return p; };

    let draining = false, again = false;
    const drain = async () => {
      if (draining) { again = true; return; }
      draining = true;
      try {
        do {
          again = false;
          for (;;) {
            const v = await op(() => fromRadio.readValue());
            if (!v?.byteLength) break;
            const got = decodePacket(new Uint8Array(v.buffer, v.byteOffset, v.byteLength));
            if (got) onPacket(got.from, got.payload);
          }
        } while (again);
      } catch (e) { console.warn('[radio] lecture', e?.message); }
      draining = false;
    };
    const write = async bytes => { await op(() => toRadio.writeValue(bytes)); drain(); };

    device.addEventListener('gattserverdisconnected', () => onClose(), { once: true });
    await fromNum.startNotifications();
    fromNum.addEventListener('characteristicvaluechanged', drain);
    await write(encodeWantConfig(crypto.getRandomValues(new Uint32Array(1))[0]));
    return { name: device.name || 'boîtier', send: payload => write(encodePacket(payload)), close: () => device.gatt.disconnect() };
  } catch (e) {
    if (device.gatt.connected) device.gatt.disconnect();
    throw e;
  }
}
