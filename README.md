# ÉTHER v1.7

> Messagerie P2P éphémère : pas de serveur qui garde les messages, pas de compte, pas de numéro de téléphone.

- **App** : https://ether-app.github.io/ether/app.html
- **Landing** : https://ether-app.github.io/ether/
- **Statut** : test réel à trois en préparation (2026-12-25), voir [État et reprise](#état-et-reprise)

## Fonctionnalités

| Fonction | Détail |
|---|---|
| Messages directs | WebRTC (PeerJS), chiffrés de bout en bout (ECDH P-256 + AES-GCM 256) |
| Identité | Paire de clés générée sur l'appareil ; l'ID (`e-` + 20 hex) est l'empreinte SHA-256 de la clé publique |
| Vérification | Clé reçue contrôlée contre l'ID appelé (coupure si différente) + code de sécurité à 25 chiffres à comparer de vive voix |
| Invitation | Lien `app.html#c=<id>` (partage natif iOS/Android) ; le QR code contient ce lien ; connexion automatique à l'ouverture |
| Photos | Compressées (1024 px, JPEG 0,72), chiffrées, envoyées en morceaux de 12 Ko ; seules les images `data:` sont affichées (pas d'URL externe) |
| Groupes | Jusqu'à 10 membres, invitation par lien `app.html#g=<groupe>.<administrateur>.<code>`, aucun membre central : le groupe survit au départ de son créateur |
| Distribution différée | Un message pour un absent attend chez l'expéditeur ; dans un groupe, un autre membre peut aussi le porter (enveloppe chiffrée pour le destinataire, infalsifiable) |
| Administrateur | Le créateur du groupe. Seul à inviter et à retirer quelqu'un ; sa liste de membres est chiffrée pour chacun et transmissible par tous. Retirer change le code d'invitation et efface la conversation chez la personne retirée (si elle utilise l'app officielle). Un groupe d'avant la v1.6 n'en a pas : quelqu'un doit prendre le rôle |
| Messages précédents | Un membre peut transmettre à un nouveau les messages d'avant son arrivée ; ils sont affichés « transmis par … », car l'auteur ne les a pas chiffrés pour lui |
| Messages rapides ⚡ | Groupes : « Bien arrivé », « En retard », « Besoin d'aide », position. Ouvrir la carte transmet la position à Apple Plans |
| Chemins de secours | LoRa et passerelle satellite : code prêt mais éteint, voir [docs/CHEMINS.md](docs/CHEMINS.md) |
| Accusés | « en attente », « ✓ reçu », « ✓ reçu 1/2 » dans un groupe |
| Voile | Le contenu est masqué quand l'app passe en arrière-plan |
| Éphémère | Texte 24 h, photo 1 h (y compris dans les groupes) |
| Lecture unique 🔥 | Messages directs : flouté jusqu'au toucher, lisible 10 s, jamais enregistré, détruit des deux côtés |
| Mode sans trace | Clé non exportable jamais écrite, messages en mémoire seulement, nouvelle identité à chaque ouverture |
| PWA | Installable, service worker (cache versionné dans `sw.js`) |

## Architecture

```
ether/
├── index.html          Landing page
├── app.html            Application
├── manifest.json       PWA
├── sw.js               Service worker — incrémenter VERSION à chaque livraison
├── src/
│   ├── config.js       Serveur de signalisation, TTL, version
│   ├── crypto.js       Identité, ECDH, AES-GCM, code de sécurité, base64 par blocs, filtre images
│   ├── chunks.js       Découpage / réassemblage des gros messages
│   ├── vault.js        Stockage chiffré par un code (facultatif)
│   ├── store.js        Contacts, groupes, messages par conversation (localStorage ou mémoire en mode sans trace)
│   ├── peer.js         Liaisons directes (une par personne) : clés, vérification, reconnexion
│   ├── sync.js         Messages directs et groupes, distribution différée, accusés
│   ├── radio/         Chemins de secours : colis compact, passerelle, boîtier Meshtastic
│   ├── vendor/        Bibliothèques embarquées (démarrage sans Internet)
│   ├── ui.js           Écrans, rendu, bandeau de sécurité, lecture unique
│   ├── app.js          Orchestrateur
│   └── style.css       UI sombre
└── server/             Mise en relation + relais, sans journaux (non déployé, cf. docs/SERVEUR.md)
```

## Démarrage local

```bash
python3 -m http.server 8080   # → http://localhost:8080/app.html
```

Tester à deux sur un seul Mac : ouvrir `localhost:8080` et `127.0.0.1:8080` (stockages séparés, donc deux identités).
Le service worker met les fichiers en cache : en cas de comportement étrange, le désinscrire (DevTools → Application) ou changer de port.

## Déploiement

GitHub Pages sur `main` (organisation `ether-app`). Un `git push` suffit ; la mise en ligne prend environ 1 minute.
Penser à incrémenter `VERSION` dans `sw.js` (et `config.js`) pour forcer la mise à jour chez les utilisateurs.

## Sécurité

| Couche | Mécanisme |
|---|---|
| Transport | WebRTC DTLS (natif) |
| Application | ECDH P-256 → AES-GCM 256, clé par paire d'appareils |
| Clés temporaires (v1.8) | Chaque liaison ajoute une clé jetable ; les enveloppes portées utilisent une clé renouvelée chaque jour, détruite après huit jours. Format maison, **à faire relire par un spécialiste**. Sans clé connue du destinataire (v1.7, ou jamais croisé), retour à la clé d'identité |
| Anti-interception | ID = empreinte de la clé (vérifié automatiquement) + code de sécurité comparé de vive voix |
| Stockage | Aucun serveur ; localStorage avec purge TTL, ou mémoire seule (sans trace). Code d'ouverture facultatif (v1.8) : tout est chiffré, PBKDF2 600 000 tours |
| Épingles (v1.9) | Un texte par membre en tête de groupe, sept jours. Chiffré pour chaque membre comme un message, porté aux absents, modifiable par son seul auteur |
| Réponses et réactions (v1.10) | Chiffrées pour chaque membre, portées aux absents. Une réponse ne contient que l'identifiant du message cité : la citation disparaît avec lui |
| Vocaux (v1.10) | 60 s au plus, effacés comme un texte, chiffrés comme un message. Jamais envoyés à une version qui ne sait pas les lire. Micro coupé dès que l'app passe en arrière-plan |
| Notifications | « Nouveau message », sans prénom ni contenu |
| Images | Seules les images incluses dans le message (`data:image/...`) sont affichées |

Audit initial et suivi des corrections : [SECURITY-AUDIT-2026-09-08.md](SECURITY-AUDIT-2026-09-08.md).

## État et reprise

### Testé et validé (2026-11-07 → 11)
- iPhone en 4G ↔ Mac : connexion, messages, photos, boutons, code de sécurité, lien d'invitation, lecture unique, mode sans trace.

### v1.5 (2026-12-25)
- Testé en simulation : trois navigateurs isolés (Chromium), serveur local et serveur public. **Pas encore testé sur de vrais téléphones.**
- Incompatible avec la v1.4 : tout le monde doit avoir la v1.5 (fermer et rouvrir l'app deux fois).

### Ce qu'il ne faut pas promettre
- **« Zéro serveur »** : GitHub (l'app), PeerJS (mise en relation) et un serveur STUN de Google voient des adresses IP.
- **« Anonyme »** : les contacts voient aussi l'adresse IP tant que `RELAY_ONLY` n'est pas en service, et l'identifiant est fixe.
- **« Aucune trace »** : captures d'écran, et stockage lisible sur l'appareil sans code d'ouverture.

### Limites connues
- **Deux personnes doivent se croiser en ligne** pour qu'un message passe : app fermée = rien n'arrive, et pas de notification push. Le différé fonctionne tant que l'expéditeur, ou un membre du groupe qui porte le message, croise le destinataire avant l'expiration.
- **Vocaux** : enregistrés en MP4 si possible, sinon WebM. Essayés dans Chromium seulement, **pas encore sur iPhone**. Comme pour les photos, leur copie pour les absents n'est pas enregistrée.
- **Photos de groupe** : leur copie pour les absents n'est pas enregistrée ; après un redémarrage, seul l'auteur peut les renvoyer.
- **Administrateur** : un seul par groupe, lié à un appareil, non transférable. Tant qu'un membre n'a pas reçu la nouvelle liste, il peut encore écrire à la personne retirée.
- **Signalisation** : serveur public `0.peerjs.com` (tiers). Il ne voit pas les messages, mais l'app en dépend.
- **Relais TURN** : ceux fournis par défaut par PeerJS ne répondaient pas le 2026-12-25. Entre deux réseaux très fermés (4G ↔ 4G, entreprise, hôtel), la liaison directe peut échouer.
- **Identité par navigateur** : sur iPhone, Safari et l'app installée sur l'écran d'accueil ont chacun la leur. Vider les données du site la supprime.
- **Captures d'écran** : impossibles à bloquer ou détecter depuis une page web.

### Prochaines étapes, par priorité
1. **Test réel à trois** sur téléphones, puis correction de ce qui gêne.
2. **Décision : appli native via Capacitor** (plan : `docs/NATIF.md`) pour avoir l'alerte de capture façon Snapchat (iOS) et le blocage des captures (Android `FLAG_SECURE`, astuce champ sécurisé sur iOS). Coût : Apple 99 €/an, Google 25 € une fois, Xcode, validation App Store.
3. **Décision : héberger notre signalisation** (Fly.io gratuit recommandé, ou Hostinger) + un relais TURN. Prêt dans `server/`, marche à suivre dans `docs/SERVEUR.md`.
4. Envoi de fichiers (PDF, documents), puis appels audio/vidéo.
5. Groupes : second administrateur ou transfert du rôle, code de sécurité entre membres.
6. Côté business : interroger 5 cibles (avocats, journalistes) avant d'investir davantage.
