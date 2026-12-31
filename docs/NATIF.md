# Application native : ce qu'elle apporterait

**État : plan, rien de codé.** Le code web actuel serait réutilisé tel quel avec Capacitor.

| Apport | Comment |
|---|---|
| Messages entre téléphones proches, sans Internet ni serveur | Module Bluetooth natif qui fournit `{ name, send, close }` à `attach` (`src/radio/radio.js`) |
| Notifications app fermée | Un signal « ouvre ÉTHER », sans contenu. Passe forcément par Apple ou Google |
| Capture d'écran | Bloquée sur Android ; sur iPhone, seulement détectée |
| Code d'ouverture | Face ID ou empreinte, avec la clé gardée par le téléphone |

## Ordre proposé

1. Emballer l'app et l'essayer sur un iPhone et un Android.
2. Bluetooth app ouverte, à deux téléphones, puis à trois avec un porteur.
3. Bluetooth en arrière-plan : iOS le limite beaucoup, à mesurer avant de le promettre.
4. Tor : à étudier à part, les liaisons directes actuelles ne passent pas par Tor.

Il faut un compte Apple Developer (payant, par an), un compte Google Play et des téléphones de test.
