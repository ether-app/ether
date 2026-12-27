// ── Configuration ÉTHER ─────────────────────────────────────────────

const CONFIG = {
  // Toujours PeerJS cloud pour l'instant — Railway en backup quand stabilisé
  SIGNAL_HOST:   '0.peerjs.com',
  SIGNAL_PORT:   443,
  SIGNAL_PATH:   '/',
  SIGNAL_SECURE: true,

  TTL: {
    text:  24 * 60 * 60 * 1000,  // 24h
    image:      60 * 60 * 1000,  // 1h
  },

  MAX_MEMBERS: 10,

  PHOTO_MAX_PX:     1024,  // résolution max avant compression
  PHOTO_QUALITY:    0.72,  // qualité JPEG

  // Chemins de secours (boîtier LoRa, passerelle satellite) : prêts mais éteints
  // tant qu'ils n'ont pas été essayés avec de vrais boîtiers. Voir docs/CHEMINS.md
  RADIO: false,

  VERSION: '1.7.0',
};

export default CONFIG;
