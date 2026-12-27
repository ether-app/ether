# Chemins de secours : LoRa, Bluetooth, satellite

**État : code prêt, éteint (`RADIO: false` dans `src/config.js`).** Testé avec une radio simulée, jamais avec un vrai boîtier.

## Principe

Un message de groupe part d'abord par Internet. Si un membre n'est pas joignable, il part aussi en **colis compact** :
chiffré une fois pour le groupe, avec une signature courte par destinataire. Le même colis passe par tous les chemins.

| Chemin | Comment | État |
|---|---|---|
| Internet | Liaison directe entre appareils | En service |
| LoRa | Téléphone → Bluetooth → boîtier Meshtastic → relais | Code prêt, à essayer |
| Satellite | Un ÉTHER relié à la fois à un boîtier et à une antenne satellite sert de passerelle | Code prêt, à essayer. Vu d'ÉTHER, le satellite est un accès Internet comme un autre |
| Bluetooth entre téléphones | Impossible depuis une page web : demande l'application native | Point de branchement prêt (`attach`), rien de plus |

## Fichiers

- `src/radio/packet.js` : colis (chiffrement, signatures, morceaux de 200 octets).
- `src/radio/radio.js` : quand émettre, passerelle, accusés, nouveaux essais, doublons.
- `src/radio/meshtastic.js` : liaison Bluetooth avec le boîtier (port privé 301).
- `tests/radio.test.mjs` : `node --test tests/`.

## Essai avec de vrais boîtiers

1. Passer `RADIO` à `true`, incrémenter les versions, publier.
2. Ouvrir ÉTHER en ligne une fois sur chaque appareil : l'administrateur distribue la clé radio du groupe.
3. iPhone : **Bluefy** (Safari n'a pas le Bluetooth). Android et ordinateur : Chrome. Bluefy a sa propre identité : c'est un membre de plus, à inviter.
4. « Mon lien et réglages » → « Relier un boîtier radio ».
5. Couper Internet, écrire, attendre l'accusé.

## Limites

- Groupes seulement, avec un administrateur ; ni photos, ni messages directs. Environ 650 octets au maximum pour cinq membres.
- Tous les boîtiers doivent partager le canal principal de Meshtastic (même clé, mêmes réglages radio).
- Le téléphone doit garder ÉTHER à l'écran : une page web en arrière-plan ne reçoit rien.
- Une entrée ou un retrait décidé hors ligne n'est connu des autres qu'au retour d'Internet : jusque-là, un membre retiré peut encore lire la radio.
- Le message n'est rediffusé que trois fois (0 s, 45 s, 2 min) : au-delà, il attend Internet ou un membre qui le transmet.
- Le format de chiffrement est maison (AES-GCM + HMAC tronqué à 8 octets) : **à faire relire par un spécialiste avant toute vente**.
