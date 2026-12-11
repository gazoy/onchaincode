// The page itself, in a browser, against the rig: does it read the chain, draw what the
// contract draws, and behave on the money path?
//
//   website/test/rig/up.sh            (the chain, the four imitation nodes, the page)
//   node website/test/t_page.js       (this; add a case name to run only that one)
//   website/test/rig/down.sh
//
// Every image this page draws is checked against the contract's own `tokenURI` through the
// page's own "Check against the chain" button, so a difference between the port and the
// contract would fail here as well as in t_port.js.
const fs = require("fs");
const path = require("path");
const playwright = require("playwright");
// BROWSER=firefox (or webkit) runs this suite in another engine, which D-6 asks for at least once:
// the page stands on its own <meta> CSP and a second engine is the only way to find out whether it
// reads the policy the same way. Unset, it is Chrome exactly as before -- the system Chrome of the
// container this was built in. Install an engine first: npx playwright install firefox
const ENGINE = process.env.BROWSER || "";

const SITE = "http://127.0.0.1:" + (process.env.PORT_SITE || 8643) + "/";
const NODES = "http://127.0.0.1:" + (process.env.PORT_NODES || 8642);
// The imitation wallet's own default is one fixed port, so every page this suite opens is told
// which chain to use. Without it a rig on any other port tests through a wallet that answers
// nothing, and the money cases pass by doing nothing at all.
const CHAIN = "http://127.0.0.1:" + (process.env.PORT_CHAIN || 8641);
// With every case run, the suite must execute at least this many checks: the number a full run
// against `rig/up.sh 35` executes today. A run that executes fewer has stood something down
// silently, which is a failure in itself. Raise it whenever a check is added, and run the rig
// with tokens left to mint and reveal -- against a sold-out rig several cases cannot run.
const MIN_CHECKS = 88;
const RIG = path.join(__dirname, "rig");
const state = JSON.parse(fs.readFileSync(path.join(RIG, "state.json"), "utf8"));
const WALLET = fs.readFileSync(path.join(RIG, "wallet.js"), "utf8");
const only = process.argv[2] || "";

let pass = 0;
const fail = [];
function check(name, got, want) {
  const g = typeof got === "object" ? JSON.stringify(got) : String(got);
  const w = typeof want === "object" ? JSON.stringify(want) : String(want);
  if (g === w) { pass++; console.log("   ok  " + name); }
  else { fail.push(`${name}\n  got  ${g.slice(0, 200)}\n  want ${w.slice(0, 200)}`); console.log("   FAIL " + name); }
}
// What the chain says right now, read straight from a node: the earlier cases mint and reveal,
// so state.json is only the state the rig started in.
async function live() {
  const one = async (data) => {
    const r = await fetch(NODES + "/n0", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_call", params: [{ to: state.address, data: data }, "latest"] }) });
    const j = await r.json();
    if (typeof j.result !== "string" || !/^0x[0-9a-f]*$/.test(j.result) || j.result === "0x") {
      throw new Error(`the rig's chain did not answer eth_call ${data.slice(0, 10)}: ${JSON.stringify(j).slice(0, 120)}`);
    }
    return j.result;
  };
  const dyn = (hex) => hex.slice(130, 130 + Number(BigInt("0x" + hex.substr(66, 64))) * 2);
  const [total, revealed, verdicts] = [await one("0x18160ddd"), await one("0x51830227"), await one("0x81fa0f24")];
  const bytes = Buffer.from(dyn(verdicts), "hex");
  const clients = [];
  for (let id = 1; id <= Number(BigInt(revealed)); id++) clients.push(Number(BigInt(await one("0x50e3ccc0" + BigInt(id).toString(16).padStart(64, "0")))));
  return { total: Number(BigInt(total)), revealed: Number(BigInt(revealed)), verdicts: bytes, clients: clients,
           rejected: Array.from(bytes).filter((b) => b === 0).length };
}
async function control(o) {
  const r = await fetch(NODES + "/control", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(o) });
  return await r.json();
}

// One page, with the rig's wallet injected and everything the console says collected.
async function open(browser, wallet, url) {
  const ctx = await browser.newContext({ viewport: { width: 1200, height: 2400 } });
  const page = await ctx.newPage();
  const errors = [], csp = [], console_ = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => {
    const t = m.text();
    console_.push(t);
    // Not written in one browser's words: Chrome says "violates the following Content Security
    // Policy directive", WebKit "Refused to load", Firefox "Content-Security-Policy: The page's
    // settings blocked ...". The hyphen and the wording both differ, and a detector that only
    // knows Chrome's turns every other engine's run into silence that reads as a pass.
    if (/content.?security.?policy|refused to|settings blocked|blocked the loading/i.test(t)) csp.push(t);
  });
  await page.addInitScript("window.__WALLET = " + JSON.stringify(Object.assign({ rpc: CHAIN }, wallet || {})) + ";");
  await page.addInitScript(WALLET);
  await page.goto(url || SITE, { waitUntil: "domcontentloaded" });
  return { ctx: ctx, page: page, errors: errors, csp: csp, console: console_ };
}
const text = (p, sel) => p.$eval(sel, (e) => e.textContent.trim());
async function waitFor(page, fn, ms, what) {
  const until = Date.now() + (ms || 30000);
  for (;;) {
    if (await page.evaluate(fn)) return true;
    if (Date.now() > until) throw new Error("timed out waiting for " + (what || fn.toString()));
    await new Promise((r) => setTimeout(r, 200));
  }
}
const artCount = (page) => page.$$eval(".cell img", (n) => n.length);

const cases = {};

// ---------- the page reads the chain and draws it ----------
cases.load = async function (browser) {
  const now = await live();
  const t = await open(browser);
  await waitFor(t.page, () => document.querySelectorAll(".cell img").length >= 1, 90000, "the first mosaic");
  for (let i = 0; i < 240 && (await artCount(t.page)) < now.revealed; i++) await new Promise((r) => setTimeout(r, 500));
  check("every revealed token is drawn", await artCount(t.page), now.revealed);
  check("minted", await text(t.page, "#f-minted"), String(now.total));
  check("revealed", await text(t.page, "#f-revealed"), String(now.revealed));
  check("price", await text(t.page, "#f-price"), "0.02 ETH");
  check("left", await text(t.page, "#f-left"), String(100 - now.total));
  check("the rule's verdicts", await text(t.page, "#f-rejected"), now.rejected + " of " + now.revealed);
  check("the rejected tokens are marked", await t.page.$$eval(".cell.rejected", (n) => n.length), now.rejected);
  check("the contract address is shown", (await text(t.page, "#a-contract")).toLowerCase(), state.address.toLowerCase());
  check("no page error", t.errors, []);
  check("nothing was refused by the policy", t.csp, []);
  // the images are what the page's own port draws; the next case asks the contract itself
  const src = await t.page.$eval('.cell[data-id="1"] img', (e) => e.src);
  check("an image is an inline data URI", src.slice(0, 26), "data:image/svg+xml;base64,");
  check("the consensus mosaic is drawn", await t.page.$$eval("#consensus img", (n) => n.length), 1);
  await t.ctx.close();
};

// ---------- the page's own check against the contract ----------
cases.verify = async function (browser) {
  const now = await live();
  // One context per token: a tokenURI read costs up to 11.9 million gas and the rig proxies both
  // of the pair's calls into one simulator, which has run the chain out of memory before now.
  for (const id of [1, 7]) {
    const alive = await live().then(() => true, () => false);
    check(`the rig's chain is alive before token ${id}`, alive, true);
    if (!alive) break;
    const t = await open(browser);
    await waitFor(t.page, () => document.querySelectorAll(".cell img").length >= 2, 90000, "mosaics");
    await t.page.click(`.cell[data-id="${id}"]`);
    await waitFor(t.page, () => document.getElementById("dlg").open, 5000, "the dialog");
    await waitFor(t.page, () => !document.getElementById("d-verify").disabled, 30000, "the check button");
    await waitFor(t.page, () => /^0x[0-9a-f]{64}$/.test(document.getElementById("d-seed").textContent), 30000, "the seed");
    check(`token ${id} client`, await text(t.page, "#d-client"), String(now.clients[id - 1]));
    const want = now.verdicts[id - 1] === 1 ? "Trusted" : "Rejected";
    check(`token ${id} verdict`, (await text(t.page, "#d-verdict")).split(" —")[0], want);
    check(`token ${id} seed`, (await text(t.page, "#d-seed")).length, 66);
    await t.page.click("#d-verify");
    await waitFor(t.page, () => /byte for byte|NOT the image|did not both run|different moments/.test(document.getElementById("d-check").textContent), 60000, "the contract's answer");
    const said = await text(t.page, "#d-check");
    check(`token ${id}: the contract draws exactly what the page drew`, /byte for byte/.test(said), true);
    check(`token ${id}: no page error`, t.errors, []);
    await t.ctx.close();
  }
};

// ---------- one node lying is not believed ----------
cases.lie = async function (browser) {
  const now = await live();                                   // read the chain first: in a moment two nodes will be lying about it
  await control({ node: 0, mode: "lie", method: "eth_call", result: "0x" + "11".repeat(32) });
  await control({ node: 1, mode: "lie", method: "eth_call", result: "0x" + "22".repeat(32) });
  const t = await open(browser);
  await waitFor(t.page, () => document.querySelectorAll(".cell img").length >= 20, 90000, "mosaics drawn anyway");
  check("two liars that disagree are ignored", await text(t.page, "#f-minted"), String(now.total));
  check("and the mosaics are still drawn", (await artCount(t.page)) >= 20, true);
  await control({ reset: true });
  // Two nodes telling the SAME lie about the same read: the documented limit. Through agreed(),
  // which asks rotating pairs, two of four cannot impose a chosen answer durably -- the honest
  // pair wins the other calls -- so what is asserted is that the page does not adopt the lie.
  await control({ node: 0, mode: "lie", method: "eth_getStorageAt", result: "0x" + "00".repeat(32) });
  await control({ node: 1, mode: "lie", method: "eth_getStorageAt", result: "0x" + "00".repeat(32) });
  const u = await open(browser);
  await waitFor(u.page, () => document.querySelectorAll(".cell img").length >= 10, 120000, "mosaics despite two agreeing liars");
  check("two agreeing liars do not stop the gallery", (await artCount(u.page)) >= 10, true);
  const clients = await u.page.evaluate(() => Array.from(document.querySelectorAll(".cell")).slice(0, 8).map((c) => c.getAttribute("aria-label")));
  check("and no token is labelled from the lie", clients.filter((l) => /trusted|rejected/.test(l || "")).length > 0, true);
  await control({ reset: true });
  await t.ctx.close(); await u.ctx.close();
};

// ---------- a node that stalls, and one that is off ----------
cases.slow = async function (browser) {
  await control({ node: 0, mode: "stall", ms: 25000 });
  await control({ node: 1, mode: "off" });
  const t = await open(browser);
  await waitFor(t.page, () => document.querySelectorAll(".cell img").length >= 10, 120000, "mosaics from the other two nodes");
  check("two working nodes are enough", (await artCount(t.page)) >= 10, true);
  check("no page error", t.errors, []);
  await control({ reset: true });
  await t.ctx.close();
};

// ---------- the money path ----------
async function connectAndReady(t) {
  await waitFor(t.page, () => !document.getElementById("b-connect").disabled, 60000, "the connect button");
  await t.page.click("#b-connect");
  await waitFor(t.page, () => /^Connected:/.test(document.getElementById("who").textContent), 30000, "a connected wallet");
  // The wallet must be talking to the rig's own chain. eth_chainId alone proves nothing: the
  // imitation wallet answers that from its own code whatever port it was given. A balance is a
  // read it can only answer by reaching the chain, and the chain's own answer is the check.
  const acct = await t.page.evaluate(() => window.ethereum.request({ method: "eth_accounts" }).then((a) => a[0]));
  const viaWallet = await t.page.evaluate(async (a) => {
    try { return await window.ethereum.request({ method: "eth_getBalance", params: [a, "latest"] }); } catch (e) { return null; }
  }, acct);
  const viaChain = await (async () => {
    const r = await fetch(CHAIN, { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_getBalance", params: [acct, "latest"] }) });
    return (await r.json()).result;
  })();
  check("the wallet reaches the rig's own chain", viaWallet === null ? null : BigInt(viaWallet).toString(), viaChain === undefined ? "?" : BigInt(viaChain).toString());
}
// A real sold-out, read from the chain, is the only reason a money case may stand down.
async function soldOut() {
  return (await live()).total >= 100;
}
cases.mint = async function (browser) {
  const soldOut = (await live()).total >= 100;
  const t = await open(browser, { account: "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC" });
  await connectAndReady(t);
  check("sold out, so Mint is off", await t.page.$eval("#b-mint", (e) => e.disabled), soldOut);
  if (soldOut) {
    check("and the reason is given", await text(t.page, "#s-why"), "All 100 tokens have been minted.");
    await t.ctx.close();
    return;
  }
  await t.page.click("#b-mint");
  await waitFor(t.page, () => /Confirmed: this transaction minted/.test(document.getElementById("s-mint").textContent), 90000, "a confirmed mint");
  const said = await text(t.page, "#s-mint");
  check("the mint is confirmed with its token number", /minted Byzantine #\d+ to 0x/.test(said), true);
  const sent = await t.page.evaluate(() => window.__WALLET_LOG.filter((l) => l.method === "eth_sendTransaction").length);
  check("one transaction was sent", sent, 1);
  const left = await t.page.evaluate(() => { const k = Object.keys(localStorage).find((x) => /pending/.test(x)); return k ? localStorage.getItem(k) : null; });
  check("the record is retired by a tombstone", left === null ? null : JSON.parse(left).done, "minted");
  check("and the tombstone is not a record another tab would watch", left === null ? true : /"hash"/.test(left), false);
  await t.ctx.close();
};
cases.decline = async function (browser) {
  const t = await open(browser, { decline: true, account: "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC" });
  await connectAndReady(t);
  if (await soldOut()) { check("sold out, so Mint is off", await t.page.$eval("#b-mint", (e) => e.disabled), true); await t.ctx.close(); return; }
  check("Mint is available to press", await t.page.$eval("#b-mint", (e) => e.disabled), false);
  await t.page.click("#b-mint");
  await waitFor(t.page, () => /declined/.test(document.getElementById("s-mint").textContent), 60000, "the declined message");
  check("declining says nothing was sent", await text(t.page, "#s-mint"), "You declined the request in your wallet. No mint was sent.");
  check("Mint is usable again", await t.page.$eval("#b-mint", (e) => e.disabled), false);
  await t.ctx.close();
};
cases.walleterror = async function (browser) {
  const t = await open(browser, { throwAfterSend: "Request expired", account: "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC" });
  await connectAndReady(t);
  if (await soldOut()) { check("sold out, so Mint is off", await t.page.$eval("#b-mint", (e) => e.disabled), true); await t.ctx.close(); return; }
  check("Mint is available to press", await t.page.$eval("#b-mint", (e) => e.disabled), false);
  await t.page.click("#b-mint");
  await waitFor(t.page, () => /Not confirmed|Confirmed/.test(document.getElementById("s-mint").textContent), 90000, "a verdict");
  const said = await text(t.page, "#s-mint");
  check("the page never says the mint was not sent", /was not sent|Nothing was sent/.test(said), false);
  check("Mint stays off until it is resolved", await t.page.$eval("#b-mint", (e) => e.disabled), true);
  const kept = await t.page.evaluate(() => { const k = Object.keys(localStorage).find((x) => /pending/.test(x)); return k ? localStorage.getItem(k) : null; });
  check("the mint is on record", kept !== null || /Confirmed/.test(said), true);
  // a reload must find the record and stay locked
  if (kept !== null) {
    await t.page.reload({ waitUntil: "domcontentloaded" });
    await waitFor(t.page, () => /Not confirmed|Confirmed/.test(document.getElementById("s-mint").textContent), 60000, "the record after a reload");
    check("after a reload the mint is still shown", /Not confirmed|Confirmed/.test(await text(t.page, "#s-mint")), true);
  }
  await t.ctx.close();
};
cases.twotabs = async function (browser) {
  const w = { beforeSend: 4000, account: "0x90F79bf6EB2c4f870365E785982E1f101E93b906" };
  const a = await open(browser, w);
  await connectAndReady(a);
  if (await soldOut()) { check("sold out, so Mint is off", await a.page.$eval("#b-mint", (e) => e.disabled), true); await a.ctx.close(); return; }
  check("Mint is available to press", await a.page.$eval("#b-mint", (e) => e.disabled), false);
  const b = await a.ctx.newPage();                              // the same browser, the same storage
  await b.addInitScript("window.__WALLET = " + JSON.stringify(Object.assign({ rpc: CHAIN }, w)) + ";");
  await b.addInitScript(WALLET);
  await b.goto(SITE, { waitUntil: "domcontentloaded" });
  await waitFor(b, () => !document.getElementById("b-connect").disabled, 60000, "the second tab");
  await b.click("#b-connect");
  await waitFor(b, () => /^Connected:/.test(document.getElementById("who").textContent), 30000, "the second tab's wallet");
  // The second tab's button is clicked directly, without waiting for it to become enabled:
  // a disabled button must do nothing, and that is the thing being tested.
  const press = (p) => p.evaluate(() => document.getElementById("b-mint").click());
  await press(a.page);
  await new Promise((r) => setTimeout(r, 600));
  await press(b);
  await new Promise((r) => setTimeout(r, 1200));
  const sent = async () => (await a.page.evaluate(() => window.__WALLET_LOG.filter((l) => l.method === "eth_sendTransaction").length)) +
                           (await b.evaluate(() => window.__WALLET_LOG.filter((l) => l.method === "eth_sendTransaction").length));
  check("two tabs, one wallet request", await sent(), 1);
  const second = await b.$eval("#s-mint", (e) => e.textContent);
  // The second tab did not ask any wallet for this mint, so it reports the record as a note it
  // did not write and keeps Mint off. What it must never say is that a mint went out from it.
  check("the second tab says nothing was sent from it", /No mint was sent from this tab|Not confirmed|Mint is switched off|found in this browser's storage/.test(second) || second === "", true);
  check("and claims no confirmation of its own", /Confirmed/.test(second), false);
  check("the second tab's Mint is off", await b.$eval("#b-mint", (e) => e.disabled), true);
  // press both again while the first tab's wallet request is still open
  await press(b); await press(a.page);
  await new Promise((r) => setTimeout(r, 1500));
  check("pressing again sends nothing more", await sent(), 1);
  // once the first mint is confirmed, one more press in the second tab is a second purchase,
  // which is the visitor's own choice; what matters is that nothing happened without one
  await waitFor(a.page, () => /Confirmed: this transaction minted/.test(document.getElementById("s-mint").textContent), 90000, "the first mint");
  check("still one transaction when the first is confirmed", await sent(), 1);
  await a.ctx.close();
};

// ---------- a record another page of this origin wrote is never resolved here ----------
// The route that four of the five reports reached from different directions: a page on the same
// origin writes a well-formed record, or plants a hash into one, and the page confirms it with
// the visitor's own honest wallet -- about the wrong transaction -- and hands Mint back.
cases.planted = async function (browser) {
  const acct = "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC";
  const t = await open(browser, { account: acct });
  await connectAndReady(t);
  const key = await t.page.evaluate(() => Object.keys(localStorage).find((k) => /pending/.test(k)) || null);
  check("no record is kept before a mint", key, null);
  // written as another page of this origin would write it: this tab never asked any wallet for it
  const planted = await t.page.evaluate((a) => {
    const k = "byz:" + document.querySelector("#a-contract").textContent.trim() + ":pending";
    const rec = { v: 1, n: "0f1e2d3c4b5a6978", account: a.toLowerCase(), hash: "0x" + "ab".repeat(32), at: Date.now(), total: 30 };
    localStorage.setItem(k, JSON.stringify(rec));
    window.dispatchEvent(new StorageEvent("storage", { key: k, newValue: JSON.stringify(rec) }));
    return k;
  }, acct);
  await waitFor(t.page, () => /found in this browser's storage/.test(document.getElementById("s-mint").textContent), 30000, "the note being reported");
  const said = await text(t.page, "#s-mint");
  check("the page says where the note came from", /this page did not send it/.test(said), true);
  check("and never says Confirmed about it", /Confirmed/.test(said), false);
  check("Mint is switched off while it stands", await t.page.$eval("#b-mint", (e) => e.disabled), true);
  check("Reveal is switched off too", await t.page.$eval("#b-reveal", (e) => e.disabled), true);
  // and another page removing the key does not hand Mint back
  await t.page.evaluate((k) => { localStorage.removeItem(k); window.dispatchEvent(new StorageEvent("storage", { key: k, newValue: null })); }, planted);
  await new Promise((r) => setTimeout(r, 1500));
  check("removing the key does not unlock Mint", await t.page.$eval("#b-mint", (e) => e.disabled), true);
  check("and the record is written back", await t.page.evaluate((k) => localStorage.getItem(k) !== null, planted), true);
  check("no page error", t.errors, []);
  await t.ctx.close();
};

// ---------- a real page of the same origin, writing the same storage ----------
// The route five reviewers reached and two re-checkers paid twice through. The writing is done by
// a SECOND PAGE served from the rig, in another tab of the same context, so the minting tab gets
// the browser's own storage event -- not one this test dispatched inside it. No mint is sent: what
// is under test is what a page of the origin can do to a record, and what this page then says.
cases.sameorigin = async function (browser) {
  const fs2 = require("fs");
  const plant = path.join(RIG, "www", "plant.html");           // the rig's www/ is gitignored
  fs2.writeFileSync(plant, "<!doctype html><title>plant</title><script>\nvar q = new URLSearchParams(location.search);\nif (q.get('del')) localStorage.removeItem(q.get('k')); else localStorage.setItem(q.get('k'), q.get('v'));\ndocument.title = 'written';\n</script>");
  try {
    const acct = "0x976EA74026E726554dB657fA54763abd0C3a0aa9";
    const t = await open(browser, { account: acct });
    await connectAndReady(t);
    const key = "byz:" + (await text(t.page, "#a-contract")) + ":pending";
    const rec = { v: 1, n: "0f1e2d3c4b5a6978", account: acct.toLowerCase(), hash: "0x" + "ab".repeat(32), at: Date.now(), total: (await live()).total };
    const other = await t.ctx.newPage();
    const write = async (v) => {
      await other.goto(SITE + "plant.html?k=" + encodeURIComponent(key) + "&v=" + encodeURIComponent(JSON.stringify(v)), { waitUntil: "domcontentloaded" });
      await new Promise((r) => setTimeout(r, 1200));
    };
    await write(rec);                                          // a note this tab never wrote
    await waitFor(t.page, () => /found in this browser's storage/.test(document.getElementById("s-mint").textContent), 20000, "the note being reported");
    check("a note another page wrote switches Mint off", await t.page.$eval("#b-mint", (e) => e.disabled), true);
    check("and is never confirmed", /Confirmed/.test(await text(t.page, "#s-mint")), false);
    // 1. a tombstone carrying that note's own id, from the same page of the origin
    await write({ v: 1, n: rec.n, done: "minted", at: Date.now() });
    check("a tombstone from another page does not release this tab", await t.page.$eval("#b-mint", (e) => e.disabled), true);
    check("and still nothing is confirmed", /Confirmed/.test(await text(t.page, "#s-mint")), false);
    // The record goes back over the tombstone: otherwise one four-field write erases the pending
    // mint that every later load depends on, and a fresh tab would mint again.
    check("the record is written back over the tombstone", await t.page.evaluate((k) => /"hash"/.test(localStorage.getItem(k) || ""), key), true);
    check("and the Forget button is the way out", await t.page.$eval("#b-forget", (e) => !!e), true);
    // 2. the key removed outright
    await other.goto(SITE + "plant.html?k=" + encodeURIComponent(key) + "&del=1", { waitUntil: "domcontentloaded" });
    await new Promise((r) => setTimeout(r, 1200));
    check("removing the key does not release this tab either", await t.page.$eval("#b-mint", (e) => e.disabled), true);
    check("and the record is written back again", await t.page.evaluate((k) => localStorage.getItem(k) !== null, key), true);
    // 3. nothing above asked the wallet for anything
    check("no wallet request in any of it", await t.page.evaluate(() => window.__WALLET_LOG.filter((l) => l.method === "eth_sendTransaction").length), 0);
    check("no page error", t.errors, []);
    await t.ctx.close();
  } finally {
    try { fs2.unlinkSync(plant); } catch (e) {}
  }
};

// A POSITIVE CONTROL for the detector above. Every other CSP assertion in this suite is negative
// -- "nothing was refused" -- and a negative assertion passes just as well when the detector is
// blind. That is not hypothetical: the detector was Chrome-worded, so a BROWSER=firefox run could
// not have failed it, which defeats the point of having a second engine at all. This case alters
// one byte inside the inline script so the hash in the page's own policy no longer matches it, and
// asserts that the browser says so and that the page does not run. If this case passes and
// cases.load's "nothing was refused by the policy" also passes, that second result means something.
cases.csp = async function (browser) {
  const fs2 = require("fs");
  const served = path.join(RIG, "www", "index.html");                 // what up.sh built and serves
  const src = fs2.readFileSync(served, "utf8");
  const broken = src.replace("var MAX = 100", "var MAX = 100 ");      // one byte, inside the hashed script
  check("the page was altered for the control", broken !== src, true);
  const file = path.join(RIG, "www", "tampered.html");                // the rig's www/ is gitignored
  fs2.writeFileSync(file, broken);
  try {
    const t = await open(browser, { account: "0x976EA74026E726554dB657fA54763abd0C3a0aa9" }, SITE + "tampered.html");
    await new Promise((r) => setTimeout(r, 4000));
    check("the browser refused the altered script, and said so where this suite can see it", t.csp.length > 0, true);
    check("and the page did not run", await t.page.$$eval(".cell", (n) => n.length), 0);
    await t.ctx.close();
  } finally {
    try { fs2.unlinkSync(file); } catch (e) {}
  }
};

// ---------- reveal ----------
cases.reveal = async function (browser) {
  const now = await live();
  const waiting = now.total - now.revealed;
  const t = await open(browser, { account: "0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65" });
  await connectAndReady(t);
  if (waiting === 0) {
    check("nothing is waiting, so Reveal is off", await t.page.$eval("#b-reveal", (e) => e.disabled), true);
    await t.ctx.close();
    return;
  }
  check("Reveal names what is waiting", await text(t.page, "#b-reveal"), "Reveal " + waiting + " waiting token" + (waiting === 1 ? "" : "s"));
  await t.page.click("#b-reveal");
  await waitFor(t.page, () => /Revealed|No token could be revealed|revealed nothing|Too soon/.test(document.getElementById("s-reveal").textContent), 120000, "the reveal's result");
  const said = await text(t.page, "#s-reveal");
  check("the reveal is reported", /Revealed \d+ token/.test(said) || /Too soon/.test(said), true);
  if (/Revealed/.test(said)) {
    check("and it says the other mosaics may change", /other mosaics on this page may change/.test(said), true);
    const after = await live();
    for (let i = 0; i < 120 && (await text(t.page, "#f-revealed")) !== String(after.revealed); i++) await new Promise((r) => setTimeout(r, 500));
    check("the page caught up with the chain", await text(t.page, "#f-revealed"), String(after.revealed));
    check("every revealed token is drawn again", (await artCount(t.page)) >= after.revealed - 2, true);
  }
  check("no page error", t.errors, []);
  await t.ctx.close();
};

// ---------- the page refuses to run inside another page ----------
cases.frame = async function (browser) {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await page.setContent('<iframe src="' + SITE + '" width="600" height="400"></iframe>');
  await page.waitForTimeout(3000);
  const frame = page.frames().find((f) => f.url().indexOf(SITE) === 0 || f.url() === SITE.replace(/\/$/, ""));
  check("the framed page is there to test", frame !== undefined, true);   // no frame means the case proved nothing
  if (frame === undefined) { await ctx.close(); return; }
  const body = await frame.evaluate(() => document.body.textContent);
  check("framed, the page refuses to run", /does not run inside another page/.test(body), true);
  check("framed, no mosaic is drawn", await frame.evaluate(() => document.querySelectorAll(".cell img").length), 0);
  check("framed, nothing was asked of any node", Object.values(await (await fetch(NODES + "/counts")).json()).reduce((a, b) => a + b, 0), 0);
  await ctx.close();
};

(async function () {
  const engine = ENGINE ? playwright[ENGINE] : playwright.chromium;
  if (!engine) throw new Error(`BROWSER=${ENGINE} is not a playwright engine: chromium, firefox or webkit`);
  // Playwright's own download of an engine is used when one is named; the container's Chrome
  // otherwise, which is the only browser it has.
  const browser = await engine.launch(ENGINE ? {} : { executablePath: "/usr/bin/google-chrome", args: ["--no-sandbox"] });
  console.log("browser: " + (ENGINE || "chrome") + " " + browser.version());
  try {
    const heaviest = ["verify"];                              // up to 11.9 million gas a read, which has run the rig's chain out of memory
    const order = Object.keys(cases).filter((n) => heaviest.indexOf(n) === -1).concat(heaviest);
    for (const name of order) {
      if (only && only !== name) continue;
      console.log("\n== " + name);
      await control({ reset: true }).catch(() => {});
      try { await cases[name](browser); } catch (e) { fail.push(name + ": " + (e && e.message)); console.log("   FAIL " + name + ": " + (e && e.message)); }
      try { const c = await (await fetch(NODES + "/counts")).json(); console.log("   (requests per node: " + Object.values(c).join(", ") + ")"); } catch (e) {}
    }
  } finally { await browser.close(); }
  // A suite that ran almost nothing must not report success: with every case run, the number of
  // checks executed is itself an assertion.
  if (!only && pass + fail.length < MIN_CHECKS) {
    fail.push(`the suite executed ${pass + fail.length} checks, fewer than the ${MIN_CHECKS} it is meant to: something stood down silently`);
  }
  console.log(`\n${pass} passed, ${fail.length} failed`);
  if (fail.length) { console.log("\n" + fail.join("\n")); process.exit(1); }
})();
