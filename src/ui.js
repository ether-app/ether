// ═══════════════════════════════════════════════════════════════════
//  ÉTHER — UI
// ═══════════════════════════════════════════════════════════════════

import CONFIG from './config.js';
import * as Voice from './voice.js';

// ── Screens ───────────────────────────────────────────────────────────

export function showScreen(id) {
  document.querySelectorAll('.screen').forEach(s => s.classList.remove('active'));
  document.getElementById(id).classList.add('active');
  _fitPresence(); // non mesurable tant que l'écran était caché
}

// ── Accueil et profil ─────────────────────────────────────────────────

function _qr(container, text, size) {
  const el = document.getElementById(container);
  el.innerHTML = '';
  new QRCode(el, { text, width: size, height: size, colorDark: '#000', colorLight: '#fff',
                   correctLevel: QRCode.CorrectLevel.M });
}

export function initIdentity(id, link) {
  document.getElementById('my-id').textContent = id;
  document.getElementById('app-version').textContent = `ÉTHER version ${CONFIG.VERSION}`;
  // Le QR contient le lien d'invitation : l'appareil photo de l'iPhone l'ouvre directement
  _qr('qr-container', link, 160);
}

export function setPeerStatus(text, ready = false) {
  const el = document.getElementById('peer-status');
  el.textContent = text;
  el.className   = 'peer-status' + (ready ? ' ready' : '');
}

export function setConnectStatus(type, text) {
  const el = document.getElementById('connect-status');
  el.textContent = text;
  el.className   = 'status-msg' + (type ? ' ' + type : '');
}

function _el(tag, cls, text) {
  const e = document.createElement(tag);
  e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

/** list : [{ conv, name, sub, unread }] */
export function renderConversations(list, onOpen) {
  const box = document.getElementById('conv-list');
  box.innerHTML = '';
  if (!list.length) box.appendChild(_el('p', 'empty', 'Aucune conversation. Crée un groupe et partage son lien, ou colle celui qu\'on t\'a envoyé.'));
  for (const c of list) {
    const row  = _el('button', 'conv');
    const main = _el('div', 'conv-main');
    main.append(_el('div', 'conv-name', c.name), _el('div', 'conv-sub', c.sub));
    row.appendChild(main);
    if (c.unread) row.appendChild(_el('span', 'badge', String(c.unread)));
    row.addEventListener('click', () => onOpen(c.conv));
    box.appendChild(row);
  }
}

export function showGroupInvite(name, link) {
  document.getElementById('invite-name').textContent = name;
  _qr('group-qr', link, 200);
  showScreen('screen-group-invite');
}

// ── Conversation ──────────────────────────────────────────────────────

export function openChat({ name, isGroup }) {
  setChatName(name);
  document.getElementById('btn-burn').hidden   = isGroup; // lecture unique : messages directs uniquement
  document.getElementById('btn-members').hidden = !isGroup;
  document.getElementById('btn-quick').hidden   = !isGroup;
  setQuick(false);
  document.getElementById('btn-leave').textContent = isGroup ? 'Quitter' : 'Supprimer';
  document.getElementById('messages').innerHTML = '';
  showScreen('screen-chat');
  fitInput();
}
export function setQuick(on) {
  document.getElementById('quick-bar').hidden = !on;
  document.getElementById('btn-quick').setAttribute('aria-expanded', String(on));
}
export function setChatName(name) { document.getElementById('contact-label').textContent = name; }

/** list : [{ id, name, sub, on, removable }] */
export function renderMembers({ list, note, canInvite, canClaim }, onRemove) {
  const box = document.getElementById('member-list');
  box.innerHTML = '';
  for (const m of list) {
    const row  = _el('div', 'conv member');
    const main = _el('div', 'conv-main');
    main.append(_el('div', 'conv-name who' + (m.on ? ' on' : ''), m.name), _el('div', 'conv-sub', m.sub));
    row.appendChild(main);
    if (m.removable) {
      const b = _el('button', 'chat-btn danger', 'Retirer');
      b.addEventListener('click', () => onRemove(m));
      row.appendChild(b);
    }
    box.appendChild(row);
  }
  document.getElementById('member-note').textContent = note;
  document.getElementById('btn-invite').hidden = !canInvite;
  document.getElementById('btn-claim').hidden  = !canClaim;
}

/** people : [{ name, on }] */
export function setPresence(people) {
  const box = document.getElementById('presence');
  box.innerHTML = '';
  if (!people.length) box.textContent = 'En attente des invités';
  people.forEach(p => box.appendChild(_el('span', 'who' + (p.on ? ' on' : ''), p.name)));
  if (people.length) box.appendChild(_el('span', 'count', `${people.filter(p => p.on).length}/${people.length} en ligne`));
  _fitPresence();
}

// Les prénoms s'ils tiennent dans l'en-tête, sinon un simple compte
function _fitPresence() {
  const box = document.getElementById('presence');
  box.classList.remove('compact');
  box.classList.toggle('compact', box.scrollWidth > box.clientWidth + 1);
}
addEventListener('resize', _fitPresence); // téléphone plié, déplié ou tourné

// ── Messages ──────────────────────────────────────────────────────────

export function renderAll(msgs) {
  const box = document.getElementById('messages');
  box.innerHTML = '';
  const now = Date.now();
  msgs.filter(m => m.expires > now).forEach(m => _appendMsg(m, false));
  box.scrollTop = box.scrollHeight;
}

export function renderMessage(msg) { _appendMsg(msg, true); }

export function sysMsg(text) {
  const box = document.getElementById('messages');
  const el  = document.createElement('div');
  el.className = 'sys-msg'; el.textContent = text;
  box.appendChild(el);
  box.scrollTop = box.scrollHeight;
}

function _toast(text, cls, delay) {
  const t = document.createElement('div');
  t.className = cls; t.textContent = text;
  document.body.appendChild(t);
  setTimeout(() => t.remove(), delay);
}

// ── QR Scanner ────────────────────────────────────────────────────────

let _scanStream = null;

export function openQRScanner(onResult) {
  const overlay = document.getElementById('qr-scanner-overlay');
  const video   = document.getElementById('qr-video');
  const canvas  = document.createElement('canvas');
  const ctx     = canvas.getContext('2d', { willReadFrequently: true });

  overlay.classList.add('active');

  navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } })
    .then(stream => {
      _scanStream = stream;
      video.srcObject = stream;
      video.play();

      const scan = () => {
        if (!overlay.classList.contains('active')) return;
        if (video.readyState === video.HAVE_ENOUGH_DATA) {
          canvas.width  = video.videoWidth;
          canvas.height = video.videoHeight;
          ctx.drawImage(video, 0, 0);
          const img  = ctx.getImageData(0, 0, canvas.width, canvas.height);
          const code = jsQR(img.data, img.width, img.height, { inversionAttempts: 'dontInvert' });
          if (code?.data) {
            closeQRScanner();
            onResult(code.data);
            return;
          }
        }
        requestAnimationFrame(scan);
      };
      requestAnimationFrame(scan);
    })
    .catch(() => {
      closeQRScanner();
      alert('Caméra inaccessible — colle l\'ID manuellement.');
    });
}

export function closeQRScanner() {
  document.getElementById('qr-scanner-overlay').classList.remove('active');
  if (_scanStream) { _scanStream.getTracks().forEach(t => t.stop()); _scanStream = null; }
}

// ── Notifications ─────────────────────────────────────────────────────

export async function requestNotifPermission() {
  try {
    if (typeof Notification === 'undefined') return;
    if (Notification.permission === 'default') await Notification.requestPermission();
  } catch { /* Safari web ignore */ }
}

export function notifyMessage() {
  try {
    if (typeof Notification === 'undefined') return;
    if (document.hidden && Notification.permission === 'granted') {
      // Ni prénom ni contenu : le téléphone garde l'historique des notifications
      new Notification('ÉTHER', { body: 'Nouveau message', silent: false });
    }
  } catch { /* ignore */ }
}

// ── Code de sécurité ──────────────────────────────────────────────────

export function showSafetyCode(code, verified) {
  const bar = document.getElementById('safety-bar');
  document.getElementById('safety-code').textContent = code;
  bar.hidden = false;
  bar.classList.toggle('verified', verified);
  document.getElementById('safety-state').textContent = verified ? '✓ Contact vérifié' : '🔒 Vérifier le contact';
  bar.classList.toggle('open', !verified);
  _fitMessages();
}
export function hideSafetyCode() { document.getElementById('safety-bar').hidden = true; _fitMessages(); }
export function toggleSafetyDetail() { document.getElementById('safety-bar').classList.toggle('open'); _fitMessages(); }

/** Propose de transmettre `n` messages à `name` ; null pour masquer. */
export function setPastBar(offer) {
  const bar = document.getElementById('past-bar');
  bar.hidden = !offer;
  if (offer) {
    document.getElementById('past-text').textContent = `${offer.name} n'a pas ${offer.n > 1 ? `${offer.n} messages plus anciens` : 'un message plus ancien'}.`;
    document.getElementById('btn-past-yes').disabled = !!offer.busy;
  }
  _fitMessages();
}

// La liste des messages commence sous le bandeau affiché
function _fitMessages() {
  const past = document.getElementById('past-bar'), pin = document.getElementById('pin-bar');
  const h = pin.hidden ? 0 : pin.offsetHeight; // les épingles d'abord, l'autre bandeau dessous
  past.style.top = h ? (60 + h) + 'px' : '';
  const bar  = past.hidden ? document.getElementById('safety-bar') : past;
  const box = document.getElementById('messages');
  const top = h + (bar.hidden ? 0 : bar.offsetHeight), low = box.scrollHeight - box.scrollTop - box.clientHeight < 40;
  box.style.top = top ? (60 + top) + 'px' : '';
  if (low) box.scrollTop = box.scrollHeight;
}
addEventListener('resize', _fitMessages);

let _pinKey = '';
/** list : [{ id, text, sub, mine }] ; la première ligne sert de titre. */
export function setPins(list, onRemove) {
  const key = JSON.stringify(list), bar = document.getElementById('pin-bar');
  if (key === _pinKey) return; // rien de neuf : ne pas refermer ce qui est ouvert
  const open = new Set([...bar.querySelectorAll('.pin.open')].map(e => e.dataset.id));
  _pinKey = key; bar.innerHTML = ''; bar.hidden = !list.length;
  for (const p of list) {
    const [title, ...rest] = p.text.trim().split('\n');
    const el = _el('div', 'pin'), head = _el('button', 'pin-head'), body = _el('div', 'pin-body', rest.join('\n').trim() || title);
    el.dataset.id = p.id;
    head.appendChild(_el('span', 'pin-title', '📌 ' + title));
    const foot = _el('div', 'pin-foot'); foot.appendChild(_el('span', '', p.sub)); body.appendChild(foot);
    if (p.mine) { const b = _el('button', 'chat-btn', 'Retirer'); b.addEventListener('click', onRemove); foot.appendChild(b); }
    const show = on => { el.classList.toggle('open', on); body.hidden = !on; head.setAttribute('aria-expanded', String(on)); };
    head.addEventListener('click', () => { show(body.hidden); _fitMessages(); });
    show(open.has(p.id));
    el.append(head, body); bar.appendChild(el);
  }
  _fitMessages();
}

let _act = {};
/** { onPin(texte), onReply(msg), onReact(msg, emoji), reactions } */
export function setMessageActions(a) { _act = a; }
// Toucher un message propose de réagir, de répondre ou de l'épingler
function _offerActions(el, msg) {
  el.addEventListener('click', e => {
    if (e.target.closest('a, button') || String(getSelection())) return;
    const had = el.querySelector('.msg-menu');
    _closeMenus();
    if (had) return;
    const menu = _el('div', 'msg-menu');
    for (const r of _act.reactions) {
      const on = !!el._rx?.some(x => x.mine && x.e === r), b = _el('button', 'rx-btn' + (on ? ' on' : ''), r);
      b.setAttribute('aria-label', `Réagir ${r}`); b.setAttribute('aria-pressed', String(on));
      b.addEventListener('click', () => { menu.remove(); _act.onReact(msg, r); });
      menu.appendChild(b);
    }
    const add = (label, fn) => { const b = _el('button', 'pin-btn', label); b.addEventListener('click', () => { menu.remove(); fn(); }); menu.appendChild(b); return b; };
    add('↩ Répondre', () => _act.onReply(msg)).classList.replace('pin-btn', 'reply-btn');
    if (msg.to && !msg.isImage && !msg.voice) add('📌 Épingler en haut', () => _act.onPin(msg.text));
    if (el._rx?.length) menu.appendChild(_el('div', 'rx-who', el._rx.map(x => `${x.e} ${x.who}`).join(' · ')));
    el.appendChild(menu);
    menu.scrollIntoView({ block: 'nearest' });
  });
}
const _closeMenus = () => document.querySelectorAll('.msg-menu').forEach(b => b.remove());

/** list : [{ e, who, mine }] */
export function setReactions(id, list) {
  const el = document.querySelector(`#messages [data-id="${CSS.escape(id)}"]`);
  if (el) _drawReactions(el, list);
}
function _drawReactions(el, list) {
  el._rx = list;
  el.querySelector('.rx')?.remove();
  if (!list.length) return;
  const box = document.getElementById('messages'), low = _isLow(box), row = _el('div', 'rx');
  for (const e of new Set(list.map(x => x.e))) {
    const same = list.filter(x => x.e === e), s = _el('span', same.some(x => x.mine) ? 'on' : '', e + (same.length > 1 ? ' ' + same.length : ''));
    s.title = same.map(x => x.who).join(', ');
    row.appendChild(s);
  }
  el.insertBefore(row, el.querySelector('.msg-ttl'));
  if (low) box.scrollTop = box.scrollHeight;
}

/** quote : { who, text } ou null */
export function setReply(quote) {
  document.getElementById('reply-bar').hidden = !quote;
  document.getElementById('reply-text').textContent = quote ? `${quote.who} : ${quote.text}` : '';
  fitInput();
  if (quote) document.getElementById('msg-input').focus();
}

function _quoteEl(q) {
  const b = _el('button', 'quote');
  if (!q.id) { b.appendChild(_el('span', '', 'Message effacé')); return b; }
  b.append(_el('span', 'quote-who', q.who), _el('span', '', q.text));
  b.addEventListener('click', () => {
    const o = document.querySelector(`#messages [data-id="${CSS.escape(q.id)}"]`);
    if (!o) return;
    o.scrollIntoView({ block: 'center', behavior: 'smooth' });
    o.classList.add('flash'); setTimeout(() => o.classList.remove('flash'), 1200);
  });
  return b;
}

// ── Saisie ────────────────────────────────────────────────────────────

const _isLow = box => box.scrollHeight - box.scrollTop - box.clientHeight < 40;
let _canRecord = false;
export function allowVoice(on) { _canRecord = on; fitInput(); }

/** Hauteur de la case selon le texte ; micro si elle est vide, envoi sinon. */
export function fitInput() {
  const input = document.getElementById('msg-input'), box = document.getElementById('messages');
  const mic = _canRecord && !input.value.trim();
  document.getElementById('btn-mic').hidden  = !mic;
  document.getElementById('btn-send').hidden = mic;
  document.getElementById('btn-mic').disabled = input.disabled;
  if (!input.offsetHeight) return; // écran caché : rien à mesurer
  const low = _isLow(box);
  input.style.height = '0';
  input.style.height = Math.min(Math.max(input.scrollHeight + 2, 44), 124) + 'px';
  document.getElementById('screen-chat').style.setProperty('--low', document.querySelector('.chat-bottom').offsetHeight + 'px');
  if (low) box.scrollTop = box.scrollHeight;
}
addEventListener('resize', fitInput);

/** seconds null : ferme la barre d'enregistrement. */
export function setRecording(seconds, done) {
  document.getElementById('rec-bar').hidden = seconds === null;
  if (seconds !== null) document.getElementById('rec-time').textContent = `${done ? 'Prêt à envoyer' : '🔴 J\'écoute'} · ${_clock(seconds)}`;
}
const _clock = s => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;

function _voiceEl(msg) {
  const row = _el('div', 'voice'), b = _el('button', 'voice-btn', '▶'), line = _el('div', 'voice-line'), bar = document.createElement('i');
  const label = on => { b.textContent = on ? '❚❚' : '▶'; b.setAttribute('aria-label', on ? 'Pause' : 'Écouter le message vocal'); };
  const show = (part, on) => { bar.style.width = part * 100 + '%'; label(on); };
  label(false); line.appendChild(bar);
  b.addEventListener('click', () => Voice.toggle(msg.text, show).catch(() => sysMsg('Ce vocal ne peut pas être lu sur cet appareil.')));
  row.append(b, line, _el('span', 'voice-time', _clock(msg.voice)));
  return row;
}

export function alertToast(text) { _toast(text, 'toast', 6000); }

// ── Lecture unique ────────────────────────────────────────────────────

const BURN_READ_MS = 10_000; // durée d'affichage après ouverture
let _onBurn = () => {};
export function setBurnHandler(fn) { _onBurn = fn; }

export function setBurnMode(on) {
  const b = document.getElementById('btn-burn');
  b.classList.toggle('active', on);
  b.setAttribute('aria-pressed', String(on));
  document.getElementById('msg-input').placeholder = on ? 'Message à lecture unique...' : 'Message...';
}

/** Détruit un message affiché (accusé reçu côté expéditeur). */
export function burnMessage(id) {
  const el = document.querySelector(`#messages [data-id="${CSS.escape(id)}"]`);
  if (!el) return;
  el.classList.add('gone');
  setTimeout(() => el.remove(), 900);
  sysMsg('🔥 Message lu et détruit.');
}

/** Met à jour l'état de remise d'un message envoyé. */
export function setDelivery(id, text) {
  const el = document.querySelector(`#messages [data-id="${CSS.escape(id)}"]`);
  if (el) el._delivery = text;
}

function _setupBurn(el, msg) {
  el.classList.add('burn');
  const ttlEl = el.querySelector('.msg-ttl');
  if (msg.mine) { el._label = '🔥 non lu'; ttlEl.textContent = el._label; return; }

  el.classList.add('sealed');
  el._label = '🔥 Toucher pour lire';
  ttlEl.textContent = el._label;
  el.addEventListener('click', () => {
    if (!el.classList.contains('sealed')) return;
    el.classList.remove('sealed');
    const end = Date.now() + BURN_READ_MS;
    const tick = () => {
      const left = end - Date.now();
      if (left <= 0) {
        el.classList.add('gone');
        setTimeout(() => el.remove(), 900);
        _onBurn(msg);
        return;
      }
      el._label = '🔥 ' + Math.ceil(left / 1000) + 's';
      ttlEl.textContent = el._label;
      setTimeout(tick, 250);
    };
    tick();
  }, { once: false });
}

// ── Interne ───────────────────────────────────────────────────────────

const _SAFE_IMG = /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/]+=*$/;

function _appendMsg(msg, scroll) {
  const box  = document.getElementById('messages');
  const el   = document.createElement('div');
  el.className    = 'msg ' + (msg.mine ? 'mine' : 'theirs');
  el.dataset.id   = msg.id;
  el.dataset.ts   = msg.ts;
  el._delivery    = msg.delivery || '';
  if (msg.who) el.appendChild(_el('div', 'msg-from', msg.who));
  if (msg.quote) { el.appendChild(_quoteEl(msg.quote)); el._quoteEnd = msg.quote.expires; }

  if (msg.isImage && !_SAFE_IMG.test(msg.text || '')) {
    const txt = document.createElement('div');
    txt.className = 'msg-text'; txt.textContent = '[image refusée]';
    el.appendChild(txt);
  } else if (msg.isImage) {
    const img     = document.createElement('img');
    img.src       = msg.text;
    img.className = 'msg-img';
    img.loading   = 'lazy';
    el.appendChild(img);
  } else if (msg.voice) {
    el.appendChild(_voiceEl(msg));
  } else {
    const txt     = document.createElement('div');
    txt.className = 'msg-text';
    txt.textContent = msg.text;
    el.appendChild(txt);
    const at = /^📍 Ma position : (-?\d{1,2}\.\d{1,6}), (-?\d{1,3}\.\d{1,6})/.exec(msg.text);
    if (at) {
      const a = _el('a', 'msg-link', 'Voir sur la carte');
      a.href = `https://maps.apple.com/?q=${at[1]},${at[2]}`; a.target = '_blank'; a.rel = 'noopener noreferrer';
      el.appendChild(a);
    }
  }

  const ttlEl     = document.createElement('div');
  ttlEl.className = 'msg-ttl';
  el.appendChild(ttlEl);
  // Un message porté par un autre membre peut arriver en retard : le ranger à sa date
  const later = [...box.querySelectorAll('.msg')].find(o => Number(o.dataset.ts) > msg.ts);
  box.insertBefore(el, later || null);

  if (scroll && !later) box.scrollTop = box.scrollHeight;
  if (msg.burn) _setupBurn(el, msg);
  if (!msg.burn) _offerActions(el, msg);
  if (msg.rx?.length) _drawReactions(el, msg.rx);
  _tickTTL(el, msg);
}

function _tickTTL(el, msg) {
  const ttlEl = el.querySelector('.msg-ttl');
  const tick  = () => {
    if (!el.isConnected) return; // conversation fermée
    if (el._quoteEnd < Date.now()) { el._quoteEnd = undefined; el.querySelector('.quote')?.replaceWith(_quoteEl({})); } // une citation disparaît avec son message
    const left = msg.expires - Date.now();
    if (left <= 0)         { el.classList.add('gone'); setTimeout(() => el.remove(), 900); return; }
    if (left < msg.ttl * 0.1 && !el._label) el.classList.add('soon');
    ttlEl.textContent = el._label || (el._delivery ? el._delivery + ' · ' : '') + _fmt(left);
    setTimeout(tick, 1000);
  };
  tick();
}

function _fmt(ms) {
  if (ms < 60_000)    return Math.floor(ms / 1000)   + 's';
  if (ms < 3_600_000) return Math.floor(ms / 60_000) + 'min';
  return Math.floor(ms / 3_600_000) + 'h';
}
