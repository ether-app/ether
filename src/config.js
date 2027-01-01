// ── Configuration ÉTHER ─────────────────────────────────────────────

const CONFIG = {
  // Toujours PeerJS cloud pour l'instant — Railway en backup quand stabilisé
  SIGNAL_HOST:   '0.peerjs.com',
  SIGNAL_PORT:   443,
  SIGNAL_PATH:   '/',
  SIGNAL_SECURE: true,

  // Notre serveur (dossier server/) : pas encore déployé. Une fois en service, renseigner
  // SIGNAL_* et ICE_URL ; RELAY_ONLY cache alors l'adresse IP aux contacts.
  ICE_URL:    '',
  RELAY_ONLY: false,

  TTL: {
    text:  24 * 60 * 60 * 1000,  // 24h
    image:      60 * 60 * 1000,  // 1h
  },

  PIN_TTL: 7 * 24 * 3600_000, // un texte épinglé en tête de groupe reste sept jours
  MAX_MEMBERS: 10,

  // Réglages de groupe choisis par l'administrateur (durée, taille, annonces).
  // OFFERS n'affiche que les réglages : toutes les versions savent les respecter.
  OFFERS: false,
  GROUP_TTL: [1, 24, 72, 168].map(h => h * 60 * 60 * 1000),  // 1 h, 24 h, 3 j, 7 j
  GROUP_MAX: [10, 25],

  VOICE_MAX_S:      60,    // durée max d'un message vocal
  VOICE_BITS:       24_000,
  PHOTO_MAX_PX:     1024,  // résolution max avant compression
  PHOTO_QUALITY:    0.72,  // qualité JPEG

  // Chemins de secours (boîtier LoRa, passerelle satellite) : prêts mais éteints
  // tant qu'ils n'ont pas été essayés avec de vrais boîtiers. Voir docs/CHEMINS.md
  RADIO: false,

  VERSION: '1.10.0',
};

export default CONFIG;
