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
  pg.on("pageerror", e => console.error(`[${who}] erreur JS : ${e.message} ${process.env.STACK ? e.stack : ""}`));
  if (process.env.CONSOLE) pg.on("console", m => console.log(`[${who}] ${m.type()} ${m.text()}`));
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
  await pg.waitForFunction(() => /OD-2026-0001/.test(document.querySelector("#main").textContent), null, { timeout: 15000 });
  /* le bouton demande une confirmation ; un rafraîchissement de l'écran entre les deux clics la remet à zéro */
  for (let k = 0; k < 6 && await pg.$("#jr_valall"); k++) { await pg.click("#jr_valall").catch(() => {}); await pg.waitForTimeout(700); }
  const t2 = await toastTxt(pg).catch(async () => { await pg.screenshot({ path: "/tmp/claude-0/val.png" }); return "pas de message"; }); ok(/1 pièce\(s\) validée/.test(t2), `Crésus valide (${t2})`);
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

  /* 6. n° de pièce pris au même instant par un autre poste : la pièce passe au n° suivant */
  await admin(db => setDoc(doc(db, "numeros/OD~OD-2026-0002"), { journal: "OD", numero: "OD-2026-0002", piece: "autre-poste", by: U.nelly }));
  await pg.goto("http://127.0.0.1:8765/#saisie");
  await pg.click('button[data-jr="OD"]');
  await pg.click("#newp");
  ok(await pg.inputValue("#pnum") === "OD-2026-0002", "n° proposé : OD-2026-0002");
  await pg.fill("#l0c", "5711"); await pg.fill("#l0l", "Approvisionnement caisse"); await pg.fill("#l0d", "200");
  await pg.fill("#l1c", "5211"); await pg.fill("#l1k", "200");
  await pg.click("#savep");
  const t6 = await pg.waitForFunction(() => { const t = document.querySelector("#toast"); return t && !t.hidden && /enregistrée/.test(t.textContent) && t.textContent; }, null, { timeout: 15000 }).then(h => h.jsonValue()).catch(async () => "pas de message : " + await pg.textContent("#perr"));
  const P6 = await admin(async db => (await getDocs(collection(db, "pieces"))).docs.map(d => d.data()).filter(p => p.journal === "OD").map(p => p.numero).sort());
  const N6 = await admin(async db => (await getDoc(doc(db, "numeros/OD~OD-2026-0003"))).data());
  ok(/OD-2026-0003 enregistrée/.test(t6) && P6.join() === "OD-2026-0001,OD-2026-0003" && N6 && N6.by === U.daf, `n° déjà pris : la pièce est enregistrée sous OD-2026-0003 (${t6})`);

  ok(await pg.evaluate(async () => { const X = await loadXLSX(); return !!(X && X.utils && X.version === "0.18.5"); }), "bibliothèque Excel servie par l'outil, empreinte vérifiée");

  /* 7. balance hiérarchique à six colonnes */
  await admin(async db => {
    for (const [c, l] of [["4111ARTS", "ARTS ET VIE"], ["4111SIMA", "FONDATION SIMA"], ["4114ABDT", "ABDT"], ["70611000", "Circuits"]]) await setDoc(doc(db, "comptes/" + c), { c, l, t: "" });
    const P = (n, d, L) => setDoc(doc(db, "pieces/v" + n), { journal: "VTE", numero: `VTE-2026-000${n}`, date: d, exercice: 2026, statut: "Validée", creePar: U.nelly, lignes: L });
    await P(1, "2026-03-05", [{ compte: "4111ARTS", debit: 1000, credit: 0 }, { compte: "70611000", debit: 0, credit: 1000 }]);
    await P(2, "2026-03-06", [{ compte: "4111SIMA", debit: 500, credit: 0 }, { compte: "70611000", debit: 0, credit: 500 }]);
    await P(3, "2026-03-07", [{ compte: "4114ABDT", debit: 300, credit: 0 }, { compte: "70611000", debit: 0, credit: 300 }]);
  });
  await pg.goto("http://127.0.0.1:8765/#balance");
  await pg.waitForFunction(() => /4114ABDT/.test(document.querySelector("#main").textContent), null, { timeout: 15000 });
  const tx = await pg.evaluate(() => [...document.querySelectorAll("#main tbody tr")].map(t => [...t.cells].map(c => c.textContent.replace(/\s+/g, " ").trim()).join(" | ")));
  const has = re => tx.some(t => re.test(t));
  ok(has(/^4111 \| Total 4111 · Clients \|.*\| 1 500 \| – \| 1 500 \| –$/), "total 4111 (ARTS + SIMA) = 1 500");
  ok(has(/^411 \| Total 411 · Clients \|.*\| 1 800 \| – \| 1 800 \| –$/), "total 411 Clients = 1 800");
  ok(has(/^41 \| Total 41 · Clients et comptes rattachés/), "total 41 Clients et comptes rattachés");
  ok(has(/^4 \| Total classe 4 · Comptes de tiers/), "total classe 4");
  ok(has(/^7 \| Total classe 7.*1 800$/), "total classe 7 = 1 800");
  ok(has(/TOTAL GÉNÉRAL/), "total général");
  ok((await pg.$$("#main thead th")).length === 11, "six colonnes de montants");
  await pg.selectOption("#bniv", "2");
  await pg.waitForTimeout(500);
  const niv2 = await pg.evaluate(() => [...document.querySelectorAll("#main tbody tr")].map(t => t.cells[0].textContent.trim()));
  ok(niv2.includes("41") && !niv2.includes("4111ARTS"), "niveau « comptes principaux » : 41 sans le détail");
  await pg.selectOption("#bmode", "T");
  await pg.waitForFunction(() => /Balance auxiliaire des tiers/.test(document.querySelector("#main").textContent), null, { timeout: 5000 });
  const ta = await pg.evaluate(() => [...document.querySelectorAll("#main tbody tr")].map(t => [...t.cells].map(c => c.textContent.replace(/\s+/g, " ").trim()).join(" | ")));
  ok(ta.some(t => /^4111ARTS \| ARTS ET VIE \|.*\| 1 000 \| –$/.test(t)) && ta.some(t => /^4114ABDT \| ABDT \|.*\| 300 \| –$/.test(t)) && ta.some(t => /^411 \| Total 411 · Clients \|.*\| 1 800 \| –$/.test(t)) && !ta.some(t => /70611000|5711/.test(t)), "balance auxiliaire : un solde par tiers, total par compte collectif");
  if (process.env.SHOT2) await pg.screenshot({ path: process.env.SHOT2, fullPage: true });
  await pg.selectOption("#bmode", "C");
  await pg.waitForFunction(() => /Récapitulatif par journal/.test(document.querySelector("#main").textContent), null, { timeout: 5000 });
  const tc = await pg.evaluate(() => [...document.querySelectorAll("#main tbody tr")].map(t => [...t.cells].map(c => c.textContent.replace(/\s+/g, " ").trim()).join(" | ")));
  ok(tc.includes("03/2026 | VTE Ventes | 3 | 1 800 | 1 800") && tc.includes(" | Total mars 2026 | 3 | 1 800 | 1 800") && tc.some(t => /TOTAL GÉNÉRAL \| 5 \| 3 000 \| 3 000$/.test(t)), "journal centralisateur : VTE de mars 2026 = 3 pièces, 1 800");
  if (process.env.SHOT3) await pg.screenshot({ path: process.env.SHOT3, fullPage: true });
  await pg.selectOption("#bmode", "");
  /* 7 bis. impression de la balance et du grand livre (window.print neutralisé, on lit la zone imprimée) */
  const imprime = async (btn, pdf) => {
    await pg.evaluate(() => { window.__pr = 0; window.__ti = ""; window.print = () => { window.__pr++; window.__ti = document.title; }; });
    await pg.click(btn);
    const r = await pg.evaluate(() => ({ n: window.__pr, ti: window.__ti, t: document.querySelector("#printzone").textContent.replace(/\s+/g, " "), logo: !!document.querySelector("#printzone .bt-phead img") }));
    if (pdf) { await pg.evaluate(() => document.body.classList.add("printing")); await pg.emulateMedia({ media: "print" }); await pg.pdf({ path: pdf, landscape: true, format: "A4", margin: { top: 0, bottom: 0, left: 0, right: 0 } }); await pg.emulateMedia({ media: "screen" }); await pg.evaluate(() => document.body.classList.remove("printing")); }
    await pg.evaluate(() => { document.querySelector("#printzone").innerHTML = ""; });
    return r;
  };
  await pg.waitForSelector("#bal_print");
  const pb = await imprime("#bal_print", process.env.PDFDIR && process.env.PDFDIR + "/balance.pdf");
  ok(pb.n === 1 && pb.logo && /Balance générale/.test(pb.t) && /Du 01\/01\/2026 au 31\/12\/2026/.test(pb.t) && /TOTAL GÉNÉRAL/.test(pb.t) && /Visa du DAF/.test(pb.t), "balance imprimée avec en-tête société, période et totaux");
  ok(pb.ti === "Balance_générale_exercice_2026", `nom du PDF proposé pour la balance : ${pb.ti}`);
  await pg.waitForTimeout(600);
  ok(!/^Balance_/.test(await pg.title()), "titre de la page rétabli après l'impression");
  await pg.goto("http://127.0.0.1:8765/#grand-livre");
  await pg.waitForSelector("#glc");
  await pg.fill("#glc", "4111"); await pg.press("#glc", "Tab");
  await pg.fill("#glc2", "4114ABDT"); await pg.press("#glc2", "Tab");
  await pg.waitForFunction(() => /3 compte\(s\) mouvementé/.test(document.querySelector("#main").textContent), null, { timeout: 5000 });
  const pg1 = await imprime("#gl_print", process.env.PDFDIR && process.env.PDFDIR + "/grand_livre.pdf");
  ok(pg1.n === 1 && pg1.logo && /Grand livre des comptes 4111 à 4114ABDT/.test(pg1.t) && /4111ARTS/.test(pg1.t) && /4111SIMA/.test(pg1.t) && /4114ABDT/.test(pg1.t) && !/70611000/.test(pg1.t) && /TOTAL DE LA PLAGE \(3 comptes\)/.test(pg1.t), "grand livre d'une plage de comptes imprimé, compte par compte avec totaux");
  ok(pg1.ti === "Grand_livre_des_comptes_4111_à_4114ABDT_exercice_2026", `nom du PDF proposé pour le grand livre : ${pg1.ti}`);
  await pg.fill("#glc2", ""); await pg.press("#glc2", "Tab");
  await pg.fill("#glc", "70611000"); await pg.press("#glc", "Tab");
  await pg.waitForFunction(() => /Grand livre du compte 70611000/.test(document.querySelector("#etatdoc").textContent), null, { timeout: 5000 });
  const pg2 = await imprime("#gl_print");
  ok(/Solde au 31\/12\/2026 créditeur/.test(pg2.t) && /1 800/.test(pg2.t), "grand livre d'un compte : solde final créditeur de 1 800");
  /* 8. extourne d'une pièce au 1er du mois suivant */
  await pg.goto("http://127.0.0.1:8765/#saisie");
  await pg.click('button[data-jr="VTE"]');
  await pg.click("text=VTE-2026-0001");
  await pg.click("#pc_ext");
  ok(await pg.inputValue("#pdate") === "2026-04-01" && await pg.inputValue("#l0c") === "4111ARTS" && await pg.inputValue("#l0k") === "1000", "extourne préparée au 01/04/2026, sens inversé");
  /* 9. états financiers : modèle unique de la liasse DGI (onglets, saisie, fichier XML e-services) */
  await pg.goto("http://127.0.0.1:8765/#etats");
  await pg.waitForSelector("#ld_sh");
  ok(/BILAN ACTIF/.test(await pg.textContent("#etatdoc")) && (await pg.$$eval("#ld_sh option", o => o.length)) === 57, "États financiers : onglets du modèle DGI, bilan actif par défaut");
  if (process.env.SHOT4) for (const [k, f] of [["ACTIF", "actif"], ["GARDE", "garde"], ["RESULTAT", "resultat"], ["NOTE 3A", "note3a"]]) { await pg.selectOption("#ld_sh", k); await (await pg.$("#main")).screenshot({ path: `${process.env.SHOT4}-${f}.png` }); }
  await pg.selectOption("#ld_sh", "TFT");
  await pg.waitForFunction(() => /TABLEAU DES FLUX DE TRESORERIE/.test(document.querySelector("#etatdoc").textContent), null, { timeout: 5000 });
  const tft = await pg.evaluate(() => Object.fromEntries([...document.querySelectorAll("#etatdoc tr")].map(t => [...t.cells].map(c => c.textContent.replace(/\s+/g, " ").trim())).filter(c => c.length === 4 && /^[A-Z]{2}$/.test(c[0])).map(c => [c[0], c[2]])));
  ok(tft.FA === "1 800" && tft.FD === "-1 800" && tft.ZB === "0" && tft.ZH === "0" && !/écart de contrôle/.test(await pg.textContent("#main")), `TFT : CAFG 1 800, variation des créances -1 800, trésorerie de clôture cohérente (${JSON.stringify(tft)})`);
  await pg.selectOption("#ld_sh", "NOTE 7");
  await pg.waitForFunction(() => /NOTE 7 : CLIENTS/.test(document.querySelector("#etatdoc").textContent), null, { timeout: 5000 });
  await pg.click("#ld_edit");
  await pg.waitForSelector('[data-ld="NO_NOTE7|NO_NOTE7_1|montant_4"]', { timeout: 5000 }).catch(() => {});
  ok(!(await pg.$('[data-ld="NO_NOTE7|NO_NOTE7_1|montant_1"]')) && !!(await pg.$('[data-ld="NO_NOTE7|NO_NOTE7_1|montant_4"]')), "note 7 : montant calculé verrouillé, échéance à plus d'un an saisissable");
  await pg.click("#ld_cancel");
  await pg.selectOption("#ld_sh", "FICHE R1");
  await pg.click("#ld_edit");
  await pg.fill('[data-ld="NO_FR1A|NO_FR1_ZE2|texte_1"]', "RB/COT/07 B 1234");
  await pg.click("#ld_save");
  await pg.waitForFunction(() => /Liasse enregistrée/.test(document.querySelector("#toast").textContent), null, { timeout: 10000 });
  await pg.selectOption("#ld_sh", "FICHE R3");
  await pg.click("#ld_edit");
  await pg.fill('[data-lv="NO_FR3A|0|texte_1"]', "AGOSSOU Jean"); await pg.fill('[data-lv="NO_FR3A|0|texte_4"]', "Directeur général");
  await pg.click("#ld_save");
  await pg.waitForFunction(() => /AGOSSOU Jean/.test(document.querySelector("#etatdoc").textContent) && !document.querySelector("[data-lv]"), null, { timeout: 10000 });
  await pg.selectOption("#ld_sh", "NOTE 35");
  await pg.click("#ld_edit");
  await pg.fill('[data-ld="NO_NOTE35|NO_NOTE35_1|texte_1"]', "Effectif stable, 13 salariés");
  await pg.click("#ld_save");
  await pg.waitForFunction(() => /Effectif stable/.test(document.querySelector("#etatdoc").textContent), null, { timeout: 10000 });
  ok(/NOTE 35[^<]*<\/option>/.test(await pg.innerHTML("#ld_sh")) && !/NOTE 35 : [^<]*\(N\/A\)/.test(await pg.innerHTML("#ld_sh")) && /\(N\/A\)/.test(await pg.innerHTML("#ld_sh")), "fiche R4 : note 35 applicable après saisie, notes vides marquées N/A");
  const [dlx] = await Promise.all([pg.waitForEvent("download"), pg.click("#dgi_xml")]);
  const xml = readFileSync(await dlx.path(), "utf8"); if (process.env.XMLOUT) (await import("node:fs")).writeFileSync(process.env.XMLOUT, xml);
  ok(/^NO-LIASSE_NO-3202588950989-\d{8}-\d{6}\.xml$/.test(dlx.suggestedFilename()), `nom du fichier au format DGI (${dlx.suggestedFilename()})`);
  ok(xml.includes("<infos><rContribuable>3202588950989</rContribuable><idImpotNature>LIASSE_NO</idImpotNature><idExercice>2026</idExercice></infos>")
    && xml.includes("<line><l>NO_ACTIF_BI</l><k><id>montant_1</id><o>1800</o></k>")
    && xml.includes("<line><l>NO_RESULTAT_TC</l><k><id>montant_1</id><o>1800</o></k>")
    && xml.includes("<line><l>NO_PASSIF_CJ</l><k><id>montant_1</id><o>1800</o></k>")
    && xml.includes("<line><l>NO_TFT_ZH</l><k><id>montant_1</id><o>0</o></k>")
    && xml.includes("<line><l>NO_FR1_ZE2</l><k><id>texte_1</id><o>RB/COT/07 B 1234</o></k></line>"), "fichier XML e-services : identification, bilan, compte de résultat, TFT, fiche R1");
  ok(xml.includes("<line><l>NO_NOTE7_1</l><k><id>montant_1</id><o>1800</o></k>") && xml.includes("<line><l>NO_NOTE21A_25</l><k><id>montant_1</id><o>1800</o></k></line>")
    && xml.includes("<tab><idEdiType>NO_FR2B</idEdiType><data><line><k><id>texte_1</id>"), "fichier XML : notes 7 et 21 calculées, activités de la fiche R2");
  ok(xml.includes("<tab><idEdiType>NO_FR3A</idEdiType><data><line><k><id>texte_1</id><o>AGOSSOU Jean</o></k><k><id>texte_4</id><o>Directeur général</o></k></line>")
    && xml.includes("<line><l>NO_NOTE35_1</l><k><id>texte_1</id><o>Effectif stable, 13 salariés</o></k></line>"), "fichier XML : dirigeants (fiche R3) et note 35 saisis dans la liasse");
  /* 10. déclaration de TVA */
  await admin(async db => {
    await setDoc(doc(db, "pieces/t1"), { journal: "VTE", numero: "VTE-2026-0010", date: "2026-05-10", exercice: 2026, statut: "Validée", creePar: U.nelly, lignes: [{ compte: "4111ARTS", debit: 1180, credit: 0 }, { compte: "70611000", debit: 0, credit: 1000 }, { compte: "44321000", debit: 0, credit: 180 }] });
    await setDoc(doc(db, "pieces/t2"), { journal: "ACH", numero: "ACH-2026-0010", date: "2026-05-12", exercice: 2026, statut: "Validée", creePar: U.nelly, lignes: [{ compte: "60571000", debit: 500, credit: 0 }, { compte: "44520000", debit: 90, credit: 0 }, { compte: "40110000", debit: 0, credit: 590 }] });
  });
  await pg.goto("http://127.0.0.1:8765/#balance");
  await pg.selectOption("#bmode", "V");
  await pg.waitForFunction(() => /Détail par compte de TVA/.test(document.querySelector("#main").textContent), null, { timeout: 5000 });
  const tv = await pg.evaluate(() => [...document.querySelectorAll("#etatdoc tbody tr")].map(t => [...t.cells].map(c => c.textContent.replace(/\s+/g, " ").trim()).join(" | ")));
  ok(tv.some(t => /^mai 2026 \| 1 000 \| 180 \| 0 \| 90 \| 0 \| 90 \| 0$/i.test(t)), `déclaration de TVA de mai 2026 : collectée 180, déductible 90, à payer 90 (${tv.find(t => /^mai/i.test(t))})`);
  await pg.selectOption("#bmode", "");

  /* 11. modèle d'écriture */
  await pg.goto("http://127.0.0.1:8765/#saisie");
  await pg.click('button[data-jr="OD"]');
  await pg.click("#newp");
  await pg.fill("#l0c", "5711"); await pg.fill("#l0l", "Approvisionnement mensuel de la caisse"); await pg.fill("#l0d", "50000");
  await pg.fill("#l1c", "5211"); await pg.fill("#l1k", "50000");
  await pg.click("text=Modèle d'écriture"); await pg.fill("#mod_nom", "Caisse mensuelle"); await pg.click("#mod_save");
  await pg.waitForFunction(() => /Modèle « Caisse mensuelle » enregistré/.test(document.querySelector("#toast").textContent), null, { timeout: 10000 });
  await pg.click("#cancelp").catch(() => {});
  await pg.goto("http://127.0.0.1:8765/#saisie"); await pg.click('button[data-jr="OD"]');
  await pg.waitForSelector("#newp_mod");
  await pg.selectOption("#newp_mod", { label: "Caisse mensuelle" });
  await pg.waitForSelector("#l0c");
  ok(await pg.inputValue("#l0c") === "5711" && await pg.inputValue("#l0d") === "50000" && await pg.inputValue("#l1c") === "5211" && await pg.inputValue("#pnum") === "OD-2026-0004", "nouvelle pièce préparée depuis le modèle « Caisse mensuelle »");
  const M = await admin(async db => (await getDocs(collection(db, "modeles"))).docs.map(d => d.data()));
  ok(M.length === 1 && M[0].creePar === U.daf && M[0].journal === "OD", "modèle enregistré en base avec son auteur");

  /* 12. transfert d'une pièce vers un autre journal, depuis la pièce ouverte */
  await pg.goto("http://127.0.0.1:8765/#saisie"); await pg.click('button[data-jr="OD"]');
  await pg.click("text=OD-2026-0003");
  await pg.click("#tr_open");
  await pg.selectOption("#tr_dst", "BQ1");
  await pg.click("#tr_go");
  ok(/motif/.test(await pg.textContent(".msg.bad")), "transfert sans motif refusé");
  await pg.fill("#tr_mot", "Approvisionnement passé par la banque");
  if (process.env.SHOT5) { const el = await pg.$("#tr_go"); await el.scrollIntoViewIfNeeded(); await pg.screenshot({ path: process.env.SHOT5 }); }
  await pg.click("#tr_go");
  const toastRe = re => pg.waitForFunction(r => { const t = document.querySelector("#toast"); return t && !t.hidden && new RegExp(r).test(t.textContent) && t.textContent; }, re, { timeout: 15000 }).then(h => h.jsonValue()).catch(() => "pas de message");
  const t12 = await toastRe("transférée"); if (process.env.SHOT4) { await pg.waitForTimeout(800); await pg.screenshot({ path: process.env.SHOT4, fullPage: true }); }
  const P12 = await admin(async db => (await getDocs(collection(db, "pieces"))).docs.map(d => ({ id: d.id, ...d.data() })));
  const mv = P12.find(p => (p.transferts || []).some(h => h.ancien === "OD-2026-0003"));
  ok(/transférée dans le journal BQ1 sous le n° BQ1-2026-0001/.test(t12) && mv && mv.journal === "BQ1" && mv.numero === "BQ1-2026-0001" && mv.transferts[0].motif === "Approvisionnement passé par la banque" && mv.transferts[0].par === U.daf && mv.statut === "Brouillard", `pièce en brouillard déplacée de OD vers BQ1 (${t12})`);
  const L12 = await admin(async db => [(await getDoc(doc(db, "numeros/BQ1~BQ1-2026-0001"))).data(), (await getDoc(doc(db, "numeros/OD~OD-2026-0003"))).exists()]);
  ok(L12[0] && L12[0].piece === mv.id && L12[1] === false, "verrou du n° déplacé : BQ1-2026-0001 réservé, OD-2026-0003 libéré");
  await pg.click('button[data-jr="VTE"]');
  await pg.click("text=VTE-2026-0002");
  await pg.click("#tr_open");
  await pg.selectOption("#tr_dst", "OD"); await pg.fill("#tr_mot", "Facture saisie dans le mauvais journal");
  await pg.click("#tr_go");
  const t12b = await toastRe("contre-passée");
  const P12b = await admin(async db => (await getDocs(collection(db, "pieces"))).docs.map(d => ({ id: d.id, ...d.data() })));
  const cpv = P12b.find(p => p.contrePasse === "v2"), cop = P12b.find(p => (p.transferts || []).some(h => h.pieceOrigine === "v2"));
  ok(P12b.find(p => p.id === "v2").statut === "Validée" && cpv && cpv.journal === "VTE" && cpv.statut === "Brouillard" && cpv.lignes[0].credit === 500 && cpv.transfertVers.journal === "OD"
    && cop && cop.journal === "OD" && cop.statut === "Brouillard" && cop.lignes[0].debit === 500 && cop.transferts[0].contrePassation === cpv.numero, `pièce validée : contre-passée en VTE et recopiée en OD (${t12b})`);
  /* 13. coût employeur sur une période, soldes de tout compte compris */
  const LG = (mat, nom, brut, nonImp, cnssP, vps, stc) => ({ mat, nom, poste: "Agent", section: "S-DAF", brut, nonImp, cnssP, vps, net: brut - 100, cout: brut + nonImp + cnssP + vps, stc: !!stc, actif: true });
  await admin(async db => {
    await setDoc(doc(db, "paies/2026-01"), { mois: "2026-01", exercice: 2026, statut: "Validée", lignes: [LG("EBT-001", "AGENT UN", 100000, 10000, 15400, 4000), LG("EBT-002", "AGENT DEUX", 200000, 0, 30800, 8000)] });
    await setDoc(doc(db, "paies/2026-02"), { mois: "2026-02", exercice: 2026, statut: "Validée", lignes: [LG("EBT-001", "AGENT UN", 100000, 10000, 15400, 4000)], lignesStc: [LG("EBT-002", "AGENT DEUX", 50000, 0, 7700, 2000, true)] });
  });
  await pg.goto("http://127.0.0.1:8765/#paie"); await pg.waitForSelector("#pc_d1", { timeout: 15000 });
  await pg.fill("#pc_d1", "2026-01"); await pg.fill("#pc_d2", "2026-02"); await pg.click("#pc_go");
  await pg.waitForSelector("#etatdoc");
  const e13 = await pg.textContent("#etatdoc");
  /* 129 400 + 238 800 + 129 400 + 59 700 = 557 300 ; STC 59 700 */
  ok(/ÉTAT DU COÛT EMPLOYEUR/.test(e13) && /557\s300/.test(e13.replace(/[\u202f\u00a0]/g, " ")) && /59\s700/.test(e13.replace(/[\u202f\u00a0]/g, " ")) && /AGENT DEUX/.test(e13), "état du coût employeur janv.–févr. : total 557 300 dont solde de tout compte 59 700");
  if (process.env.SHOT6) await pg.screenshot({ path: process.env.SHOT6, fullPage: true });
  /* nom du PDF proposé pour l'état de paie et les bulletins du mois */
  await pg.evaluate(() => { window.__ti = []; window.print = () => { window.__ti.push(document.title); }; });
  await pg.selectOption("#pm_m", "2026-01");
  for (const k of ["etat", "tous"]) { await pg.click(`[data-ppdoc="${k}"]`); await pg.waitForTimeout(400); }
  const ti13 = await pg.evaluate(() => window.__ti);
  ok(ti13.join("|") === "Etat_de_paie_janvier_2026|Bulletins_de_paie_janvier_2026", `noms des PDF de paie : ${ti13.join(", ")}`);
  /* fiches de paie d'un employé sur une période à cheval sur deux années */
  await admin(async db => {
    await setDoc(doc(db, "personnel/x1"), { mat: "EBT-001", nom: "AGENT", prenoms: "UN", regime: "Salarié", entree: "2025-12-01" });
    await setDoc(doc(db, "personnel/x2"), { mat: "EBT-002", nom: "AGENT", prenoms: "DEUX", regime: "Salarié", entree: "2026-01-01", sortie: "2026-02-10" });
    await setDoc(doc(db, "paies/2025-12"), { mois: "2025-12", exercice: 2025, statut: "Validée", lignes: [LG("EBT-001", "AGENT UN", 90000, 0, 13860, 3600)] });
    await setDoc(doc(db, "paies/2026-02"), { mois: "2026-02", exercice: 2026, statut: "Validée", lignes: [LG("EBT-001", "AGENT UN", 100000, 10000, 15400, 4000), LG("EBT-002", "AGENT DEUX", 40000, 0, 6160, 1600)], lignesStc: [{ ...LG("EBT-002", "AGENT DEUX", 50000, 0, 7700, 2000, true), mkey: "EBT-002#cg", cgSepL: true }] });
  });
  await pg.waitForSelector('#pb_d1 option[value="2025-12"]', { state: "attached", timeout: 15000 });
  const fiches = async (mat, d1, d2) => {
    await pg.evaluate(() => { window.__ti = []; });
    await pg.selectOption("#pb_mat", mat); await pg.selectOption("#pb_d1", d1); await pg.selectOption("#pb_d2", d2);
    await pg.click("#pb_go"); await pg.waitForTimeout(500);
    return pg.evaluate(() => ({ ti: window.__ti.join("|"), n: document.querySelectorAll("#etatdoc .bt-pg").length, txt: document.querySelector("#etatdoc").textContent, msg: (document.querySelector("#etatdoc").closest(".panel").querySelector(".msg") || {}).textContent || "" }));
  };
  const f1 = await fiches("EBT-001", "2025-12", "2026-02");
  ok(f1.n === 3 && f1.ti === "Bulletins_de_AGENT_UN_décembre_2025_à_février_2026" && !f1.msg && /DÉCEMBRE 2025[^]*JANVIER 2026[^]*FÉVRIER 2026/.test(f1.txt) && !/AGENT DEUX/.test(f1.txt), `fiches d'un employé déc. 2025 – févr. 2026 : ${f1.n} fiches, ${f1.ti}`);
  if (process.env.PDF7) { await pg.evaluate(() => document.body.classList.add("printing")); await pg.pdf({ path: process.env.PDF7, preferCSSPageSize: true }); await pg.evaluate(() => document.body.classList.remove("printing")); }
  const f2 = await fiches("EBT-001", "2026-04", "2026-01");
  ok(f2.n === 2 && f2.ti === "" && /2 mois sans fiche : mars 2026, avril 2026 \(paie du mois non enregistrée\)/.test(f2.msg), `mois manquants signalés avant l'impression, mois inversés remis en ordre (${f2.msg})`);
  ok(await pg.evaluate(() => { const r = [...document.querySelectorAll(".msg")].find(e => /sans fiche/.test(e.textContent)).getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight; }), "avertissement visible à l'écran après le clic");
  if (process.env.SHOT7) await pg.screenshot({ path: process.env.SHOT7 });
  await pg.click("#pp_print"); await pg.waitForTimeout(300);
  ok((await pg.evaluate(() => window.__ti.length)) === 1, "impression possible malgré les mois manquants, par le bouton « Imprimer »");
  const f3 = await fiches("EBT-002", "2025-12", "2026-03");
  ok(f3.n === 3 && f3.ti !== "" && /Hors de la période de présence[^]*décembre 2025, mars 2026/.test(f3.msg) && !/incomplète/.test(f3.msg), `départ : fiche de salaire et solde de tout compte du même mois (${f3.n} fiches ; ${f3.msg})`);
  if (process.env.SHOT) { await pg.selectOption("#bniv", "99"); await pg.waitForTimeout(400); await pg.screenshot({ path: process.env.SHOT, fullPage: true }); }
  await pg.context().close();

  /* 13. chargement d'écritures par fichier CSV : ouvert au rôle « Responsable Budget, finance et comptabilité », pas au comptable */
  await admin(db => setDoc(doc(db, "parametres/roles"), { membres: { [U.daf]: { roles: ["daf"] }, [U.nelly]: { roles: ["compta"] }, [U.cresus]: { roles: ["rbfc"] } } }));
  pg = await session("nelly");
  await pg.goto("http://127.0.0.1:8765/#reprise");
  await pg.waitForFunction(() => /Charger des écritures/.test(document.querySelector("#main").textContent), null, { timeout: 10000 });
  ok(!(await pg.$("#im_ef")) && !(await pg.$("#im_tf")), "le comptable n'a pas le chargement par fichier");
  await pg.context().close();
  pg = await session("cresus");
  await pg.click('button[data-jr="OD"]');
  ok(!!(await pg.waitForSelector('#main a[href="#reprise"].btn', { timeout: 10000 }).catch(() => null)), "bouton « Charger un fichier CSV » dans la saisie");
  await pg.goto("http://127.0.0.1:8765/#reprise");
  await pg.waitForSelector("#im_ef", { state: "attached", timeout: 10000 });
  ok(!(await pg.$("#im_tf")) && !(await pg.$("#im_of")), "Crésus ne voit que le chargement des écritures (pas les tiers ni les ordonnances)");
  const csv = "date;journal;numero;ref;compte;tiers;libelle;debit;credit\n2026-04-02;OD;;CSV1;5711;;Appro caisse;700;\n2026-04-02;OD;;CSV1;5211;;Appro caisse;;700\n";
  await pg.setInputFiles("#im_ef", { name: "ecritures.csv", mimeType: "text/csv", buffer: Buffer.from(csv, "utf8") });
  await pg.waitForSelector("#im_go", { timeout: 10000 }).catch(async () => console.log("APERCU", (await pg.textContent("#main")).slice(-1500)));
  await pg.click("#im_go");
  const t13 = await toastRe("importé");
  const P13 = await admin(async db => (await getDocs(collection(db, "pieces"))).docs.map(d => d.data()).filter(p => p.ref === "CSV1"));
  ok(P13.length === 1 && P13[0].creePar === U.cresus && P13[0].reprise === false && P13[0].statut !== "Validée" && P13[0].lignes.length === 2, `Crésus charge une pièce CSV, au brouillard et à son nom (${t13})`);
  await pg.context().close();

  /* 14. congés en jours ouvrés, jours fériés du Bénin, reprise des congés déjà enregistrés */
  await admin(async db => {
    await setDoc(doc(db, "personnel/ag1"), { mat: "EBT-001", nom: "UN", prenoms: "Agent", regime: "Salarié", entree: "2025-01-06", net: 300000 });
    /* 11 au 27 mai 2026 : 15 jours dans l'ancien décompte ; 10 jours ouvrés (14, 25 et 27 mai fériés) */
    await setDoc(doc(db, "conges/anc"), { mat: "EBT-001", type: "annuel", debut: "2026-05-11", fin: "2026-05-27", jours: 15, statut: "Approuvé", annee: 2026, creePar: U.nelly });
    await setDoc(doc(db, "conges/demi"), { mat: "EBT-001", type: "annuel", debut: "2026-06-01", fin: "2026-06-01", jours: 0.5, statut: "Approuvé", annee: 2026, creePar: U.nelly });
  });
  pg = await session("daf");
  await pg.goto("http://127.0.0.1:8765/#paie"); await pg.click('button:has-text("Congés")');
  await pg.waitForSelector("#cg_ecarts", { timeout: 15000 });
  const F14 = await pg.evaluate(() => feriesAn(2026).map(f => f[0]).join(" "));
  ok(F14 === "2026-01-01 2026-01-08 2026-01-09 2026-03-20 2026-04-06 2026-05-01 2026-05-14 2026-05-25 2026-05-27 2026-08-01 2026-08-15 2026-08-25 2026-11-01 2026-12-25", `jours fériés 2026 (${F14})`);
  const C14 = await pg.evaluate(() => ({ sem: joursOuvr("2026-06-01", "2026-06-07"), noel: joursOuvr("2026-12-21", "2027-01-08"), we: joursOuvr("2026-06-06", "2026-06-07"), rep: cgReprise("2026-05-22"), rep2: cgReprise("2026-12-24"), v27: feriesAn(2027).slice(0, 3).map(f => f[0]).join(" ") }));
  ok(C14.sem === 5 && C14.we === 0 && C14.noel === 11 && C14.rep === "2026-05-26" && C14.rep2 === "2026-12-28" && C14.v27 === "2027-01-01 2027-01-07 2027-01-08", `décompte et date de reprise (${JSON.stringify(C14)})`);
  const j14 = async id => admin(async db => (await getDoc(doc(db, "conges/" + id))).data());
  ok((await j14("anc")).jours === 15, "congé existant inchangé tant qu'il n'est pas corrigé");
  if (process.env.SHOT14) await pg.screenshot({ path: process.env.SHOT14, fullPage: true });
  await pg.click('[data-cgcor="anc"]'); await pg.click('[data-cgcor="anc"]');
  await pg.waitForFunction(() => !document.querySelector('[data-cgcor="anc"]'), null, { timeout: 10000 });
  const a14 = await j14("anc"); ok(a14.jours === 10 && a14.correction.avant === 15 && a14.statut === "Approuvé", "congé existant corrigé sur demande : 15 → 10 jours, ancienne valeur conservée");
  await pg.click('[data-cgkeep="demi"]'); await pg.click('[data-cgkeep="demi"]');
  await pg.waitForFunction(() => !document.querySelector("#cg_ecarts"), null, { timeout: 10000 });
  ok((await j14("demi")).jours === 0.5, "demi-journée conservée");
  await pg.click("#cg_new"); await pg.selectOption("#cg_mat", "EBT-001"); await pg.fill("#cg_d1", "2026-12-21"); await pg.fill("#cg_d2", "2026-12-31"); await pg.dispatchEvent("#cg_d2", "change");
  ok(await pg.inputValue("#cg_j") === "8" && /Noël/.test(await pg.textContent("#cg_calc")), `demande du 21 au 31/12/2026 : 8 jours (${await pg.textContent("#cg_calc")})`);
  if (process.env.SHOT14) await pg.screenshot({ path: process.env.SHOT14.replace(".png", "_form.png") });
  await pg.click("#cg_save"); await toastRe("enregistrée");
  await pg.evaluate(() => S.db.collection("parametres").doc("paie").set({ feries: "2026-06-02, -2026-08-25" }, { merge: true })); await pg.waitForTimeout(800);
  ok(await pg.evaluate(() => joursOuvr("2026-06-01", "2026-06-05") === 4 && joursOuvr("2026-08-24", "2026-08-28") === 5), "jour férié ajouté et retiré par les paramètres de paie");
  await pg.context().close();
} finally { await br.close(); srv.close(); await env.cleanup(); }
