/* Tests des règles Firestore (firestore.rules) sur l'émulateur.
   Lancement : npm test (voir tests/README.md). */
import { test, before, after, beforeEach } from "node:test";
import { readFileSync } from "node:fs";
import { initializeTestEnvironment, assertSucceeds, assertFails } from "@firebase/rules-unit-testing";
import { doc, setDoc, updateDoc, deleteDoc, addDoc, collection, serverTimestamp, writeBatch } from "firebase/firestore";

let env;
const L = [{ compte: "6011", debit: 1000, credit: 0 }, { compte: "4011", debit: 0, credit: 1000 }];

before(async () => {
  env = await initializeTestEnvironment({
    projectId: "bt-regles-test",
    firestore: { rules: readFileSync(new URL("../firestore.rules", import.meta.url), "utf8") }
  });
});
after(async () => { await env.cleanup(); });

beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async c => {
    const db = c.firestore();
    await setDoc(doc(db, "acces/config"), { proprietaire: "daf", membres: { nelly: "admin", cresus: "admin", lect: "view" } });
    await setDoc(doc(db, "parametres/roles"), { membres: { nelly: { roles: ["compta"] }, cresus: { roles: ["ac"] } } });
    await setDoc(doc(db, "clotures/2026-01"), { statut: "Clôturé" });
    await setDoc(doc(db, "clotures/2026-02"), { statut: "Rouvert" });
    await setDoc(doc(db, "pieces/p1"), { journal: "ACH", numero: "ACH-2026-0001", date: "2026-03-10", statut: "Brouillard", creePar: "nelly", lignes: L });
    await setDoc(doc(db, "pieces/p2"), { journal: "ACH", numero: "ACH-2026-0002", date: "2026-03-11", statut: "Validée", creePar: "nelly", validePar: "cresus", lignes: L });
    await setDoc(doc(db, "pieces/p3"), { journal: "ACH", numero: "ACH-2026-0003", date: "2026-01-15", statut: "Brouillard", creePar: "nelly", lignes: L });
    await setDoc(doc(db, "pieces/pc"), { journal: "ACH", numero: "ACH-2026-0004", date: "2026-03-12", statut: "Brouillard", creePar: "cresus", lignes: L });
    await setDoc(doc(db, "pieces/pd"), { journal: "ACH", numero: "ACH-2026-0005", date: "2026-03-12", statut: "Brouillard", creePar: "daf", lignes: L });
    await setDoc(doc(db, "pieces/pan"), { journal: "AN", numero: "AN-2027-001", date: "2027-01-01", statut: "Validée", origine: "cloture", creePar: "daf", lignes: L });
    await setDoc(doc(db, "pieces/vieille"), { journal: "BQ1", numero: "BQ1-2026-0001", date: "2026-03-01", statut: "Brouillard", lignes: L });
    await setDoc(doc(db, "ordonnances/o0"), { numero: "OP-1", statut: "Préparée", montant: 10, creePar: "nelly" });
    await setDoc(doc(db, "ordonnances/o1"), { numero: "OP-2", statut: "Signée", montant: 10, creePar: "nelly", visa: { par: "cresus" }, signePar: "daf" });
    await setDoc(doc(db, "ordonnances/o2"), { numero: "OP-3", statut: "À signer", montant: 10, creePar: "cresus" });
    await setDoc(doc(db, "ordonnances/o3"), { numero: "OP-4", statut: "À signer", montant: 10, creePar: "nelly", visa: { par: "cresus" } });
    await setDoc(doc(db, "ordonnances/o4"), { numero: "OP-5", statut: "À signer", montant: 10, creePar: "nelly" });
    await setDoc(doc(db, "ordonnances/or"), { numero: "OP-6", statut: "Émise", montant: 10, creePar: "daf", reprise: true });
    await setDoc(doc(db, "factures/f1"), { type: "facture", statut: "Émise", ttc: 100, creePar: "nelly" });
    await setDoc(doc(db, "factures/f2"), { type: "facture", statut: "Brouillon", ttc: 100, creePar: "nelly" });
    await setDoc(doc(db, "factures/f3"), { type: "facture", statut: "Annulée", ttc: 100, creePar: "nelly" });
    await setDoc(doc(db, "profils/nelly"), { nom: "Nelly", email: "nelly@bt.bj" });
  });
});

const as = (u, email) => env.authenticatedContext(u, { email: email || `${u}@bt.bj` }).firestore();
/* une pièce s'écrit avec son verrou de n° (numeros/{journal~n°}) */
const cle = p => `${p.journal}~${p.numero.replace(/\//g, "_")}`;
const creer = (db, id, p, by, lk) => { const b = writeBatch(db); b.set(doc(db, "pieces/" + id), p); b.set(doc(db, "numeros/" + (lk || cle(p))), { journal: p.journal, numero: p.numero, piece: id, by }); return b.commit(); };
const piece = (u, x) => ({ journal: "ACH", numero: "ACH-2026-0099", date: "2026-03-20", statut: "Brouillard", creePar: u, lignes: L, ...x });

/* écritures */
test("un Éditeur crée une pièce à son nom", () => assertSucceeds(creer(as("nelly"), "n1", piece("nelly"), "nelly")));
test("création au nom d'un autre refusée", () => assertFails(creer(as("nelly"), "n1", piece("daf"), "nelly")));
test("création directement validée refusée (hors DAF)", () => assertFails(creer(as("nelly"), "n1", piece("nelly", { statut: "Validée", validePar: "nelly" }), "nelly")));
test("création datée d'un mois clôturé refusée", () => assertFails(creer(as("nelly"), "n1", piece("nelly", { date: "2026-01-20" }), "nelly")));
test("création dans un mois rouvert acceptée", () => assertSucceeds(creer(as("nelly"), "n1", piece("nelly", { date: "2026-02-20" }), "nelly")));
test("le DAF peut créer les à-nouveaux validés", () => assertSucceeds(creer(as("daf"), "n1", piece("daf", { statut: "Validée", validePar: "daf" }), "daf")));
test("un Lecteur ne peut pas écrire", () => assertFails(creer(as("lect"), "n1", piece("lect"), "lect")));
test("création sans verrou de n° refusée", () => assertFails(setDoc(doc(as("nelly"), "pieces/n1"), piece("nelly"))));
test("n° déjà pris dans le journal refusé", async () => {
  await creer(as("nelly"), "n1", piece("nelly"), "nelly");
  await assertFails(creer(as("cresus"), "n2", piece("cresus"), "cresus"));
});
test("même n° dans un autre journal accepté", async () => {
  await creer(as("nelly"), "n1", piece("nelly"), "nelly");
  await assertSucceeds(creer(as("nelly"), "n2", piece("nelly", { journal: "VTE" }), "nelly"));
});
test("verrou sous une autre clé refusé", () => assertFails(creer(as("nelly"), "n1", piece("nelly"), "nelly", "ACH~autre")));
test("verrou au nom d'un autre refusé", () => assertFails(creer(as("nelly"), "n1", piece("nelly"), "cresus")));
test("un verrou ne se modifie pas", async () => {
  await creer(as("nelly"), "n1", piece("nelly"), "nelly");
  await assertFails(setDoc(doc(as("nelly"), "numeros/ACH~ACH-2026-0099"), { journal: "ACH", numero: "ACH-2026-0099", piece: "n1", by: "nelly" }));
});
test("un verrou ne se supprime pas tant que sa pièce existe", async () => {
  await creer(as("nelly"), "n1", piece("nelly"), "nelly");
  await assertFails(deleteDoc(doc(as("nelly"), "numeros/ACH~ACH-2026-0099")));
});
test("supprimer la pièce libère son n°", async () => {
  await creer(as("nelly"), "n1", piece("nelly"), "nelly");
  const db = as("nelly"), b = writeBatch(db); b.delete(doc(db, "pieces/n1")); b.delete(doc(db, "numeros/ACH~ACH-2026-0099"));
  await assertSucceeds(b.commit());
});
test("renuméroter sans verrou refusé", () => assertFails(updateDoc(doc(as("nelly"), "pieces/p1"), { numero: "ACH-2026-0077", modifiePar: "nelly" })));
test("renuméroter avec verrou accepté", () => {
  const db = as("nelly"), b = writeBatch(db);
  b.update(doc(db, "pieces/p1"), { numero: "ACH-2026-0077", modifiePar: "nelly" });
  b.set(doc(db, "numeros/ACH~ACH-2026-0077"), { journal: "ACH", numero: "ACH-2026-0077", piece: "p1", by: "nelly" });
  return assertSucceeds(b.commit());
});
test("n° avec une barre oblique", () => assertSucceeds(creer(as("nelly"), "n1", piece("nelly", { numero: "ACH/2026/7" }), "nelly")));
test("modification d'un brouillard, signée par son auteur", () => assertSucceeds(updateDoc(doc(as("nelly"), "pieces/p1"), { ref: "x", modifiePar: "nelly" })));
test("modification signée au nom d'un autre refusée", () => assertFails(updateDoc(doc(as("nelly"), "pieces/p1"), { ref: "x", modifiePar: "cresus" })));
test("changer l'auteur d'origine refusé", () => assertFails(updateDoc(doc(as("nelly"), "pieces/p1"), { creePar: "cresus", modifiePar: "nelly" })));
test("pièce ancienne sans auteur : modification possible", () => assertSucceeds(updateDoc(doc(as("nelly"), "pieces/vieille"), { ref: "x", creePar: "", modifiePar: "nelly" })));
test("pièce validée : modification refusée", () => assertFails(updateDoc(doc(as("nelly"), "pieces/p2"), { ref: "x", modifiePar: "nelly" })));
test("pièce validée : modification refusée même au DAF", () => assertFails(updateDoc(doc(as("daf"), "pieces/p2"), { ref: "x", modifiePar: "daf" })));
test("pièce validée : suppression refusée même au DAF", () => assertFails(deleteDoc(doc(as("daf"), "pieces/p2"))));
test("pièce d'un mois clôturé : modification refusée", () => assertFails(updateDoc(doc(as("nelly"), "pieces/p3"), { ref: "x", modifiePar: "nelly" })));
test("déplacer une pièce vers un mois clôturé refusé", () => assertFails(updateDoc(doc(as("nelly"), "pieces/p1"), { date: "2026-01-31", modifiePar: "nelly" })));
test("pièce d'un mois clôturé : suppression refusée", () => assertFails(deleteDoc(doc(as("nelly"), "pieces/p3"))));
test("suppression d'un brouillard", () => assertSucceeds(deleteDoc(doc(as("nelly"), "pieces/p1"))));
test("le DAF retire les à-nouveaux de clôture", () => assertSucceeds(deleteDoc(doc(as("daf"), "pieces/pan"))));
test("un comptable sans rôle de validation ne valide pas", () => assertFails(updateDoc(doc(as("nelly"), "pieces/pc"), { statut: "Validée", validePar: "nelly", modifiePar: "nelly" })));
test("l'agent comptable valide la saisie d'un autre", () => assertSucceeds(updateDoc(doc(as("cresus"), "pieces/p1"), { statut: "Validée", validePar: "cresus", modifiePar: "cresus" })));
test("validation au nom d'un autre refusée", () => assertFails(updateDoc(doc(as("cresus"), "pieces/p1"), { statut: "Validée", validePar: "daf", modifiePar: "cresus" })));
test("valider en changeant les lignes refusé", () => assertFails(updateDoc(doc(as("cresus"), "pieces/p1"), { statut: "Validée", validePar: "cresus", modifiePar: "cresus", lignes: [L[0], { ...L[1], credit: 999 }] })));
test("l'agent comptable ne valide pas sa propre saisie", () => assertFails(updateDoc(doc(as("cresus"), "pieces/pc"), { statut: "Validée", validePar: "cresus", modifiePar: "cresus" })));
test("le DAF peut valider sa propre saisie", () => assertSucceeds(updateDoc(doc(as("daf"), "pieces/pd"), { statut: "Validée", validePar: "daf", modifiePar: "daf" })));

/* journal des interventions */
test("journal : ajout d'une entrée", () => assertSucceeds(addDoc(collection(as("nelly"), "audit"), { jour: "2026-12-03", by: "nelly", e: { a: 1 }, ts: serverTimestamp() })));
test("journal : entrée au nom d'un autre refusée", () => assertFails(addDoc(collection(as("nelly"), "audit"), { jour: "2026-12-03", by: "daf", e: {}, ts: serverTimestamp() })));
test("journal : heure du poste refusée", () => assertFails(addDoc(collection(as("nelly"), "audit"), { jour: "2026-12-03", by: "nelly", e: {}, ts: new Date("2020-01-01") })));
test("journal : modification et suppression refusées, même au DAF", async () => {
  await env.withSecurityRulesDisabled(c => setDoc(doc(c.firestore(), "audit/a1"), { by: "nelly", e: {} }));
  await assertFails(updateDoc(doc(as("daf"), "audit/a1"), { e: { x: 1 } }));
  await assertFails(deleteDoc(doc(as("daf"), "audit/a1")));
});

/* profils */
test("profil : un utilisateur ne change pas son nom affiché", () => assertFails(updateDoc(doc(as("nelly", "nelly@bt.bj"), "profils/nelly"), { nom: "Le DAF" })));
test("profil : date de dernière connexion", () => assertSucceeds(setDoc(doc(as("nelly", "nelly@bt.bj"), "profils/nelly"), { nom: "Nelly", email: "nelly@bt.bj", vu: "x" }, { merge: true })));
test("profil : le DAF renomme", () => assertSucceeds(updateDoc(doc(as("daf"), "profils/nelly"), { nom: "Nelly GANDONOU" })));

/* ordonnances */
test("ordonnance signée : montant figé", () => assertFails(updateDoc(doc(as("nelly"), "ordonnances/o1"), { montant: 11, modifiePar: "nelly" })));
test("ordonnance signée : observations modifiables", () => assertSucceeds(updateDoc(doc(as("nelly"), "ordonnances/o1"), { observations: "ok", modifiePar: "nelly" })));
test("ordonnance signée : suppression refusée", () => assertFails(deleteDoc(doc(as("daf"), "ordonnances/o1"))));
test("ordonnance préparée : suppression", () => assertSucceeds(deleteDoc(doc(as("nelly"), "ordonnances/o0"))));
test("l'agent comptable émet le paiement préparé par un autre", () => assertSucceeds(updateDoc(doc(as("cresus"), "ordonnances/o1"), { statut: "Émise", emisPar: "cresus", modifiePar: "cresus" })));
test("le préparateur n'émet pas le paiement", () => assertFails(updateDoc(doc(as("nelly"), "ordonnances/o1"), { statut: "Émise", emisPar: "nelly", modifiePar: "nelly" })));
test("pas de visa de sa propre ordonnance", () => assertFails(updateDoc(doc(as("cresus"), "ordonnances/o2"), { visa: { par: "cresus" }, modifiePar: "cresus" })));
test("visa par l'agent comptable", () => assertSucceeds(updateDoc(doc(as("cresus"), "ordonnances/o4"), { visa: { par: "cresus" }, modifiePar: "cresus" })));
test("signature par le DAF après visa", () => assertSucceeds(updateDoc(doc(as("daf"), "ordonnances/o3"), { statut: "Signée", signePar: "daf", signeAtteste: true, modifiePar: "daf" })));
test("signature sans visa refusée", () => assertFails(updateDoc(doc(as("daf"), "ordonnances/o4"), { statut: "Signée", signePar: "daf", signeAtteste: true, modifiePar: "daf" })));
test("signature par un non-DAF refusée", () => assertFails(updateDoc(doc(as("cresus"), "ordonnances/o3"), { statut: "Signée", signePar: "cresus", signeAtteste: true, modifiePar: "cresus" })));
test("ordonnance de reprise : non verrouillée", () => assertSucceeds(updateDoc(doc(as("daf"), "ordonnances/or"), { montant: 12, modifiePar: "daf" })));

/* factures */
test("facture émise : montant figé", () => assertFails(updateDoc(doc(as("nelly"), "factures/f1"), { ttc: 90, modifiePar: "nelly" })));
test("facture émise : encaissement possible", () => assertSucceeds(updateDoc(doc(as("nelly"), "factures/f1"), { encaissements: [{ m: 50 }], modifiePar: "nelly" })));
test("facture émise : suppression refusée", () => assertFails(deleteDoc(doc(as("daf"), "factures/f1"))));
test("facture brouillon : suppression", () => assertSucceeds(deleteDoc(doc(as("nelly"), "factures/f2"))));
test("annulation réservée au DAF", () => assertFails(updateDoc(doc(as("nelly"), "factures/f1"), { statut: "Annulée", modifiePar: "nelly" })));
test("annulation par le DAF", () => assertSucceeds(updateDoc(doc(as("daf"), "factures/f1"), { statut: "Annulée", modifiePar: "daf" })));
test("facture annulée : pas de rétablissement", () => assertFails(updateDoc(doc(as("daf"), "factures/f3"), { statut: "Émise", modifiePar: "daf" })));

/* accès */
test("transfert de propriété vers un Éditeur", () => assertSucceeds(updateDoc(doc(as("daf"), "acces/config"), { proprietaire: "nelly", membres: { daf: "admin", cresus: "admin", lect: "view" } })));
test("transfert vers un Lecteur refusé", () => assertFails(updateDoc(doc(as("daf"), "acces/config"), { proprietaire: "lect", membres: { daf: "admin", nelly: "admin", cresus: "admin" } })));
test("transfert par un Éditeur refusé", () => assertFails(updateDoc(doc(as("nelly"), "acces/config"), { proprietaire: "nelly", membres: { daf: "admin", cresus: "admin" } })));
test("profil : l'utilisateur enregistre le choix de son mot de passe", () => assertSucceeds(setDoc(doc(as("nelly", "nelly@bt.bj"), "profils/nelly"), { mdpPerso: "2026-12-03" }, { merge: true })));

/* modèles d'écritures */
const modele = u => ({ nom: "Loyer", journal: "ACH", lignes: [], creePar: u });
test("un Éditeur enregistre un modèle à son nom", () => assertSucceeds(setDoc(doc(as("nelly"), "modeles/m1"), modele("nelly"))));
test("modèle au nom d'un autre refusé", () => assertFails(setDoc(doc(as("nelly"), "modeles/m1"), modele("cresus"))));
test("un Lecteur ne crée pas de modèle", () => assertFails(setDoc(doc(as("lect"), "modeles/m1"), modele("lect"))));
