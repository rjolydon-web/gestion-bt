# Tests

Les tests tournent sur les émulateurs Firebase : rien n'est lu ni écrit dans la base réelle.

Prérequis : Node 20 ou plus et Java 17 ou plus.

```
npm ci
npm test        # règles Firestore (tests/regles.test.mjs)
npm run e2e     # parcours dans un navigateur : saisie, validation, refus du serveur, journal (tests/e2e.mjs, Playwright requis)
```

Après toute modification de `firestore.rules` : lancer `npm test`, puis publier les règles dans la console Firebase (Firestore > Règles), en copiant le fichier en entier.
