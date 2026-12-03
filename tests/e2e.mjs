/* Parcours de bout en bout dans un navigateur, sur les émulateurs Firebase (auth + firestore).
   Lancement : npm run e2e (voir tests/README.md). Rien n'est écrit dans la base réelle. */
import http from "node:http";
import { readFileSync, existsSync } from "node:fs";
import { createRequire } from "node:module";
import { join, extname } from "node:path";
import { initializeTestEnvironment } from "@firebase/rules-unit-testing";
import { doc, setDoc, getDocs, collection, getDoc } from "firebase/firestore";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");
const ROOT = new URL("..", import.meta.url).pathname, PROJ = process.env.GCLOUD_PROJECT || "bt-e2e";
const FB = join(ROOT, "node_modules/firebase");
const ok = (c, m) => { if (!c) { console.error("ÉCHEC : " + m); process.exitCode = 1; } else console.log("ok  " + m); };

/* comptes de test */
async function signUp(email) {
  const r = await fetch("http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signUp?key=fake", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email, password: "motdepasse1", returnSecureToken: true }) });
  return (await r.json()).localId;
}
const U = { daf: await signUp("daf@bt.bj"), nelly: await signUp("nelly@bt.bj"), cresus: await signUp("cresus@bt.bj") };

const env = await initializeTestEnvironment({ projectId: PROJ, firestore: { host: "127.0.0.1", port: 8080, rules: readFileSync(join(ROOT, "firestore.rules"), "utf8") } });
await env.withSecurityRulesDisabled(async c => {
  const db = c.firestore();
  await setDoc(doc(db, "acces/config"), { proprietaire: U.daf, membres: { [U.nelly]: "admin", [U.cresus]: "admin" } });
  await setDoc(doc(db, "parametres/roles"), { membres: { [U.daf]: { roles: ["daf"] }, [U.nelly]: { roles: ["compta"] }, [U.cresus]: { roles: ["ac"] } } });
  for (const [k, n] of [["daf", "DAF"], ["nelly", "Nelly"], ["cresus", "Crésus"]]) await setDoc(doc(db, `profils/${U[k]}`), { nom: n, email: `${k}@bt.bj` });
});

/* serveur de l'outil : config.js pointé sur les émulateurs, SDK Firebase servi en local */
const MIME = { ".html": "text/html", ".js": "text/javascript", ".json": "application/json" };
const srv = http.createServer((q, r) => {
  let p = decodeURIComponent(q.url.split("?")[0]); if (p === "/") p = "/index.html";
  if (p === "/config.js") { r.setHeader("Content-Type", "text/javascript"); return r.end(`window.BT_FIREBASE_CONFIG={apiKey:"fake",authDomain:"x",projectId:"${PROJ}",appId:"x"};`); }
  let f = join(ROOT, p), body;
  if (p === "/acces.js") body = readFileSync(f, "utf8").replace('fs=firebase.firestore();', 'fs=firebase.firestore();auth.useEmulator("http://127.0.0.1:9099");fs.useEmulator("127.0.0.1",8080);');
  else if (existsSync(f)) body = readFileSync(f); else { r.statusCode = 404; return r.end(); }
  r.setHeader("Content-Type", MIME[extname(f)] || "application/octet-stream"); r.end(body);
}).listen(8765);

const br = await chromium.launch();
const MDP = {};
async function session(who) {
  const ctx = await br.newContext();
  await ctx.route(/gstatic\.com\/firebasejs\/.*\/(firebase-[a-z-]+\.js)/, (rt, rq) => rt.fulfill({ path: join(FB, rq.url().split("/").pop()), contentType: "text/javascript" }));
  await ctx.route(/fonts\.googleapis\.com/, rt => rt.fulfill({ body: "" }));
  const pg = await ctx.newPage();
  pg.on("pageerror", e => console.error(`[${who}] erreur JS : ${e.message}`));
  await pg.goto("http://127.0.0.1:8765/#saisie");
  await pg.fill("#bt-em", `${who}@bt.bj`); await pg.fill("#bt-pw", MDP[who] || "motdepasse1"); await pg.click("#bt-go");
  await pg.waitForSelector("#bt-side, #bt-n1", { timeout: 20000 });
  if (await pg.$("#bt-n1")) {
    /* première connexion : mot de passe personnel obligatoire */
    await pg.fill("#bt-n1", "court"); await pg.fill("#bt-n2", "court"); await pg.click("#bt-nok");
    ok(/au moins 10/.test(await pg.textContent("#bt-ne")), `${who} : mot de passe trop court refusé`);
    MDP[who] = "Perso2026" + who; await pg.fill("#bt-n1", MDP[who]); await pg.fill("#bt-n2", MDP[who]); await pg.click("#bt-nok");
    await pg.waitForSelector("#bt-side", { timeout: 20000 });
    ok(true, `${who} : mot de passe personnel choisi à la première connexion`);
  }
  return pg;
}
const toastTxt = pg => pg.waitForFunction(() => { const t = document.querySelector("#toast"); return t && !t.hidden && t.textContent; }, null, { timeout: 15000 }).then(h => h.jsonValue());
const admin = async f => { let v; await env.withSecurityRulesDisabled(async c => { v = await f(c.firestore()); }); return v; };

try {
  /* 1. Nelly saisit une pièce */
  let pg = await session("nelly");
  await pg.click('button[data-jr="OD"]');
  await pg.click("#newp");
  await pg.fill("#l0c", "5711"); await pg.fill("#l0l", "Approvisionnement caisse"); await pg.fill("#l0d", "1000");
  await pg.fill("#l1c", "5211"); await pg.fill("#l1k", "1000");
  await pg.click("#savep");
  const t1 = await toastTxt(pg).catch(async () => "pas de message : " + await pg.textContent("#perr"));
  ok(/enregistrée/.test(t1), `Nelly enregistre une pièce (${t1})`);
  const P = await admin(async db => (await getDocs(collection(db, "pieces"))).docs.map(d => ({ id: d.id, ...d.data() })));
  ok(P.length === 1 && P[0].creePar === U.nelly, "la pièce porte Nelly comme auteur");
  await pg.waitForTimeout(1500);
  const A = await admin(async db => (await getDocs(collection(db, "audit"))).docs.map(d => d.data()));
  ok(A.some(a => a.by === U.nelly && a.e && a.e.action === "Création" && a.ts), "entrée du journal des interventions, heure du serveur");
  /* Nelly ne peut pas valider sa propre pièce */
  ok(!(await pg.$("#jr_valall")), "Nelly n'a pas le bouton de validation");
  await pg.context().close();

  /* 2. Crésus (agent comptable) valide */
  pg = await session("cresus");
  await pg.click('button[data-jr="OD"]');
  await pg.click("#jr_valall"); await pg.click("#jr_valall");
  const t2 = await toastTxt(pg); ok(/1 pièce\(s\) validée/.test(t2), `Crésus valide (${t2})`);
  const v = await admin(async db => (await getDoc(doc(db, "pieces/" + P[0].id))).data());
  ok(v.statut === "Validée" && v.validePar === U.cresus, "pièce validée par Crésus");
  await pg.context().close();

  /* 3. Nelly tente de modifier la pièce validée hors des écrans */
  pg = await session("nelly");
  const r = await pg.evaluate(async id => { try { await firebase.firestore().collection("pieces").doc(id).update({ ref: "fraude", modifiePar: firebase.auth().currentUser.uid }); return "écrit"; } catch (e) { return e.code; } }, P[0].id);
  ok(r === "permission-denied", `modification directe d'une pièce validée refusée par le serveur (${r})`);
  const r2 = await pg.evaluate(async () => { try { const s = await firebase.firestore().collection("audit").limit(1).get(); await s.docs[0].ref.delete(); return "supprimé"; } catch (e) { return e.code; } });
  ok(r2 === "permission-denied", `effacement du journal des interventions refusé (${r2})`);
  await pg.context().close();

  /* 4. Le DAF voit le journal des interventions */
  pg = await session("daf");
  await pg.goto("http://127.0.0.1:8765/#journal");
  await pg.waitForTimeout(2500);
  const j = await pg.textContent("#main");
  ok(/Création/.test(j) && /OD-2026-0001|OD-\d{4}-0001/.test(j), "le DAF voit la création dans le journal des interventions");
  /* 5. cumul de droits incompatibles refusé */
  await pg.goto("http://127.0.0.1:8765/#roles");
  await pg.waitForSelector(`[data-rm="${U.nelly}|ac"]`);
  await pg.check(`[data-rm="${U.nelly}|ac"]`);
  await pg.waitForSelector(".msg.bad");
  ok(/saisir et valider/.test(await pg.textContent(".msg.bad")), "cumul Comptable + Agent comptable signalé");
  await pg.click("#rl_save");
  ok(/incompatibles/.test(await toastTxt(pg)), "enregistrement du cumul refusé");
  const R = await admin(async db => (await getDoc(doc(db, "parametres/roles"))).data());
  ok(!R.membres[U.nelly].roles.includes("ac"), "rôles inchangés en base");
  await pg.context().close();
} finally { await br.close(); srv.close(); await env.cleanup(); }
