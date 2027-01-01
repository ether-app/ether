// ═══════════════════════════════════════════════════════════════════
//  ÉTHER — Orchestrateur
// ═══════════════════════════════════════════════════════════════════

import CONFIG      from './config.js';
import * as Crypto from './crypto.js';
import * as Store  from './store.js';
import * as Vault  from './vault.js';
import * as Peer   from './peer.js';
import * as Sync   from './sync.js';
import * as UI     from './ui.js';
import * as Voice  from './voice.js';

const $ = id => document.getElementById(id);

let _identity = null;
let _open     = null;  // conversation affichée
let _burn     = false; // lecture unique pour les prochains envois
let _re       = null;  // message auquel on répond
let _code     = null;  // code de sécurité affiché

// ── Liens d'invitation ────────────────────────────────────────────────
// Le fragment (#) n'est jamais envoyé au serveur web.
//   #c=<contact>            → ajouter un contact
//   #g=<groupe>.<invitant>.<code> → rejoindre un groupe (code absent : groupe sans administrateur)

const _base       = () => location.origin + location.pathname;
const _inviteLink = () => _base() + '#c=' + _identity.id;
const _groupLink  = gid => _base() + '#g=' + [gid.slice(2), _identity.id, Store.group(gid).invite].filter(Boolean).join('.');

function _parseInvite(text) {
  const t = (text || '').trim();
  const g = t.match(/#g=([0-9a-f]{32})\.(e-[0-9a-f]{20})(?:\.([0-9a-f]{16}))?$/);
  if (g) return { gid: 'g-' + g[1], id: g[2], code: g[3] };
  const c = t.match(/(?:#c=|^)(e-[0-9a-f]{20})$/);
  return c ? { id: c[1] } : null;
}

let _pendingInvite = null;
function _readHash() {
  if (!location.hash) return;
  _pendingInvite = _parseInvite(location.hash);
  history.replaceState(null, '', location.pathname);
}

// ── Démarrage ─────────────────────────────────────────────────────────

const NOTRACE_KEY = 'ether_notrace';
function _noTrace() { try { return localStorage.getItem(NOTRACE_KEY) === '1'; } catch { return false; } }

async function main() {
  _readHash();
  const noTrace = _noTrace();
  const box = Vault.exists() ? await _unlock() : null;
  Store.init(noTrace, box && Vault.write, box?.state);
  _identity = await Crypto.loadOrGenerate({ ephemeral: noTrace, stored: box?.keys });
  await Sync.renewKeys();
  setInterval(() => Sync.renewKeys().catch(() => {}), 3600_000);
  $('btn-code').hidden = noTrace;
  $('chk-notrace').checked = noTrace;
  $('btn-go-group').hidden = noTrace;
  UI.initIdentity(_identity.id, _inviteLink());

  Sync.init(_identity, {
    onMessage:  _onMessage,
    onDelivery: m => UI.setDelivery(m.id, _delivery(m)),
    onPresence: _refresh,
    onMembers:  (g, text) => { _refresh(); if (text && _open === g.gid) UI.sysMsg(text); },
    onRemoved:  (g, text) => {
      if (_open === g.gid) _home(); else _refresh();
      UI.alertToast(text || `L'administrateur t'a retiré du groupe « ${g.name} ».`);
    },
    onBurned:   m => { if (_open === m.conv) UI.burnMessage(m.id); },
    onReact:    m => { if (_open === m.conv) UI.setReactions(m.id, _reactions(m)); },
    onRadio:    (id, f) => _radio?.onFrame(id, f),
    onSent:     (g, m) => _radio?.outgoing(g, m).catch(e => console.warn('[radio]', e?.message)),
  });

  UI.setBurnHandler(m => Sync.burned(m));
  _wireHome(); _wireProfile(); _wireCode(); _wireConnect(); _wireGroup(); _wireChat(); _wireQuick(); _wireVeil();

  Peer.init(_identity, {
    myName:   Store.name,
    onStatus: s => UI.setPeerStatus({
      online:    'En ligne',
      offline:   'Hors ligne · reconnexion...',
      duplicate: 'Identité déjà utilisée (autre onglet ?) · nouvel essai...',
    }[s], s === 'online'),
    onLink:   Sync.onLink,
    onLost:   _refresh,
    onFrame:  Sync.onFrame,
    onAlert:  text => { UI.alertToast(text); if (_open) UI.sysMsg('⚠ ' + text); },
  }, Sync.targets);

  setInterval(() => { Store.purge(); if (_open) _refreshPins(); else _refresh(); }, 30_000);
  window.addEventListener('hashchange', () => { _readHash(); _start(); });

  // Pas d'attente : tant que la demande reste sans réponse, rien ne serait affiché
  UI.requestNotifPermission();
  if (CONFIG.RADIO) _startRadio().catch(e => console.warn('[radio]', e?.message));
  _start();
}

// ── Code d'ouverture (facultatif) ─────────────────────────────────────

const LOCK_AFTER = 5 * 60_000;

/** Attend le bon code, puis rend le contenu du coffre. */
function _unlock() {
  UI.showScreen('screen-lock');
  $('lock-input').focus();
  $('btn-forgot').onclick = () => {
    if (!confirm('Effacer toutes tes conversations et ton identité sur cet appareil ? Il n\'y a aucun autre moyen d\'entrer sans le code.')) return;
    _eraseAll();
    location.reload();
  };
  return new Promise(done => {
    let busy = false;
    const go = async () => {
      if (busy || !$('lock-input').value) return;
      busy = true; $('lock-status').textContent = 'Ouverture…';
      try {
        const box = await Vault.open($('lock-input').value);
        $('lock-status').textContent = box ? '' : 'Code incorrect.';
        if (box) done(box);
      } catch { $('lock-status').textContent = 'Stockage illisible sur cet appareil.'; }
      $('lock-input').value = '';
      busy = false;
    };
    $('btn-unlock').onclick = go;
    $('lock-input').onkeydown = e => { if (e.key === 'Enter') go(); };
  });
}

// Uniquement les données d'ÉTHER : l'origine peut être partagée avec d'autres pages
const _eraseAll = () => Object.keys(localStorage).filter(k => k.startsWith('ether_')).forEach(k => localStorage.removeItem(k));

function _wireCode() {
  const label = () => { $('btn-code').textContent = Vault.isOpen() ? 'Retirer le code d\'ouverture' : 'Protéger par un code'; };
  label();
  $('btn-code').addEventListener('click', async () => {
    if (!Vault.isOpen()) { $('code-status').textContent = ''; UI.showScreen('screen-code'); $('code-a').focus(); return; }
    if (!confirm('Retirer le code ? Tes conversations ne seront plus chiffrées sur cet appareil.')) return;
    Crypto.setStoredKeys(await Vault.remove());
    Store.setVault(null);
    label();
  });
  let busy = false;
  $('btn-code-ok').addEventListener('click', async () => {
    const a = $('code-a').value, say = t => { $('code-status').textContent = t; };
    if (busy) return;
    if (a.length < Vault.MIN) return say(`Au moins ${Vault.MIN} caractères.`);
    if (a !== $('code-b').value) return say('Les deux codes sont différents.');
    busy = true; say('Chiffrement…');
    try {
      await Vault.create(a, Crypto.storedKeys(), Store.snapshot);
      Crypto.setStoredKeys(null);
      Store.setVault(Vault.write);
      Store.save(); // ce qui est arrivé pendant le chiffrement
      $('code-a').value = $('code-b').value = '';
      label(); UI.showScreen('screen-profile');
    } catch { say('Impossible d\'enregistrer sur cet appareil.'); }
    busy = false;
  });
  // Reverrouillage au retour après cinq minutes d'absence
  let since = 0;
  document.addEventListener('visibilitychange', async () => {
    if (document.hidden) { since = Date.now(); return; }
    if (since && Vault.isOpen() && Date.now() - since > LOCK_AFTER) { await Vault.write(Store.snapshot); location.reload(); }
  });
}

/** Prénom d'abord, puis invitation en attente, sinon accueil. */
function _start() {
  if (!Store.name() && !Store.isEphemeral()) { UI.showScreen('screen-name'); $('name-input').focus(); return; }
  const inv = _pendingInvite;
  _pendingInvite = null;
  if (inv) { const err = _accept(inv); if (!err) return; UI.alertToast(err); }
  _home();
}

/** Applique une invitation. Renvoie un message d'erreur, ou null. */
function _accept(inv) {
  if (!inv) return 'Lien ou identifiant non reconnu.';
  if (inv.id === _identity.id) return 'C\'est ton propre lien.';
  if (inv.gid) {
    if (Store.isEphemeral()) return 'Désactive le mode sans trace pour rejoindre un groupe.';
    Sync.joinGroup(inv.gid, inv.id, inv.code);
    _openConv(inv.gid);
  } else {
    Sync.addContact(inv.id);
    _openConv(inv.id);
  }
  Peer.connect(inv.id).catch(() => {}); // absent : la liaison est retentée automatiquement
  return null;
}

// ── Affichage ─────────────────────────────────────────────────────────

const _short = id => id.slice(0, 8);
const _nameOf = id => Store.contact(id)?.name
  || Store.groups().map(g => g.members[id]?.name).find(Boolean) || _short(id);
const _people = conv => (Store.group(conv) ? Object.keys(Store.group(conv).members) : [conv]);
const _title  = conv => Store.group(conv)?.name || _nameOf(conv);

function _delivery(m) {
  if (m.via) return ''; // message rendu : les accusés d'origine sont perdus
  if (m.from !== _identity.id || m.burn) return '';
  if (!m.to) return m.have.length ? '✓ reçu' : 'en attente';
  const n = m.to.filter(id => m.have.includes(id)).length;
  return n ? `✓ reçu ${n}/${m.to.length}` : 'en attente';
}

const _voiceS = m => Crypto.parseVoice(m.text)?.seconds;
const _who = id => (id === _identity.id ? 'Toi' : _nameOf(id));
const _reactions = m => Object.entries(m.rx || {}).filter(([, r]) => r.e).map(([id, r]) => ({ e: r.e, who: _who(id), mine: id === _identity.id }));
const _quote = m => (m && m.expires > Date.now() && !m.burn
  ? { id: m.id, who: _who(m.from), expires: m.expires, text: m.isImage ? '📷 Photo' : _voiceS(m) ? '🎤 Message vocal' : m.text.slice(0, 120) } : {});

function _view(m) {
  const mine = m.from === _identity.id, re = m.re && Store.message(m.re);
  return { ...m, mine, voice: _voiceS(m), rx: _reactions(m), quote: m.re ? _quote(re?.conv === m.conv ? re : null) : null, delivery: _delivery(m), who: (mine && !m.via) || !m.to ? '' : (mine ? 'Toi' : _nameOf(m.from)) + (m.via && m.via !== m.from ? ` · transmis par ${_nameOf(m.via)}` : '') + (m.radio ? ' · 📡 radio' : '') };
}

function _home() {
  _quiet();
  _open = null;
  UI.showScreen('screen-home');
  _refresh();
}

function _refresh() {
  if (_open) {
    UI.setChatName(_title(_open));
    UI.setPresence(_people(_open).map(id => ({ name: _nameOf(id), on: Peer.isLinked(id) })));
    const g = Store.group(_open), mute = !!g && !Sync.canWrite(g);
    $('msg-input').disabled = mute;
    $('msg-input').placeholder = mute ? `Seul ${_nameOf(g.admin)} peut écrire ici` : 'Message...';
    UI.fitInput();
    _refreshSafety();
    _refreshPins();
    _refreshPast();
    _refreshMembers();
    return;
  }
  const row = conv => {
    const people = _people(conv);
    const on = people.filter(Peer.isLinked).length;
    return { conv, name: _title(conv), unread: Store.unread(conv),
             sub: Store.group(conv) ? `Groupe de ${people.length + 1} · ${on} en ligne`
                : Store.contact(conv).gone ? 'A supprimé la conversation' : on ? 'En ligne' : 'Absent' };
  };
  UI.renderConversations([...Store.groups().map(g => row(g.gid)), ...Store.contacts().map(c => row(c.id))], _openConv);
}

// Changement d'écran : ni enregistrement ni lecture en cours
function _quiet() { Voice.cancel(); Voice.stop(); UI.setRecording(null); _reply(null); }

function _openConv(conv) {
  _quiet();
  _open = conv;
  _burn = false; UI.setBurnMode(false);
  Store.setUnread(conv, 0);
  UI.openChat({ name: _title(conv), isGroup: !!Store.group(conv) });
  UI.renderAll(Store.messages(conv).map(_view));
  _refresh();
}

function _onMessage(m) {
  if (_open === m.conv) UI.renderMessage(_view(m));
  if (_open !== m.conv || document.hidden) Store.setUnread(m.conv, Store.unread(m.conv) + 1);
  if (!_open) _refresh();
  UI.notifyMessage();
}

function _refreshMembers() {
  const g = Store.group(_open);
  if (!g) return;
  const me = Sync.isAdmin(g);
  $('group-settings').hidden = !(me && CONFIG.OFFERS);
  $('set-ttl').value     = g.ttl || CONFIG.TTL.text;
  $('set-max').value     = g.max || CONFIG.MAX_MEMBERS;
  $('set-quiet').checked = !!g.quiet;
  const role = id => (g.admin === id ? 'Administrateur · ' : '');
  UI.renderMembers({
    list: [
      { id: _identity.id, name: `${Store.name()} (toi)`, on: true, sub: role(_identity.id) + 'cet appareil' },
      ...Object.keys(g.members).map(id => ({ id, name: _nameOf(id), on: Peer.isLinked(id), removable: me,
        sub: role(id) + (Peer.isLinked(id) ? 'en ligne' : 'absent') })),
    ],
    note: me ? 'Retirer quelqu\'un annule aussi les anciens liens d\'invitation.'
      : g.admin ? `Seul ${_nameOf(g.admin)} peut inviter ou retirer quelqu'un.`
      : 'Ce groupe n\'a pas d\'administrateur : tout le monde peut inviter, personne ne peut retirer.',
    canInvite: Sync.canInvite(g),
    canClaim:  !g.admin && !g.pending,
  }, async m => {
    if (!confirm(`Retirer ${m.name} du groupe ? La conversation sera effacée de son appareil à sa prochaine connexion.`)) return;
    await Sync.removeMember(g.gid, m.id);
    _refresh();
  });
}

function _refreshPins() {
  const g = Store.group(_open), day = t => new Date(t).toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' });
  UI.setPins(g ? Sync.pins(g).map(p => ({ id: g.gid + p.from, text: p.text, mine: p.from === _identity.id,
    sub: `Épinglé par ${p.from === _identity.id ? 'toi' : _nameOf(p.from)} · jusqu'au ${day(p.exp)}` })) : [],
  () => _pin(''));
}
function _pin(text) {
  const mine = text && Sync.pins(Store.group(_open)).some(p => p.from === _identity.id);
  if (mine && !confirm('Remplacer ce que tu as déjà épinglé ?')) return;
  Sync.setPin(_open, text).catch(e => UI.sysMsg('⚠ ' + e.message));
}

// Membre en ligne à qui il manque les messages d'avant son arrivée
const _pastRefused = new Set(); // refus valable jusqu'à la fermeture de l'app
let _pastTarget = null, _pastBusy = false;
function _refreshPast() {
  const g = Store.group(_open);
  _pastTarget = g && Object.keys(g.members).find(id =>
    Peer.isLinked(id) && !_pastRefused.has(g.gid + id) && Sync.missingFor(g.gid, id).length) || null;
  UI.setPastBar(_pastTarget && { name: _nameOf(_pastTarget), n: Sync.missingFor(g.gid, _pastTarget).length, busy: _pastBusy });
}

async function _sharePast() {
  const gid = _open, id = _pastTarget;
  if (!id || _pastBusy) return;
  const total = Sync.missingFor(gid, id).length;
  _pastBusy = true; _refreshPast();
  let n = 0;
  try { n = await Sync.sharePast(gid, id); } catch { /* départ en cours d'envoi : le bandeau reviendra */ }
  _pastBusy = false;
  if (_open === gid) UI.sysMsg(n >= total ? `Messages précédents transmis à ${_nameOf(id)}.`
    : `${n} message(s) sur ${total} transmis à ${_nameOf(id)}. Demande-lui de fermer puis rouvrir ÉTHER, puis réessaie.`);
  _refresh();
}

async function _refreshSafety() {
  const id  = _open;
  const pub = !Store.group(id) && Peer.pubOf(id);
  if (!pub) { _code = null; UI.hideSafetyCode(); return; }
  const code = await Crypto.safetyCode(_identity.pubKeyB64, pub);
  if (_open !== id || _code === code) return;
  _code = code;
  UI.showSafetyCode(code, !!Store.contact(id)?.verified);
}

// ── Accueil et profil ─────────────────────────────────────────────────

async function _share(btn, text, url) {
  const label = btn.textContent;
  if (navigator.share) {
    try { await navigator.share({ title: 'ÉTHER', text, url }); return; }
    catch (e) { if (e?.name === 'AbortError') return; }
  }
  try { await navigator.clipboard.writeText(url); btn.textContent = 'Lien copié ✓'; }
  catch { btn.textContent = 'Copie impossible'; }
  setTimeout(() => { btn.textContent = label; }, 2000);
}

function _wireHome() {
  document.querySelectorAll('[data-home]').forEach(b => b.addEventListener('click', _home));
  $('btn-go-group').addEventListener('click',   () => { UI.showScreen('screen-group-new'); $('group-name-input').focus(); });
  $('btn-go-connect').addEventListener('click', () => { UI.setConnectStatus('', ''); UI.showScreen('screen-connect'); });
  $('btn-go-profile').addEventListener('click', () => UI.showScreen('screen-profile'));

  const saveName = () => {
    const n = $('name-input').value.replace(/\s+/g, ' ').trim();
    if (!n) return;
    Store.setName(n);
    Sync.announceName();
    _start();
  };
  $('btn-name-ok').addEventListener('click', saveName);
  $('name-input').addEventListener('keydown', e => { if (e.key === 'Enter') saveName(); });
}

function _wireProfile() {
  $('btn-copy').addEventListener('click', () => _share($('btn-copy'), 'Parlons sur ÉTHER (chiffré, éphémère) :', _inviteLink()));
  $('btn-rename').addEventListener('click', () => { $('name-input').value = Store.name(); UI.showScreen('screen-name'); });

  // Mode sans trace : effacement immédiat puis redémarrage avec une identité éphémère
  $('chk-notrace').addEventListener('change', e => {
    if (e.target.checked && (Store.groups().length || Store.contacts().length)
        && !confirm('Effacer toutes tes conversations et ton identité sur cet appareil ?')) { e.target.checked = false; return; }
    try {
      if (e.target.checked) {
        _eraseAll();
        localStorage.setItem(NOTRACE_KEY, '1');
      } else localStorage.removeItem(NOTRACE_KEY);
    } catch {}
    location.reload();
  });
}

// ── Ajouter, rejoindre, créer ─────────────────────────────────────────

function _wireConnect() {
  const go = () => {
    const err = _accept(_parseInvite($('peer-id-input').value));
    if (err) UI.setConnectStatus('err', err); else $('peer-id-input').value = '';
  };
  $('btn-do-connect').addEventListener('click', go);
  $('peer-id-input').addEventListener('keydown', e => { if (e.key === 'Enter') go(); });
  $('btn-scan-qr').addEventListener('click', () => UI.openQRScanner(r => { $('peer-id-input').value = r; go(); }));
  $('btn-close-scanner').addEventListener('click', UI.closeQRScanner);
}

function _wireGroup() {
  let inviting = null, busy = false;
  const invite = gid => { inviting = gid; UI.showGroupInvite(_title(gid), _groupLink(gid)); };
  const create = async () => {
    if (busy) return;
    busy = true;
    const g = await Sync.createGroup($('group-name-input').value).finally(() => { busy = false; });
    $('group-name-input').value = '';
    invite(g.gid);
  };
  $('btn-create-group').addEventListener('click', create);
  $('group-name-input').addEventListener('keydown', e => { if (e.key === 'Enter') create(); });
  $('btn-invite').addEventListener('click', () => invite(_open));
  $('btn-members').addEventListener('click', () => { UI.showScreen('screen-members'); _refreshMembers(); });
  $('btn-members-back').addEventListener('click', () => _openConv(_open));
  $('btn-claim').addEventListener('click', async () => {
    if (!confirm('Devenir administrateur sur CET appareil ? Toi seul pourras inviter et retirer quelqu\'un. Ce rôle ne se transfère pas.')) return;
    await Sync.claimAdmin(_open);
    _refresh();
  });
  const set = patch => Sync.setSettings(_open, patch).then(_refresh);
  $('set-ttl').addEventListener('change',   e => set({ ttl: Number(e.target.value) }));
  $('set-max').addEventListener('change',   e => set({ max: Number(e.target.value) }));
  $('set-quiet').addEventListener('change', e => set({ quiet: e.target.checked ? Date.now() : 0 }));
  $('btn-group-share').addEventListener('click', () => _share($('btn-group-share'), 'Rejoins notre groupe sur ÉTHER :', _groupLink(inviting)));
  $('btn-group-open-chat').addEventListener('click', () => _openConv(inviting));
}

// ── Conversation ──────────────────────────────────────────────────────

function _wireChat() {
  $('btn-chat-back').addEventListener('click', _home);
  $('btn-send').addEventListener('click', _sendMsg);
  // Clavier : Entrée envoie, Maj + Entrée va à la ligne. Écran tactile : Entrée va à la ligne.
  const touch = matchMedia('(pointer: coarse)').matches;
  $('msg-input').addEventListener('keydown', e => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && !touch) { e.preventDefault(); _sendMsg(); }
  });
  $('msg-input').addEventListener('input', UI.fitInput);
  $('btn-reply-cancel').addEventListener('click', () => _reply(null));
  _wireVoice();
  $('btn-photo').addEventListener('click', () => $('photo-input').click());
  $('photo-input').addEventListener('change', _sendPhoto);

  $('btn-leave').addEventListener('click', () => {
    const isGroup = !!Store.group(_open);
    const lead = isGroup && Sync.isAdmin(Store.group(_open)) ? 'Tu es l\'administrateur : après ton départ, plus personne ne pourra inviter ni retirer quelqu\'un. ' : '';
    if (!confirm(isGroup ? lead + 'Quitter ce groupe et effacer ses messages sur cet appareil ?' : 'Supprimer ce contact et ses messages sur cet appareil ?')) return;
    if (isGroup) Sync.leaveGroup(_open); else Sync.removeContact(_open);
    _home();
  });

  // Code de sécurité
  $('btn-safety-same').addEventListener('click', () => {
    Store.addContact(_open, { verified: true });
    UI.showSafetyCode(_code, true);
  });
  $('btn-safety-diff').addEventListener('click', () => {
    const id = _open;
    Sync.removeContact(id);
    Peer.drop(id);
    _home();
    UI.alertToast('Codes différents : contact supprimé. Recommencez en scannant le QR code en personne.');
  });
  $('btn-safety-toggle').addEventListener('click', UI.toggleSafetyDetail);

  UI.setMessageActions({ reactions: Sync.REACTIONS, onPin: _pin, onReply: _reply, onReact: (m, e) => Sync.react(m.id, e).catch(() => {}) });
  $('btn-past-yes').addEventListener('click', _sharePast);
  $('btn-past-no').addEventListener('click', () => { _pastRefused.add(_open + _pastTarget); _refreshPast(); });

  $('btn-burn').addEventListener('click', () => {
    _burn = !_burn;
    UI.setBurnMode(_burn);
    UI.sysMsg(_burn ? '🔥 Lecture unique activée : tes messages seront détruits après lecture.' : 'Lecture unique désactivée.');
  });
}

function _reply(m) {
  _re = m ? { id: m.id, conv: m.conv } : null;
  UI.setReply(m && _quote(Store.message(m.id)));
}

// ── Messages vocaux ───────────────────────────────────────────────────

function _wireVoice() {
  UI.allowVoice(Voice.isSupported());
  $('btn-mic').addEventListener('click', async () => {
    if (_burn) { UI.sysMsg('Pas de vocal en lecture unique : désactive 🔥 pour en envoyer un.'); return; }
    UI.setQuick(false);
    try { await Voice.start((s, done) => { UI.setRecording(s, done); if (s === null) UI.sysMsg('Cet appareil n\'arrive pas à enregistrer.'); }); }
    catch (e) {
      UI.setRecording(null);
      UI.sysMsg(e?.name === 'NotAllowedError' ? 'Micro refusé : autorise-le pour ÉTHER dans les réglages.' : 'Micro indisponible sur cet appareil.');
    }
  });
  $('btn-rec-cancel').addEventListener('click', () => { Voice.cancel(); UI.setRecording(null); });
  $('btn-rec-send').addEventListener('click', async () => {
    const conv = _open;
    try {
      const text = await Voice.finish();
      UI.setRecording(null);
      if (!text) { UI.sysMsg('Vocal trop court.'); return; }
      await _send(conv, text, false);
      const deaf = Sync.deafTo(conv).map(_nameOf);
      if (deaf.length && _open === conv) UI.sysMsg(`${deaf.join(', ')} : ÉTHER à mettre à jour pour recevoir les vocaux.`);
    } catch (err) { UI.setRecording(null); UI.sysMsg('Vocal non envoyé : ' + err.message + '.'); }
  });
  // App quittée : le micro se coupe, l'enregistrement reste prêt à envoyer
  document.addEventListener('visibilitychange', () => { if (document.hidden) Voice.halt(); });
}

async function _send(conv, text, isImage) {
  const re = _re?.conv === conv ? _re.id : undefined;
  if (re) _reply(null);
  const m = Store.group(conv) ? await Sync.sendGroup(conv, text, isImage, re) : await Sync.sendDirect(conv, text, isImage, _burn, re);
  if (_open === conv) UI.renderMessage(_view(m));
}

async function _sendMsg() {
  const input = $('msg-input');
  const text  = input.value.trim();
  if (!text) return;
  input.value = ''; UI.fitInput(); // tout de suite : un double appui n'envoie pas deux fois
  try { await _send(_open, text, false); }
  catch (err) { input.value = text; UI.fitInput(); UI.sysMsg('Non envoyé : ' + err.message + '.'); }
}

function _sendPosition() {
  const conv = _open;
  if (!navigator.geolocation) { UI.sysMsg('Position indisponible sur cet appareil.'); return; }
  UI.sysMsg('Recherche de ta position…');
  navigator.geolocation.getCurrentPosition(
    ({ coords: c }) => _send(conv, `📍 Ma position : ${c.latitude.toFixed(5)}, ${c.longitude.toFixed(5)} (à ${Math.round(c.accuracy)} m près)`, false)
      .catch(err => UI.sysMsg('Non envoyé : ' + err.message + '.')),
    err => UI.sysMsg(err.code === 1 ? 'Position refusée : autorise la localisation pour ÉTHER dans les réglages.' : 'Position introuvable. Réessaie à ciel ouvert.'),
    { enableHighAccuracy: true, timeout: 20_000, maximumAge: 15_000 });
}

function _wireQuick() {
  $('btn-quick').addEventListener('click', () => UI.setQuick($('quick-bar').hidden));
  document.querySelectorAll('[data-quick]').forEach(b => b.addEventListener('click', () => {
    UI.setQuick(false);
    _send(_open, b.dataset.quick, false).catch(err => UI.sysMsg('Non envoyé : ' + err.message + '.'));
  }));
  $('btn-position').addEventListener('click', () => { UI.setQuick(false); _sendPosition(); });
}

// ── Boîtier radio (éteint par défaut, voir config.js) ─────────────────

let _radio = null;
async function _startRadio() {
  const [Radio, Mesh] = await Promise.all([import('./radio/radio.js'), import('./radio/meshtastic.js')]);
  const btn = $('btn-radio');
  Radio.init(_identity, () => { btn.textContent = Radio.isOn() ? `📡 ${Radio.name()} relié · couper` : 'Relier un boîtier radio'; });
  _radio = Radio;
  await Sync.ensureRadioKeys();
  btn.hidden = false;
  btn.addEventListener('click', async () => {
    if (Radio.isOn()) { Radio.detach().close(); return; }
    if (!Mesh.isSupported()) { UI.alertToast('Bluetooth absent de ce navigateur : utilise Bluefy sur iPhone, Chrome ailleurs.'); return; }
    try {
      Radio.attach(await Mesh.connect({
        onPacket: (from, bytes) => Radio.receive(from, bytes).catch(e => console.warn('[radio]', e?.message)),
        onClose:  () => { if (Radio.isOn()) { Radio.detach(); UI.alertToast('Boîtier radio déconnecté.'); } },
      }));
    } catch (e) { if (e?.name !== 'NotFoundError') UI.alertToast('Boîtier non relié : ' + (e?.message || 'erreur Bluetooth')); }
  });
}

async function _sendPhoto() {
  const conv = _open;
  const file = $('photo-input').files[0];
  $('photo-input').value = '';
  if (!file) return;
  try { await _send(conv, await Crypto.compressImage(file, CONFIG.PHOTO_MAX_PX, CONFIG.PHOTO_QUALITY), true); }
  catch (err) { UI.sysMsg('Photo non envoyée : ' + (err?.message || 'image illisible') + '.'); }
}

// ── Voile en arrière-plan ─────────────────────────────────────────────
// Cache les messages dans l'aperçu du sélecteur d'applications

function _wireVeil() {
  const veil  = on => { $('veil').hidden = !on; };
  const touch = matchMedia('(pointer: coarse)').matches;
  document.addEventListener('visibilitychange', () => {
    veil(document.hidden);
    if (!document.hidden && _open) Store.setUnread(_open, 0);
  });
  $('veil').addEventListener('click', () => veil(false)); // iOS oublie parfois l'évènement « focus »
  if (touch) { window.addEventListener('blur', () => veil(true)); window.addEventListener('focus', () => veil(false)); }
}

main().catch(err => {
  console.error('[ÉTHER] init failed:', err);
  const box = document.createElement('div');
  box.style.cssText = 'color:#ef4444;padding:40px;font-family:monospace;font-size:14px';
  box.textContent = 'Erreur de démarrage. ' + err.message;
  const b = document.createElement('button');
  b.textContent = 'Recharger'; b.onclick = () => location.reload();
  box.append(document.createElement('br'), b);
  document.body.replaceChildren(box);
});
