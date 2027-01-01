// ═══════════════════════════════════════════════════════════════════
//  ÉTHER — Messages vocaux : enregistrement et lecture
//  Le son reste en mémoire : il n'est écrit nulle part avant l'envoi, et
//  le micro est coupé dès la fin de l'enregistrement.
// ═══════════════════════════════════════════════════════════════════

import CONFIG from './config.js';
import { parseVoice } from './crypto.js';

// MP4 d'abord : c'est le format lu par tous les téléphones
const TYPES = ['audio/mp4;codecs=mp4a.40.2', 'audio/mp4', 'audio/webm;codecs=opus', 'audio/ogg;codecs=opus'];
export const isSupported = () => typeof MediaRecorder !== 'undefined' && !!navigator.mediaDevices?.getUserMedia;

// ── Enregistrement ────────────────────────────────────────────────────

let _rec = null;

/** onTick(secondes, terminé) : à chaque seconde, et à l'arrêt automatique ; secondes null si l'appareil ne sait pas enregistrer. */
export async function start(onTick) {
  if (_rec) return;
  const r = _rec = { parts: [], cancelled: false };
  try {
    stop();
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } });
    const off = () => stream.getTracks().forEach(t => t.stop());
    if (r.cancelled) { off(); return; }
    // Un appareil peut annoncer un format puis échouer à l'encoder : essayer le suivant,
    // et en dernier le réglage par défaut du navigateur.
    const tries = [...TYPES.filter(t => MediaRecorder.isTypeSupported(t)).map(mimeType => ({ mimeType, audioBitsPerSecond: CONFIG.VOICE_BITS })), {}];
    let over;
    r.ended = new Promise(ok => { over = ok; }).then(() => { off(); clearInterval(r.timer); });
    const next = () => {
      const o = tries.shift();
      if (!o || r.cancelled) { r.failed = !r.cancelled; over(); if (r.failed) { if (_rec === r) _rec = null; onTick(null, true); } return; }
      try {
        const mr = r.mr = new MediaRecorder(stream, o);
        mr.ondataavailable = e => { if (e.data.size) r.parts.push(e.data); };
        mr.onstop  = () => {
          // Arrêt demandé, ou coupure en cours de route (appel reçu) : garder ce qui est enregistré
          if (r.parts.length || r.seconds !== undefined) {
            r.seconds ??= Math.min((Date.now() - r.at) / 1000, CONFIG.VOICE_MAX_S);
            over(); if (!r.cancelled) onTick(Math.round(r.seconds), true);
          } else { r.at = Date.now(); next(); }
        };
        mr.start();
      } catch { next(); }
    };
    r.at = Date.now();
    onTick(0, false);
    next();
    r.timer = setInterval(() => {
      const s = (Date.now() - r.at) / 1000;
      if (s >= CONFIG.VOICE_MAX_S) halt(); else onTick(Math.floor(s), false);
    }, 250);
  } catch (e) { if (_rec === r) _rec = null; throw e; }
}

/** Coupe le micro en gardant l'enregistrement, prêt à envoyer. */
export function halt() {
  const r = _rec;
  if (r?.mr?.state === 'recording') { r.seconds = Math.min((Date.now() - r.at) / 1000, CONFIG.VOICE_MAX_S); r.mr.stop(); }
}

export function cancel() {
  if (!_rec) return;
  _rec.cancelled = true; halt(); _rec = null;
}

/** Termine et renvoie le texte à envoyer, ou null si c'était trop court. */
export async function finish() {
  const r = _rec;
  if (!r?.mr) { cancel(); return null; }
  halt();
  await r.ended;
  if (_rec !== r) return null; // annulé entre-temps
  _rec = null;
  const type = /audio\/(mp4|webm|ogg)/.exec(r.mr.mimeType || r.parts[0]?.type || '');
  if (r.seconds < 0.7 || !r.parts.length) return null;
  if (!type) throw new Error('format audio non géré par cet appareil');
  const url = await new Promise((ok, ko) => {
    const f = new FileReader(); f.onload = () => ok(f.result); f.onerror = () => ko(new Error('enregistrement illisible'));
    f.readAsDataURL(new Blob(r.parts));
  });
  const text = `data:audio/${type[1]};d=${Math.max(1, Math.round(r.seconds))};base64,${url.slice(url.indexOf(',') + 1)}`;
  if (!parseVoice(text)) throw new Error('enregistrement trop lourd');
  return text;
}

// ── Lecture : un seul vocal à la fois ─────────────────────────────────

let _now = null;

export function stop() {
  const p = _now;
  if (!p) return;
  _now = null;
  p.audio.pause(); URL.revokeObjectURL(p.url); p.show(0, false);
}

/** Lance, met en pause ou reprend. show(fraction, enLecture) met l'affichage à jour. */
export async function toggle(text, show) {
  if (_now?.text === text && _now.show === show) {
    if (_now.audio.paused) await _now.audio.play(); else _now.audio.pause();
    return;
  }
  stop();
  const v = parseVoice(text);
  const url = URL.createObjectURL(new Blob([Uint8Array.from(atob(v.data), c => c.charCodeAt(0))], { type: v.mime }));
  const audio = new Audio(url), p = _now = { audio, url, text, show };
  const draw = () => { if (_now === p) show(Math.min(1, audio.currentTime / v.seconds), !audio.paused); };
  audio.ontimeupdate = audio.onplay = audio.onpause = draw;
  audio.onended = () => { if (_now === p) stop(); };
  try { await audio.play(); }
  catch (e) { if (_now !== p) return; stop(); throw e; } // remplacé entre-temps : pas une erreur
}
