# TutoMe

Extension Chrome / Edge / Opera **gratuite, locale et open source** qui enregistre vos actions dans le
navigateur et génère un guide pas à pas avec des captures d'écran annotées.

Aucun compte, aucun serveur : les guides restent dans votre navigateur (IndexedDB).

## Fonctionnalités (0.2)

- **Enregistrement** : clics, saisies, choix dans les listes, touche Entrée, changements de page, y compris dans les contenus intégrés (iframes).
- **Plusieurs onglets** (option à cocher avant de démarrer) : les actions dans les autres onglets et les changements d'onglet deviennent des étapes. Sans l'option, seul l'onglet de départ est suivi.
- **Captures annotées** : une capture par étape, avec un cercle sur le point cliqué et un cadre autour de l'élément.
- **Texte des étapes** généré par modèles de phrases en français : « Cliquez sur « Enregistrer » », « Saisissez « Marie » dans le champ « Nom » »…
- **Masquage** : les mots de passe, e-mails, téléphones et numéros de carte sont floutés dans la page pendant l'enregistrement et leurs valeurs ne sont jamais écrites dans le guide. Option pour masquer toutes les saisies. Ajoutez `data-private` ou `data-tutome-mask` à un élément de vos propres pages pour le flouter.
- **Éditeur** : modifier le titre, la description et le texte des étapes, modifier, raccourcir ou supprimer l'adresse des pages, réordonner (glisser-déposer ou flèches), dupliquer ou supprimer une étape, ajouter une étape à la main.
- **Éditeur de captures** : flèches, cadres, textes, floutage d'une zone, recadrage, couleurs, annulation (Ctrl+Z), cercle de clic activable. Ajouter une capture à une étape (fichier, glisser-déposer ou Ctrl+V) ou la retirer.
- **Export** : page HTML autonome (un seul fichier, images intégrées) et PDF via la fenêtre d'impression.
- Raccourci clavier : <kbd>Alt</kbd> + <kbd>Maj</kbd> + <kbd>S</kbd> pour démarrer ou arrêter.

## Installer l'extension (mode développeur)

### Chrome et Edge

1. Décompressez `tutome-chrome-edge.zip` dans un dossier que vous garderez (par exemple `Documents/tutome`).
2. Ouvrez `chrome://extensions` (ou `edge://extensions` dans Edge).
3. Activez **Mode développeur** (en haut à droite dans Chrome, à gauche dans Edge).
4. Cliquez sur **Charger l'extension non empaquetée** et choisissez le dossier décompressé (celui qui contient `manifest.json`).
5. Épinglez l'icône TutoMe dans la barre d'outils (icône puzzle, puis punaise).

### Opera

Opera repose sur Chromium et accepte les extensions Manifest V3 : c'est le même code.

1. Décompressez `tutome-opera.zip` dans un dossier que vous garderez.
2. Ouvrez `opera://extensions` (ou <kbd>Ctrl</kbd> + <kbd>Maj</kbd> + <kbd>E</kbd>).
3. Activez **Mode développeur** (en haut à droite).
4. Cliquez sur **Charger l'extension non empaquetée** et choisissez le dossier décompressé (celui qui contient `manifest.json`).
5. Épinglez TutoMe : icône cube à droite de la barre d'adresse, puis punaise à côté de TutoMe.
6. Si le raccourci <kbd>Alt</kbd> + <kbd>Maj</kbd> + <kbd>S</kbd> ne réagit pas, réglez-le dans `opera://extensions/shortcuts`.

Le même ZIP peut être envoyé sur la boutique Opera (addons.opera.com).

## Utiliser

1. Ouvrez le site sur lequel vous voulez faire le guide.
2. Cliquez sur l'icône TutoMe, puis sur **Démarrer l'enregistrement** (le badge `REC` s'affiche).
3. Faites votre tâche normalement.
4. Rouvrez la popup et cliquez sur **Arrêter et ouvrir le guide** : l'éditeur s'ouvre dans un nouvel onglet.
5. Retouchez les textes, réordonnez, puis **Exporter en HTML** ou **Exporter en PDF** (choisissez « Enregistrer au format PDF » dans la fenêtre d'impression).

Pour partager un lien gratuitement : publiez le fichier HTML exporté sur GitHub Pages, Netlify ou tout hébergement statique.

### Limites connues

- Chrome n'autorise que 2 captures d'écran par seconde : si vous enchaînez les clics très vite, certaines captures montrent l'état un peu après l'action.
- Les pages internes (`chrome://`, `edge://`, `opera://`, boutiques d'extensions) ne peuvent pas être enregistrées.
- Un lien qui ouvre un nouvel onglet peut s'ouvrir avant la capture : l'étape est gardée sans image, ajoutez-en une dans l'éditeur si besoin.

## Développer

Prérequis : Node.js 20 ou plus.

```bash
npm install
npm run build      # produit dist/, à charger comme extension non empaquetée
npm run typecheck  # vérification TypeScript
npm run zip        # build + tutome-chrome-edge.zip et tutome-opera.zip
```

Après chaque `npm run build`, cliquez sur l'icône « recharger » de l'extension dans `chrome://extensions` (ou `opera://extensions`).

### Architecture

| Fichier | Rôle |
|---|---|
| `public/manifest.json` | Manifest V3 : permissions `tabs`, `storage`, `unlimitedStorage`, accès à tous les sites pour les captures |
| `src/content.ts` | Content script : écoute clics, saisies, changements ; décrit l'élément (rôle, libellé accessible) ; floute les champs sensibles pendant l'enregistrement |
| `src/background.ts` | Service worker : état de l'enregistrement, file de captures (`captureVisibleTab`, 2 par seconde max), annotation, stockage |
| `src/lib/annotate.ts` | Dessin du cercle et du cadre, pixelisation des zones sensibles (OffscreenCanvas) |
| `src/lib/stepText.ts` | Modèles de phrases en français pour chaque type d'action |
| `src/lib/db.ts` | IndexedDB : magasins `guides` et `steps` (images en Blob WebP) |
| `src/lib/exportHtml.ts` | Génération de la page HTML autonome (réutilisée pour l'impression PDF) |
| `src/popup/` | Popup : démarrer / arrêter, guides récents, option de masquage |
| `src/editor/` | Bibliothèque des guides, éditeur d'étapes et éditeur de captures (`ImageEditor.tsx`) |
| `src/print/` | Page d'impression (PDF) |

## Feuille de route

1. ~~MVP : capture, captures annotées, liste d'étapes, export HTML/PDF~~
2. ~~Éditeur complet : floutage et recadrage à la main, flèches et textes sur les captures, ajout d'étapes manuelles~~ ; iframes et plusieurs onglets.
3. IA locale gratuite pour reformuler les étapes (Gemini Nano intégré à Chrome, Ollama), export Markdown et ZIP.
4. Application bureau (Tauri) pour enregistrer hors du navigateur.

## Licence

MIT.
