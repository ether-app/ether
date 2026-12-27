// node --test tests/
import test from 'node:test';
import assert from 'node:assert/strict';
globalThis.localStorage ??= { getItem: () => null, setItem() {}, removeItem() {} };
const Crypto = await import('../src/crypto.js');
const P = await import('../src/radio/packet.js');
const M = await import('../src/radio/meshtastic.js');

const people = await Promise.all(Array.from({ length: 10 }, () => Crypto.loadOrGenerate({ ephemeral: true })));
const [a, b, c] = people;
const pubs = (...l) => Object.fromEntries(l.map(p => [p.id, p.pubKeyB64]));
const gk = await P.groupKey('g-' + '1'.repeat(32), 'ab'.repeat(16));
const msg = (text, id = crypto.randomUUID()) => ({ id, ts: 1_800_000_000_000, text });

test('aller-retour : chaque destinataire lit et reconnaît l’auteur', async () => {
  const m = msg('Rendez-vous au café, entrée côté rivière 🙂');
  const blob = await P.seal(a, gk, pubs(b, c), m);
  for (const who of [b, c]) {
    const got = await P.open(who, gk, pubs(a, b, c), blob);
    assert.deepEqual(got, { kind: P.MSG, from: a.id, ts: m.ts, id: m.id, trusted: true, text: m.text });
  }
});

test('un message court pour quatre personnes tient dans un seul paquet', async () => {
  const blob = await P.seal(a, gk, pubs(...people.slice(1, 5)), msg('x'.repeat(100)));
  const parts = P.split(gk.tag, blob);
  assert.equal(parts.length, 1);
  assert.ok(parts[0].length <= P.PACKET_MAX);
});

test('un membre ne peut pas signer à la place d’un autre', async () => {
  // c connaît la clé du groupe mais se fait passer pour a auprès de b
  const forged = await P.seal({ ...c, id: a.id }, gk, pubs(b), msg('Bonjour'));
  const got = await P.open(b, gk, pubs(a, c), forged);
  assert.equal(got.from, a.id);
  assert.equal(got.trusted, false);
});

test('colis modifié, autre groupe, auteur inconnu : refusés', async () => {
  const blob = await P.seal(a, gk, pubs(b), msg('ok'));
  const bad = blob.slice(); bad[20] ^= 1;
  assert.equal(await P.open(b, gk, pubs(a), bad), null);
  assert.equal(await P.open(b, await P.groupKey('g-x', 'cd'.repeat(16)), pubs(a), blob), null);
  assert.equal((await P.open(b, gk, pubs(c), blob)).trusted, false);
});

test('accusé de réception', async () => {
  const id = crypto.randomUUID();
  const got = await P.open(a, gk, pubs(b), await P.seal(b, gk, pubs(a), { id, ts: 1_800_000_000_000 }));
  assert.equal(got.kind, P.ACK); assert.equal(got.id, id); assert.equal(got.trusted, true);
});

test('long message : morceaux dans le désordre, doublons, limite', async () => {
  const text = 'é'.repeat(Math.floor(P.textRoom(9) / 2));
  const blob = await P.seal(a, gk, pubs(...people.slice(1)), msg(text));
  const parts = P.split(gk.tag, blob);
  assert.equal(parts.length, 4);
  const join = P.createJoiner();
  let whole = null;
  for (const i of [2, 0, 0, 3, 1]) { assert.equal(whole, null); whole = join(7, parts[i]); }
  assert.deepEqual(whole.blob, blob);
  assert.equal((await P.open(b, gk, pubs(a), whole.blob)).text, text);
  await assert.rejects(P.seal(a, gk, pubs(...people.slice(1)), msg('x'.repeat(P.textRoom(9) + 1))), /trop long/);
});

test('morceaux trop vieux ou absurdes ignorés', async () => {
  const parts = P.split(gk.tag, await P.seal(a, gk, pubs(b), msg('x'.repeat(300))));
  const join = P.createJoiner({ keepMs: 1000 });
  assert.equal(join(1, parts[0], 0), null);
  assert.equal(join(1, parts[1], 5000), null);
  for (const junk of [[], [0xe1], [1, 2, 3, 4, 5, 6, 7, 8, 9], [0xe1, 0, 0, 0, 0, 0, 0, 0x5f, 9], [0xe1, 0, 0, 0, 0, 0, 0, 0, 9]]) assert.equal(join(1, Uint8Array.from(junk)), null);
});

test('trame Meshtastic : codage exact, relecture, bruit ignoré', () => {
  const sent = M.encodePacket(Uint8Array.of(1, 2, 3), 0x01020304);
  // ToRadio.packet { to=ffffffff, decoded { portnum=301, payload }, id, hop_limit=3 }
  assert.equal(Buffer.from(sent).toString('hex'), '0a16' + '15ffffffff' + '2208' + '08ad02' + '1203010203' + '3504030201' + '4803');
  const from = Uint8Array.from([0x12, sent[1], ...sent.slice(2)]); // même paquet, côté FromRadio (champ 2)
  assert.deepEqual(M.decodePacket(from), { from: 0, payload: Uint8Array.of(1, 2, 3) });
  for (const junk of [[], [255], [0x12, 50, 1], [0x0a, 0]]) assert.equal(M.decodePacket(Uint8Array.from(junk)), null);
});
