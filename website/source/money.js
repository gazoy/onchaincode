// Byzantine — the money path: what a mint's outcome is, and the record that survives a reload.
//
// Carried over from Federation's page, where this logic was audited in three stages by five
// auditors and corrected (website/reports in that project; the rules are repeated in
// SECURITY.md here). Byzantine's differences: the price is passed in as the page's constant
// instead of being fixed here, and the minted token ids run from FOUNDERS + 1 to MAX.
//
// The rules this file exists to keep:
//  - A tab that has asked the wallet for a mint keeps that mint's record in memory and stays
//    locked until the mint is confirmed, has failed, or is forgotten IN THAT TAB. Nothing
//    another page writes to, or removes from, storage can replace or clear it.
//  - Every other tab takes its lock from storage, and only one tab of the browser at a time
//    may be between its Mint click and its wallet's answer (the lock in env.lock).
//  - The record is written BEFORE the wallet is asked, and the store is read before it is
//    written, so a mint already on record is never written over. If the store cannot be read
//    or written, the wallet is NOT asked: without a record there is no protection to give.
//  - Only the wallet's code 4001 ever means "nothing was sent".
//  - ONLY THIS DOCUMENT'S OWN WALLET, on mainnet before and after the read, may retire a
//    record. Which record this document asked the wallet for, only its own memory can attest:
//    env.mine, in sessionStorage, keeps the record's fields across a reload of the same tab, but
//    sessionStorage is scoped to the TAB and not to the document, so a page of the origin that
//    the tab navigates to can read AND write it, and the record's id is in plain text in
//    localStorage besides. So after a reload env.mine may retire a record on one verdict only --
//    the wallet confirming a MINT to this very account, which is the good news the visitor came
//    back for. A failure is never retired on its word: "the payment was not taken" is the
//    sentence a planted record exists to produce, and it costs one press to clear instead.
//    Two public nodes agreeing, or an honest wallet answering about a hash this tab did not
//    receive, are REPORTED as what they are and retire nothing. Both the watch loop and the
//    Forget button are bound by this.
//  - A hash is never adopted from storage into a record already in memory. It enters a record
//    only as this tab's own wallet returned it.
//  - A record is retired by a tombstone under the same key, never by a disappearance: a key
//    that has simply gone is written back, and so is one a tombstone has replaced. A tombstone
//    NEVER retires a record THIS TAB authored -- writing four fields is no harder for a hostile
//    page of the origin than removing the key was -- so that tab's only ways out are its own
//    wallet and its own Forget. A tab that merely adopted the record is still released by the
//    tab that resolved it, and is then told that the note has gone, never an outcome.
//  - A watch loop belongs to the record it started with, and never ends by enabling Mint.
//
// The page's inline copy must be these exact bytes (website/test/t_inline.js).
var MONEY = (function () {
  "use strict";
  var TRANSFER = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
  var ZERO32 = "0x" + "0".repeat(64), MINT = "0x1249c58b", MAX = 100, FOUNDERS = 20;
  function isHash(x) { return typeof x === "string" && /^0x[0-9a-fA-F]{64}$/.test(x); }
  function isAddr(x) { return typeof x === "string" && /^0x[0-9a-fA-F]{40}$/.test(x); }
  function isMain(c) { return typeof c === "string" ? /^(0x0*1|1)$/i.test(c) : typeof c === "number" ? c === 1 : typeof c === "bigint" ? c === 1n : false; }
  function statusOf(s) { if (s === 1 || (typeof s === "string" && /^0x0*1$/i.test(s))) return "ok"; if (s === 0 || (typeof s === "string" && /^0x0+$/i.test(s))) return "bad"; return "odd"; }
  // A price in ETH, exactly, from the wei. Never through a float: 0.0025 ETH must not print as
  // "0.003 ETH", and one wei must not print as "0 ETH". Every price the page shows comes from here.
  function ethText(wei) {
    var w = BigInt(wei), neg = w < 0n; if (neg) w = -w;
    var whole = (w / 1000000000000000000n).toString(), frac = (w % 1000000000000000000n).toString().padStart(18, "0").replace(/0+$/, "");
    return (neg ? "-" : "") + whole + (frac ? "." + frac : "") + " ETH";
  }
  // One source's view of one transaction. k: "minted" {id, block} | "failed" {block} | "none" (no receipt yet) | "odd" (anything else).
  function judge(r, hash, account, addr) {
    try {
      if (r === null || r === undefined) return { k: "none" };
      if (typeof r !== "object" || !isHash(r.transactionHash) || r.transactionHash.toLowerCase() !== hash.toLowerCase()) return { k: "odd" };
      if (typeof r.blockNumber !== "string" || !/^0x[0-9a-fA-F]{1,16}$/.test(r.blockNumber)) return { k: "odd" };
      var st = statusOf(r.status), block = r.blockNumber.toLowerCase().replace(/^0x0+(?=.)/, "0x");
      if (st === "bad") return isAddr(r.from) && r.from.toLowerCase() === account.toLowerCase() && isAddr(r.to) && r.to.toLowerCase() === addr.toLowerCase() ? { k: "failed", block: block } : { k: "odd" };   // a failure counts only for a transaction from this account to this contract
      if (st !== "ok" || !Array.isArray(r.logs)) return { k: "odd" };
      var ids = [];
      for (var i = 0; i < r.logs.length; i++) {
        var l = r.logs[i];
        if (!l || typeof l !== "object" || !isAddr(l.address) || l.address.toLowerCase() !== addr.toLowerCase()) continue;
        var t = l.topics; if (!Array.isArray(t) || t.length !== 4 || !t.every(isHash)) continue;
        if (t[0].toLowerCase() !== TRANSFER || t[1].toLowerCase() !== ZERO32) continue;                       // a mint: from the zero address
        if (t[2].toLowerCase() !== "0x" + "0".repeat(24) + account.slice(2).toLowerCase()) continue;          // to the SENDING account
        var id = BigInt(t[3]); if (id <= BigInt(FOUNDERS) || id > BigInt(MAX)) return { k: "odd" };
        ids.push(Number(id));
      }
      return ids.length === 1 ? { k: "minted", id: ids[0], block: block } : { k: "odd" };
    } catch (e) { return { k: "odd" }; }
  }
  // Final decision for one round. wallet: verdict from the pinned wallet on chain 1, or null. nodes: verdicts from DIFFERENT public nodes.
  function decide(wallet, nodes) {
    if (wallet && (wallet.k === "minted" || wallet.k === "failed")) return wallet;
    var seen = {};
    for (var i = 0; i < nodes.length; i++) {
      var v = nodes[i]; if (!v || (v.k !== "minted" && v.k !== "failed")) continue;
      var key = v.k + ":" + (v.id || "") + ":" + v.block; seen[key] = (seen[key] || 0) + 1;
      if (seen[key] >= 2) return v;
    }
    return { k: "unknown" };
  }
  // The pending-mint record. Stored as JSON under ONE key. Anything that is not exactly this shape is discarded.
  function validRecord(text) {
    try {
      if (typeof text !== "string" || text.length > 400) return null;
      var o = JSON.parse(text); if (!o || typeof o !== "object" || Array.isArray(o)) return null;
      var keys = Object.keys(o).sort().join(","); if (keys !== "account,at,hash,n,total,v") return null;
      if (o.v !== 1 || typeof o.n !== "string" || !/^[0-9a-f]{16}$/.test(o.n)) return null;
      if (!isAddr(o.account) || o.account !== o.account.toLowerCase()) return null;
      if (o.hash !== null && (!isHash(o.hash) || o.hash !== o.hash.toLowerCase())) return null;
      if (!Number.isInteger(o.at) || o.at < 1750000000000) return null;
      if (!Number.isInteger(o.total) || o.total < FOUNDERS || o.total >= MAX) return null;
      return { v: 1, n: o.n, account: o.account, hash: o.hash, at: o.at, total: o.total };
    } catch (e) { return null; }
  }
  // What a retired record leaves behind, under the same key. validRecord REJECTS this shape (the
  // key list differs), so mint()'s look at the store reads a tombstone as "nothing on record" and
  // the next mint writes over it. That is load-bearing: t_money asserts it.
  function validTomb(text) {
    try {
      if (typeof text !== "string" || text.length > 400) return null;
      var o = JSON.parse(text); if (!o || typeof o !== "object" || Array.isArray(o)) return null;
      if (Object.keys(o).sort().join(",") !== "at,done,n,v") return null;
      if (o.v !== 1 || typeof o.n !== "string" || !/^[0-9a-f]{16}$/.test(o.n)) return null;
      if (o.done !== "minted" && o.done !== "failed" && o.done !== "dismissed") return null;
      if (!Number.isInteger(o.at) || o.at < 1750000000000) return null;
      return { v: 1, n: o.n, done: o.done, at: o.at };
    } catch (e) { return null; }
  }
  var TOMB_LIFE = 7 * 24 * 3600 * 1000;
  // env: { addr, price (BigInt, the page's constant), provider() -> pinned provider or null,
  //        account() -> lowercased pinned account or null,
  //        readState() -> {total, revealed, price} BigInts agreed by two nodes at one block (throws if not verifiable),
  //        nodeReceipts(hash) -> array of raw receipts, one per public node that answered (null allowed),
  //        ownedSince(total, account) -> ids > total now owned by account (agreed by two nodes) or [],
  //        store: {get(), set(text) -> bool, del()}, lock() -> release function or null, ui: {show(kind, rec, extra)},
  //        mine: {get() -> the record id this TAB asked the wallet for, or null, set(n), clear()} (sessionStorage),
  //        now(), random16(), sleep(ms), withTimeout(promise, ms) }
  function createFlow(env) {
    var S = { busy: false, rec: null, running: false, nullRounds: 0, claim: null, done: {} };
    function persist() { try { return env.store.set(JSON.stringify(S.rec)) !== false; } catch (e) { return false; } }
    // Is this record one THIS TAB asked the wallet for? The claim is in sessionStorage, which
    // survives a reload of this tab and which no other page of the origin can read or write;
    // S.claim is the same answer in memory, for a browser that refuses sessionStorage.
    //
    // The claim is the WHOLE record, not its id: the id is written in plain text inside the
    // record in localStorage, so a page of the origin can copy it. Only something this tab put
    // in sessionStorage can prove authorship, and the record's own fields are what identify it,
    // the hash above all -- a record carrying this tab's id and a hash it never received is
    // somebody else's note, and is treated as one.
    function mark(rec) { return rec ? [rec.v, rec.n, rec.account, rec.hash || "", rec.at, rec.total].join("|") : ""; }
    // Did THIS DOCUMENT ask the wallet for this record? Only its own memory can answer that, and
    // only this answer may retire anything. sessionStorage is scoped to the TAB, not to the
    // document, so a page of the origin that the tab navigates to can read and write env.mine:
    // it is a convenience for wording after a reload, never proof. A reload therefore ends in a
    // verdict the visitor is told and retires themselves, which costs one press and closes the
    // whole family of planted-record routes.
    function sent(rec) { return !!rec && S.claim === mark(rec); }
    function authored(rec) {
      if (!rec) return false;
      if (sent(rec)) return true;
      try { return !!env.mine && env.mine.get() === mark(rec); } catch (e) { return false; }
    }
    function claim(rec) { S.claim = mark(rec); try { if (env.mine) env.mine.set(S.claim); } catch (e) {} }   // called again whenever the record changes
    function unclaim(rec) { if (S.claim === mark(rec)) S.claim = null; try { if (env.mine && env.mine.get() === mark(rec)) env.mine.clear(); } catch (e) {} }
    // A record is retired by a tombstone, never by a disappearance. If another record is on disk
    // by now, this tab stays locked on that one instead.
    function retire(rec, done) {
      try {
        var t = env.store.get(), cur = t === null || t === undefined ? null : validRecord(t);
        if (cur && cur.n !== rec.n) { S.rec = cur; S.nullRounds = 0; S.owned = []; unclaim(rec); watch(); return false; }   // another tab's mint is on record: this tab stays locked on it
        if (env.store.set(JSON.stringify({ v: 1, n: rec.n, done: done, at: env.now() })) === false) {
          env.store.del();                                                                  // no tombstone: retire by deletion, which is what this did before tombstones
          var after = env.store.get();
          if (after !== null && after !== undefined && validRecord(after)) return false;     // the record is STILL there: keep holding it rather than pretend
        }
      } catch (e) { return false; }
      S.rec = null; S.nullRounds = 0; S.owned = []; unclaim(rec);                           // cleared only once the tombstone is really written
      S.done[rec.n] = true;                                                                 // this document settled that mint on its own wallet's word
      return true;
    }
    function canMint() { return !S.busy && !S.rec && !!env.provider() && !!env.account(); }
    function load() {                                     // call once at start, and from the "storage" event
      if (S.busy) return;
      var txt = null, readable = true;
      try { txt = env.store.get(); } catch (e) { readable = false; }
      if (!readable) return;                              // nothing can be concluded from a store that will not answer
      var rec = txt === null || txt === undefined ? null : validRecord(txt);
      var tomb = rec || txt === null || txt === undefined ? null : validTomb(txt);
      if (txt !== null && txt !== undefined && !rec && !tomb) { try { env.store.del(); } catch (e) {} }   // junk
      if (tomb) {
        // A tombstone is four fields, and the only one an attacker must guess is the id, which is
        // written inside the record they are already reading. So it releases NOTHING: a tab that
        // is holding a record keeps it, whether it sent the mint or adopted it, until its own
        // wallet settles it or the visitor presses Forget in that tab -- which is what rule 1
        // says, and what the Forget dialog is for. All a tombstone does is stop a FRESH load from
        // taking up a mint that has already been resolved.
        if (S.rec) persist();                             // a tombstone releases nothing AND destroys nothing: the record every later load depends on goes back
        else if (env.now() - tomb.at > TOMB_LIFE) { try { env.store.del(); } catch (e) {} }
        return;
      }
      if (!rec) { if (S.rec) persist(); return; }          // the key has simply gone: write it back, never clear on a disappearance
      if (S.rec && S.rec.n === rec.n) return;             // the record this tab already watches. A hash is NEVER adopted from storage: it enters a record only as this tab's own wallet returned it, which is what closes the planted-hash route
      if (S.done[rec.n]) return;                          // this document retired that mint on its own wallet's word: a tab still watching writing the record back is not news, and must not take the outcome off the screen
      if (S.rec && S.running && authored(S.rec)) return;  // this tab's own mint: nothing another page stores can replace it
      S.rec = rec; S.nullRounds = 0; S.owned = [];
      env.ui.show("unknown", rec, { why: sent(rec) ? "reload" : "foreign", mine: authored(rec) });
      watch();
    }
    async function walletVerdict(rec) {
      var p = env.provider(); if (!p) return null;
      try {
        if (!isMain(await env.withTimeout(p.request({ method: "eth_chainId" }), 8000))) return null;
        var r = await env.withTimeout(p.request({ method: "eth_getTransactionReceipt", params: [rec.hash] }), 15000);
        if (!isMain(await env.withTimeout(p.request({ method: "eth_chainId" }), 8000))) return null;        // still mainnet AFTER the read
        return judge(r, rec.hash, rec.account, env.addr);
      } catch (e) { return null; }
    }
    // Every verdict carries where it came from. Only src "wallet" on a record this tab authored
    // may retire anything; watch() and dismiss() both check it.
    async function round(rec, force) {
      if (!rec.hash) {                                    // nothing to look up: stays UNKNOWN; add what the chain shows
        var owned = []; try { owned = await env.ownedSince(rec.total, rec.account); } catch (e) {}
        env.ui.show("unknown", rec, { why: sent(rec) ? "no-hash" : "foreign", mine: authored(rec), owned: owned }); return { k: "unknown", src: "none" };
      }
      var w = await walletVerdict(rec);
      if (w && (w.k === "minted" || w.k === "failed")) return { k: w.k, id: w.id, block: w.block, src: "wallet" };
      S.nullRounds = w && w.k === "none" ? S.nullRounds + 1 : 0;
      if (!force && w && w.k === "none" && S.nullRounds < 5) return { k: "unknown", src: "wallet" };   // wallet answers but has no receipt yet: do not tell public nodes the hash for the first ~minute
      var raw = []; try { raw = await env.nodeReceipts(rec.hash); } catch (e) {}
      var d = decide(null, raw.map(function (r) { return judge(r, rec.hash, rec.account, env.addr); }));
      if (d.k === "unknown" && env.now() - rec.at > 60000) { try { S.owned = await env.ownedSince(rec.total, rec.account); } catch (e) {} }   // a hint only, never an outcome
      return { k: d.k, id: d.id, block: d.block, src: d.k === "unknown" ? "none" : "nodes" };
    }
    async function watch() {                              // runs until decided or dismissed; never "times out" into an enabled Mint button
      if (S.running) { S.again = true; return; }           // the loop that is ending starts a new one for the current record
      S.running = true;
      try {
        for (var i = 0; S.rec && (env.maxRounds === undefined || i < env.maxRounds); i++) {
          var rec = S.rec, v = await round(rec);
          if (S.rec !== rec) break;                       // dismissed meanwhile
          if (v.k === "minted" || v.k === "failed") {
            if (v.src === "wallet" && (sent(rec) || (authored(rec) && v.k === "minted"))) { var gone = retire(rec, v.k); env.ui.show(v.k, rec, { k: v.k, id: v.id, block: v.block, kept: !gone }); break; }
            env.ui.show("other-verdict", rec, { k: v.k, id: v.id, src: v.src, mine: authored(rec) });   // reported, never believed: the record stays and Mint stays off
          } else if (rec.hash) env.ui.show("unknown", rec, { why: !sent(rec) ? "foreign" : i > 150 ? "long" : "waiting", mine: authored(rec), owned: S.owned || [] });
          await env.sleep(i < 30 ? 4000 : 15000);
          if (S.rec !== rec) break;                       // dismissed during the sleep: a later record gets its own loop
        }
      } finally { S.running = false; if (S.again) { S.again = false; if (S.rec) watch(); } }
    }
    async function mint() {
      if (S.busy || S.rec) return "blocked";
      var p = env.provider(), acct = env.account();       // locals only from here on
      if (!p || !acct) return "no-wallet";
      S.busy = true; env.ui.show("checking");
      var release = null;
      try {
        var got = null, readable = true;                   // the store must answer BEFORE the wallet is asked: without a record there is no protection to give
        try { got = env.store.get(); } catch (e) { readable = false; }
        if (!readable) { env.ui.show("no-store"); return "no-store"; }
        try { release = env.lock ? await env.lock() : function () {}; } catch (e) { release = function () {}; }
        if (!release) { env.ui.show("other-tab"); return "blocked"; }   // another tab is between its Mint click and its wallet's answer
        var st; try { st = await env.readState(); } catch (e) { env.ui.show("unverified"); return "unverified"; }
        if (st.price !== env.price || st.total < BigInt(FOUNDERS) || st.total > BigInt(MAX) || st.revealed > st.total) { env.ui.show("unverified"); return "unverified"; }
        if (st.total >= BigInt(MAX)) { env.ui.show("soldout"); return "soldout"; }
        if (st.revealed < BigInt(FOUNDERS)) { env.ui.show("closed"); return "closed"; }
        var c, a;
        try { c = await env.withTimeout(p.request({ method: "eth_chainId" }), 8000); a = await env.withTimeout(p.request({ method: "eth_accounts" }), 8000); } catch (e) { env.ui.show("wallet-unready"); return "wallet-unready"; }
        if (!isMain(c)) { env.ui.show("wrong-chain"); return "wrong-chain"; }
        if (!Array.isArray(a) || !isAddr(a[0]) || a[0].toLowerCase() !== acct) { env.ui.show("account-changed"); return "account-changed"; }
        var prior = null, stillReadable = true;
        try { prior = validRecord(env.store.get()); } catch (e) { stillReadable = false; }
        if (!stillReadable) { env.ui.show("no-store"); return "no-store"; }
        if (prior && S.done[prior.n]) prior = null;        // a record this document itself settled: minting again is the visitor's own choice, not a mint already in flight
        if (prior) { S.rec = prior; S.nullRounds = 0; S.owned = []; env.ui.show("unknown", prior, { why: sent(prior) ? "reload" : "foreign", mine: authored(prior) }); watch(); return "blocked"; }   // a mint is already on record: never write over it
        var mine = { v: 1, n: env.random16(), account: acct, hash: null, at: env.now(), total: Number(st.total) };
        if (!validRecord(JSON.stringify(mine))) {          // the record is checked BEFORE the wallet is asked: a device whose clock is wrong would not get it back
          env.ui.show(env.now() < 1750000000000 ? "clock" : "no-store"); return "no-store";
        }
        S.rec = mine; claim(mine); S.owned = []; S.nullRounds = 0;
        if (!persist()) {                                  // the intent could not be put on disk: the wallet is NOT asked
          S.rec = null; unclaim(mine); env.ui.show("no-store"); return "no-store";
        }
        await env.sleep(50);                               // two tabs: a moment later the stored record must still be this one
        var back = null; try { back = validRecord(env.store.get()); } catch (e) {}
        if (!back || back.n !== mine.n) {
          S.rec = back; S.owned = []; unclaim(mine);
          if (back) { env.ui.show("unknown", back, { why: sent(back) ? "reload" : "foreign", mine: authored(back) }); watch(); } else { S.rec = mine; claim(mine); persist(); env.ui.show("unknown", mine, { why: "not-asked" }); watch(); }
          return "blocked";
        }
        env.ui.show("approve", mine, { saved: true });
        var hash;
        try { hash = await p.request({ method: "eth_sendTransaction", params: [{ from: acct, to: env.addr, value: "0x" + env.price.toString(16), data: MINT }] }); }
        catch (e) {
          S.rec = mine;
          if (e && e.code === 4001) { retire(mine, "dismissed"); env.ui.show("declined"); return "declined"; }   // the ONLY "not sent"
          env.ui.show("unknown", mine, { why: "wallet-error" }); watch(); return "unknown";
        }
        S.rec = mine;                                     // the wallet was asked for THIS mint: it is the record, whatever happened meanwhile
        if (!isHash(hash)) { env.ui.show("unknown", mine, { why: "no-hash" }); watch(); return "unknown"; }
        mine.hash = hash.toLowerCase(); claim(mine); persist(); env.ui.show("sent", mine); watch(); return "sent";   // the claim covers the hash THIS TAB was given
      } finally { if (release) release(); S.busy = false; if (!S.rec) load(); }   // take up what another tab stored while this one was busy
    }
    async function dismiss() {                            // the page asks in a dialog before calling this; one more look first
      var rec = S.rec; if (!rec || S.busy) return;        // never while the wallet is being asked
      var v = { k: "unknown", src: "none" };
      if (rec.hash) { try { v = await round(rec, true); } catch (e) {} }
      if (S.rec !== rec) return;
      var settled = v.k === "minted" || v.k === "failed";
      var wasSent = sent(rec), wasMine = authored(rec);     // read before retiring: retiring gives up the claim
      var gone = retire(rec, settled ? v.k : "dismissed");
      if (settled && v.src === "wallet" && (wasSent || (wasMine && v.k === "minted"))) env.ui.show(v.k, rec, { k: v.k, id: v.id, block: v.block, kept: !gone });
      else if (settled) env.ui.show("other-verdict", rec, { k: v.k, id: v.id, src: v.src, mine: wasMine, forgotten: gone, kept: !gone });
      else env.ui.show("dismissed", rec, { kept: !gone });
    }
    function reopen(rec) {                                // a confirmed mint whose block was later replaced: watch it again
      if (S.rec || S.busy) return false;
      S.rec = rec; claim(rec); S.nullRounds = 0; S.owned = []; persist();
      env.ui.show("unknown", rec, { why: "reorg" }); watch(); return true;
    }
    return { mint: mint, load: load, dismiss: dismiss, reopen: reopen, canMint: canMint, state: S };
  }
  return { isHash: isHash, isAddr: isAddr, isMain: isMain, statusOf: statusOf, ethText: ethText, judge: judge, decide: decide, validRecord: validRecord, validTomb: validTomb, createFlow: createFlow, TRANSFER: TRANSFER, MINT: MINT, MAX: MAX, FOUNDERS: FOUNDERS };
})();
if (typeof module !== "undefined" && module.exports) module.exports = MONEY;
