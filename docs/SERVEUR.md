# Notre serveur : mise en relation et relais

**État : prêt, pas déployé.** Essayé en local avec un relais de test ; jamais avec coturn ni sur un vrai serveur.

| Service | Rôle | Ce qu'il voit |
|---|---|---|
| `signal` | Aide les appareils à se trouver, donne des accès temporaires au relais | Adresses IP et identifiants, en mémoire seulement |
| `relais` (coturn) | Fait passer les échanges quand la liaison directe échoue, ou toujours si `RELAY_ONLY` | Adresses IP et volume. Jamais le contenu, chiffré de bout en bout |
| `web` (Caddy) | HTTPS | Adresses IP |

Aucun journal n'est écrit par nos services. L'hébergeur, lui, peut garder ses propres traces réseau.

## Mise en service

1. Un petit serveur Linux avec Docker et une adresse IP publique, un nom de domaine qui pointe dessus.
2. Ouvrir les ports 80 et 443 (TCP), 3478 (TCP et UDP), 49152 à 49999 (UDP).
3. Dans `server/` : copier `.env.example` vers `.env`, le remplir, puis `docker compose up -d --build`.
4. Dans `src/config.js` : `SIGNAL_HOST` = le domaine, `SIGNAL_PATH` = `/signal`, `ICE_URL` = `https://<domaine>/ice`.
5. Publier, vérifier à deux téléphones en 4G, puis passer `RELAY_ONLY` à `true` et publier de nouveau.

Changer de serveur coupe les versions restées sur PeerJS : prévenir tout le monde avant l'étape 5.

## À savoir

- `RELAY_ONLY` cache l'adresse IP **aux contacts**, pas à notre serveur. Tout le trafic, photos comprises, passe alors chez nous.
- Relais en panne avec `RELAY_ONLY` : rien ne passe. C'est voulu, l'app ne se rabat pas sur une liaison directe.
- GitHub Pages continue d'héberger l'app elle-même.
- Un service de communication ouvert au public peut entraîner des obligations légales (conservation de données, statut d'opérateur) : à faire vérifier **avant** d'annoncer « aucun journal ».
