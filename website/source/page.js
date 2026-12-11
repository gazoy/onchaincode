(function () {
  "use strict";
  // ---- What this page talks to. Nothing in the address bar can change any of it. ----
  var ADDR = "0x0000000000000000000000000000000000000000";   // the deployed collection; set at deployment
  var PRICE = null;                                          // the mint price in wei, as a BigInt; set at deployment
  var CANONICAL = "";                                        // this page's own address, once it is hosted
  var EXPLORER = "https://etherscan.io";
  // The published weights: their SHA-256 is fixed in the contract's code, and the page refuses
  // to draw anything from bytes that do not hash to it.
  var WEIGHTS_SHA256 = "0x5bd2e17cdecaa0dd823ecc110d891d41746f8d8f49b1f61909e2c4606c3592fb";
  // Public nodes, used only for READING. An answer counts only when two of them agree -- which is
  // worth nothing unless they are SEPARATE operators. These passed scripts/check-endpoints.js from
  // a real network: a keyless read on mainnet, the cross-origin request, eth_call itself,
  // eth_getStorageAt at a pinned block, and the 13,421,772-gas allowance one tokenURI read takes.
  // Two candidates gave themselves away as something else: dRPC's own documentation calls it a
  // gateway to third-party partners, and Blast refused a read in Alchemy's words.
  //
  // What is known about these, which is not the same as all being independent:
  //   publicnode.com   Allnodes. States that it runs its own nodes in three regions, and refuses
  //                    an archive read in its own words, on its own domain.
  //   mevblocker.io    An MEV-protection relay, built by CoW Protocol, Agnostic Relay and Beaver
  //                    Build and since acquired by Special Mechanisms Group. Whose nodes serve its
  //                    reads is not documented, but it refuses in words of its own: not Alchemy's
  //                    compute units, not Infura's project id, not Allnodes', not Nodies'.
  //   blxrbdn.com      bloXroute Labs, which has run its own bare-metal relay nodes on Ethereum
  //                    since 2018: a fixed, named operator. The slowest of the four at about
  //                    3.0s against 1.0s, which is the price of that.
  //   blockrazor.xyz   BlockRazor's own transaction infrastructure. Its node is PRUNED -- it
  //                    answers "pruned history unavailable" for old state -- so a read pinned to a
  //                    block older than its window is refused. The page re-pins every 45 seconds
  //                    while it is visible, so that window is rarely reached. When it is, the
  //                    refusal is an ANSWER (see ask() below): it never counts towards agreement,
  //                    and it never takes the endpoint out of the rotation, so the other three
  //                    carry the read and the only cost is one wasted request each time. The sick
  //                    list is for silence and malformed answers, not for refusals.
  // Provoked, all four refuse in words of their own, and none in another's: Allnodes names its own
  // domain, MEV Blocker gives a bare range error, bloXroute says "method not available",
  // BlockRazor speaks of pruned history. Not proof of four companies, but no sign of fewer, and
  // all four are now OPERATORS rather than gateways. eth-pokt.nodies.app was here and was removed
  // for that reason: a POKT gateway picks a third-party node runner per request, so the party
  // answering is not fixed and cannot be established from outside -- the same property dRPC was
  // rejected for, and one --whose cannot see past, because it reports the gateway's own front end
  // and never the node behind it. "Two different operators agreed" has to mean something.
  //
  // The cost of that choice: three of the four -- MEV Blocker, bloXroute and BlockRazor -- are in
  // the business of SENDING transactions, where serving reads is a courtesy that can be withdrawn.
  // Flashbots Protect refuses eth_call as "not whitelisted", and MeowRPC -- which was here until
  // it was asked directly -- had quietly stopped serving it while answering everything else. That
  // risk is detectable and recoverable: scripts/check-endpoints.js catches it and the fix is to
  // swap an endpoint. A gateway's identity problem is neither. Re-run the check before each
  // release, not only when something breaks.
  // `node scripts/check-endpoints.js --whose` provokes each endpoint and prints the words it
  // refuses in, which is the only signal an outsider gets about who is really behind it.
  var RPCS = [
    "https://ethereum-rpc.publicnode.com",
    "https://rpc.mevblocker.io",
    "https://eth.rpc.blxrbdn.com",
    "https://eth.blockrazor.xyz"
  ];
  var MAX = 100, FOUNDERS = 20, CLIENTS = 100;
  var SEL = {
    totalSupply: "0x18160ddd", revealed: "0x51830227", price: "0xa035b1fe", ownerOf: "0x6352211e",
    seedOf: "0x82829f74", anchorOf: "0x01f0c3d4", clientOf: "0x50e3ccc0", verdicts: "0x81fa0f24",
    weightStore: "0xb6d9019a", weightsHash: "0x5cdc62c9", tokenURI: "0xc87b56dd",
    reveal: "0xa475b5dd"
  };
  var T_REVEALED = "0x7d69e344e8948ee2d0ae2411f140ed9d811e9281db0368d2f77a802d9d8346f5";
  var T_REANCHORED = "0x884389e32d25fd4cea4467b96c30a64f13132d188a1572a24ee4235ac80d50ba";
  var URI_GAS = "0xcccccc";   // 13,421,772: the gas tokenURI needs in the dearest state

  if (window.top !== window.self) {
    document.body.textContent = "For your safety this page does not run inside another page. Open " + (CANONICAL || "its own address") + " directly.";
    return;
  }
  // Said in the HTML, removed here: a page whose script never runs (a changed byte, a
  // policy that refuses it) then says so instead of looking like one that has not finished.
  try { var dead = document.getElementById("dead"); if (dead) dead.remove(); } catch (e) {}
  var $ = function (id) { return document.getElementById(id); };
  if (typeof BigInt !== "function" || typeof fetch !== "function" || typeof AbortController !== "function" ||
      !window.HTMLDialogElement || !window.crypto || !window.crypto.getRandomValues || !window.crypto.subtle) {
    $("s-config").textContent = "This browser is too old to read Ethereum safely. Please open this page in a current browser.";
    $("s-config").className = "status warn";
    return;
  }
  var configured = /^0x[0-9a-fA-F]{40}$/.test(ADDR) && !/^0x0+$/.test(ADDR) && typeof PRICE === "bigint";
  if (!configured) {
    $("s-config").textContent = "This page has not been pointed at a deployed collection yet, so it reads nothing and cannot mint. The contract address and the price are set when the collection is deployed.";
    $("s-config").className = "status warn";
  }

  var isMain = MONEY.isMain, isHash = MONEY.isHash, isAddr = MONEY.isAddr;
  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  function withTimeout(promise, ms) {
    return new Promise(function (res, rej) {
      var t = setTimeout(function () { rej(new Error("timeout")); }, ms);
      Promise.resolve(promise).then(function (v) { clearTimeout(t); res(v); }, function (e) { clearTimeout(t); rej(e); });
    });
  }
  function word(n) { return BigInt(n).toString(16).padStart(64, "0"); }
  function plural(n, w) { return n + " " + w + (Number(n) === 1 ? "" : "s"); }
  var ethText = MONEY.ethText;                           // a price in ETH exactly, from the wei, never through a float
  function clock() { var d = new Date(); return String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0"); }
  function setText(el, text) { if (el.textContent !== text) el.textContent = text; }
  function el(tag, text, cls) { var e = document.createElement(tag); if (text) e.textContent = text; if (cls) e.className = cls; return e; }
  function bytesOf(hex) {
    var a = new Uint8Array((hex.length - 2) / 2);
    for (var i = 0; i < a.length; i++) a[i] = parseInt(hex.substr(2 + i * 2, 2), 16);
    return a;
  }
  function hexOf(bytes) {
    var s = "0x";
    for (var i = 0; i < bytes.length; i++) s += bytes[i].toString(16).padStart(2, "0");
    return s;
  }
  async function sha256(bytes) { return hexOf(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))); }
  function b64(s) { return btoa(s); }

  // ---------- reading the chain ----------
  function shapeOk(method, r) {
    if (method === "eth_call") return typeof r === "string" && /^0x([0-9a-f]{64})+$/i.test(r);
    if (method === "eth_getCode") return typeof r === "string" && /^0x([0-9a-f]{2})*$/i.test(r);
    if (method === "eth_getStorageAt") return typeof r === "string" && /^0x[0-9a-f]{64}$/i.test(r);
    if (method === "eth_blockNumber") return typeof r === "string" && /^0x[0-9a-f]{1,12}$/i.test(r);
    if (method === "eth_getTransactionReceipt") return r === null || (typeof r === "object" && !Array.isArray(r));
    return false;
  }
  async function ask(url, method, params, ms) {
    var ctl = new AbortController(), timer = setTimeout(function () { ctl.abort(); }, ms || 8000);
    try {
      var res = await fetch(url, {
        method: "POST", headers: { "content-type": "application/json" }, signal: ctl.signal,
        credentials: "omit", cache: "no-store", referrerPolicy: "no-referrer",
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: method, params: params })
      });
      if (!res.ok) throw new Error("node");
      var j = await res.json();
      // A node that answers with a JSON-RPC error has answered: the call reverted, or it does not
      // serve that method. That is not a sick node, and must not take it out of the rotation.
      if (j && typeof j === "object" && !Array.isArray(j) && j.error) { var ans = new Error("rpc error"); ans.answered = true; throw ans; }
      if (!j || typeof j !== "object" || Array.isArray(j) || !("result" in j) || !shapeOk(method, j.result)) throw new Error("node");
      return j.result;
    } finally { clearTimeout(timer); }
  }
  var rot = 0, sick = {};
  // A node that fails or does not answer is left alone for a minute, so one dead or stalled
  // endpoint does not slow every read down. Never below two nodes: with fewer than two left
  // all of them are asked again, because an answer still needs two of them to agree.
  // The minute is PER METHOD: an endpoint that serves everything but one method should be
  // dropped for that method only, not for the whole page.
  function ill(k, method) { return method + "@" + k; }
  function order(method) {
    var now = Date.now(), live = [], all = [];
    for (var i = 0; i < RPCS.length; i++) { all.push(i); if (!(sick[ill(i, method)] > now)) live.push(i); }
    var use = live.length >= 2 ? live : all;
    var start = rot++ % use.length, out = [];
    for (var k = 0; k < use.length; k++) out.push(use[(start + k) % use.length]);
    return out;
  }
  // Two DIFFERENT public nodes must give the same answer. One node alone is never believed.
  // Hex digits are compared without regard to case, which cannot change a decoded value.
  async function agreed(method, params, ms) {
    var use = order(method), got = [];
    for (var i = 0; i < use.length; i += 2) {
      var pair = use.slice(i, i + 2);
      var rs = await Promise.all(pair.map(function (k) {
        return ask(RPCS[k], method, params, ms).then(
          function (r) { delete sick[ill(k, method)]; return String(r).toLowerCase(); },
          function (e) { if (!(e && e.answered)) sick[ill(k, method)] = Date.now() + 60000; return null; }
        );
      }));
      for (var k2 = 0; k2 < rs.length; k2++) {
        if (rs[k2] === null) continue;
        if (got.indexOf(rs[k2]) !== -1) return rs[k2];
        got.push(rs[k2]);
      }
    }
    throw new Error("no agreement");
  }
  // The pinned wallet as a source, only if it is on mainnet before AND after the read.
  async function walletRead(method, params) {
    var p = provider; if (!p) throw new Error("no wallet");
    if (!isMain(await withTimeout(p.request({ method: "eth_chainId" }), 8000))) throw new Error("chain");
    var r = await withTimeout(p.request({ method: method, params: params }), 15000);
    if (!isMain(await withTimeout(p.request({ method: "eth_chainId" }), 8000))) throw new Error("chain");
    if (!shapeOk(method, r)) throw new Error("shape");
    return typeof r === "string" ? r.toLowerCase() : r;
  }
  async function read(method, params) {
    try { return await agreed(method, params); } catch (e) { return walletRead(method, params); }
  }
  function one(hex) { if (typeof hex !== "string" || hex.length !== 66) throw new Error("shape"); return BigInt(hex); }
  function call(data, tag) { return [{ to: ADDR, data: data }, tag || "latest"]; }
  // A dynamic `bytes` or `string` return value: offset 0x20, then the length, then the bytes.
  function abiBytes(hex) {
    if (typeof hex !== "string" || hex.length < 2 + 128) throw new Error("shape");
    if (BigInt("0x" + hex.substr(2, 64)) !== 32n) throw new Error("shape");
    var len = Number(BigInt("0x" + hex.substr(66, 64)));
    if (!Number.isInteger(len) || len < 0 || 2 + 128 + len * 2 > hex.length) throw new Error("shape");
    return bytesOf("0x" + hex.substr(130, len * 2));
  }
  function abiText(hex) {
    var b = abiBytes(hex), s = "";
    for (var i = 0; i < b.length; i++) { if (b[i] < 32 || b[i] > 126) throw new Error("not text"); s += String.fromCharCode(b[i]); }
    return s;
  }
  // One snapshot at one block that at least two nodes have.
  async function readState() {
    var heads = (await Promise.all(RPCS.map(function (u) {
      return ask(u, "eth_blockNumber", []).then(function (h) { return BigInt(h); }, function () { return null; });
    }))).filter(function (h) { return h !== null; }).sort(function (a, b) { return a < b ? 1 : a > b ? -1 : 0; });
    var tag, viaWallet = false;
    if (heads.length >= 2) tag = "0x" + heads[1].toString(16);
    else { tag = "0x" + BigInt(await walletRead("eth_blockNumber", [])).toString(16); viaWallet = true; }
    function rd(data) { var p = call(data, tag); return viaWallet ? walletRead("eth_call", p) : read("eth_call", p); }
    var r = await Promise.all([rd(SEL.totalSupply), rd(SEL.revealed), rd(SEL.price)]);
    var st = { total: one(r[0]), revealed: one(r[1]), price: one(r[2]), tag: tag };
    if (st.total < BigInt(FOUNDERS) || st.total > BigInt(MAX) || st.revealed < 0n || st.revealed > st.total || st.price !== PRICE) throw new Error("could not be verified");
    return st;
  }
  async function nodeReceipts(hash) {
    var rs = await Promise.all(RPCS.map(function (u) {
      return ask(u, "eth_getTransactionReceipt", [hash], 12000).then(function (r) { return { r: r }; }, function () { return null; });
    }));
    return rs.filter(function (x) { return x !== null; }).map(function (x) { return x.r; });
  }
  var ownedCache = { key: "", at: 0, ids: [] };
  async function ownedSince(total, acct) {
    var key = total + ":" + acct;
    if (ownedCache.key === key && Date.now() - ownedCache.at < 60000) return ownedCache.ids;
    var st = await readState(), out = [], top = Number(st.total);
    // This is a hint for a visitor whose mint has no confirmed outcome, never an outcome itself,
    // so it is capped: twelve tokens is two dozen requests, and the tokens minted since are the
    // ones that could be theirs. Without the cap a stuck record walks the whole collection every
    // minute, which is 160 requests a minute for a hint.
    var last = Math.min(top, total + 12);                  // the twelve minted straight after their own: the ones that could be theirs
    for (var id = total + 1; id <= last; id++) {
      try {
        var o = await agreed("eth_call", call(SEL.ownerOf + word(id), st.tag));
        if (o.length === 66 && o.slice(26) === acct.slice(2)) out.push(id);
      } catch (e) {}
    }
    ownedCache = { key: key, at: Date.now(), ids: out };
    return out;
  }

  // ---------- the weights, and the drawing ----------
  var W = null, bandsCache = {}, artOk = false, artNote = "";
  try {                                                      // the port's own self-test, before anything is drawn
    var sw = [];
    for (var si = 0; si < 129; si++) { var sv = parseInt(PORT.SELF.w.substr(si * 2, 2), 16); sw.push(sv > 127 ? sv - 256 : sv); }
    var sb = PORT.bandsQuadrant(sw);
    artOk = sb.join("") === PORT.SELF.bands &&
            PORT.svg(sb, true, new Uint8Array(32), []).length === PORT.SELF.svgLen &&
            PORT.bandsQuadrant(new Array(129).fill(0)).every(function (b) { return b === PORT.SELF.flatBand; });
  } catch (e) { artOk = false; }
  if (!artOk) artNote = "This browser did not pass the drawing self-test, so no mosaics are shown here.";

  // The hundred clients' weights are the code of the weight store, a contract with no functions.
  // They are accepted only if their SHA-256 is the one the collection's own code states.
  async function loadWeights() {
    if (W || !artOk || !configured) return W;
    var storeAddr = await agreed("eth_call", call(SEL.weightStore));
    if (storeAddr.length !== 66 || !/^0x0{24}[0-9a-f]{40}$/.test(storeAddr)) throw new Error("shape");
    var pinned = await agreed("eth_call", call(SEL.weightsHash));
    if (pinned !== WEIGHTS_SHA256.toLowerCase()) throw new Error("the contract states other weights");
    var code = await agreed("eth_getCode", ["0x" + storeAddr.slice(26), "latest"], 20000);
    var all = PORT.unpackStore(code);
    if (!all) throw new Error("the weight store is not the right size");
    if (await sha256(bytesOf(code).slice(1)) !== WEIGHTS_SHA256) throw new Error("the weights do not hash to the published value");
    W = all;
    return W;
  }
  function bandsOf(client) {
    if (!bandsCache[client]) bandsCache[client] = PORT.bandsQuadrant(W[client]);
    return bandsCache[client];
  }
  async function digestsFor(seed) {
    var inputs = PORT.digestInputs(seed), out = [];
    for (var i = 0; i < inputs.length; i++) out.push(new Uint8Array(await crypto.subtle.digest("SHA-256", inputs[i])));
    return out;
  }
  async function drawToken(client, trusted, seedHex) {
    var seed = bytesOf(seedHex);
    return PORT.svg(bandsOf(client), trusted, seed, trusted ? [] : await digestsFor(seed));
  }
  function svgUrl(svg) { return "data:image/svg+xml;base64," + b64(svg); }   // shown through <img>, where nothing in it can run

  // ---------- tokens ----------
  var view = null, lastGood = "", seq = 0, G = {}, inFlight = {}, cells = [], queue = [], working = 0;
  var facts = {}, verdictBytes = null, verdictFor = null, wanted = {}, io = null;
  if ("IntersectionObserver" in window) {
    try {
      io = new IntersectionObserver(function (es) {
        var any = false;
        es.forEach(function (e) {
          if (!e.isIntersecting) return;
          var id = Number(e.target.dataset.id); io.unobserve(e.target);
          if (!wanted[id]) { wanted[id] = true; any = true; }
        });
        if (any) want();
      }, { rootMargin: "1200px" });
    } catch (e) { io = null; }
  }
  function verdictOf(id) {
    if (!verdictBytes || id > verdictBytes.length) return null;
    return verdictBytes[id - 1] === 1;
  }
  function want() {
    if (!view || !artOk) return;
    for (var id = 1; id <= Number(view.revealed); id++) {
      if (wanted[id] && !G[id] && !inFlight[id] && verdictOf(id) !== null && (clientCache[id] !== undefined || !haveClients())) { inFlight[id] = true; queue.push(id); }   // without the table, loadToken asks clientOf(id) one token at a time: slower, but the gallery still fills
    }
    paint(); pump();
  }
  function buildGrid() {
    var grid = $("grid");
    for (var id = 1; id <= MAX; id++) {
      var li = document.createElement("li");
      var b = document.createElement("button");
      b.type = "button"; b.className = "cell unminted"; b.dataset.id = String(id); b.disabled = true;
      b.appendChild(el("span", "", "tag"));
      b.appendChild(el("span", "#" + id, "n mono"));
      b.addEventListener("click", onCell);
      li.appendChild(b); grid.appendChild(li); cells[id] = b;
      setCell(id, "start");
      if (io) io.observe(b); else wanted[id] = true;
    }
  }
  function setCell(id, kind) {
    var b = cells[id], v = verdictOf(id);
    var key = kind + (kind === "art" ? ":" + G[id].length + ":" + v : "");
    if (b.dataset.k === key && (kind !== "art" || b.querySelector("img"))) return;
    b.dataset.k = key;
    var tag = b.querySelector(".tag"), img = b.querySelector("img");
    if (kind !== "art" && img) { img.remove(); img = null; }
    if (kind === "art") {
      if (!img) { img = document.createElement("img"); img.alt = ""; b.insertBefore(img, b.firstChild); }
      img.src = svgUrl(G[id]); tag.textContent = "";
      b.className = "cell" + (v === false ? " rejected" : ""); b.disabled = false;
      b.setAttribute("aria-label", "Byzantine number " + id + ", " + (v === false ? "rejected" : "trusted") + " by the rule" + (!view || view.revealed < BigInt(MAX) ? " for now" : "") + ". Open details.");
    } else if (kind === "waiting") {
      // The status words are repeated verbatim in the name rather than paraphrased, so that what a
      // voice user can see is in the name. The cell's "#36" badge cannot be: see the note on
      // label-content-name-mismatch in audit/FIXES.md.
      b.className = "cell"; b.disabled = false; tag.textContent = "minted, waiting to be revealed";
      b.setAttribute("aria-label", "Byzantine number " + id + ", " + tag.textContent + ". Open details.");
    } else if (kind === "loading") {
      b.className = "cell"; b.disabled = false; tag.textContent = artOk ? "reading…" : "not shown";
      b.setAttribute("aria-label", "Byzantine number " + id + ", revealed. Its mosaic is " + (artOk ? "still being read" : "not shown") + ". Open details.");
    } else if (kind === "start") {
      b.className = "cell unminted"; b.disabled = true; tag.textContent = "";
      b.setAttribute("aria-label", "Byzantine number " + id + ", not read yet");
    } else {
      b.className = "cell unminted"; b.disabled = true; tag.textContent = "not minted";
      b.setAttribute("aria-label", "Byzantine number " + id + ", " + tag.textContent + " yet");
    }
  }
  function pump() {
    while (working < 2 && queue.length) {
      var id = queue.shift(); working++;
      loadToken(id).then(function () { working--; paint(); pump(); });
    }
  }
  var clientCache = {}, seedCache = {};
  async function clientOf(id) {
    if (clientCache[id] === undefined) {
      var r = await agreed("eth_call", call(SEL.clientOf + word(id)));
      var n = Number(one(r));
      if (!Number.isInteger(n) || n < 0 || n >= CLIENTS) throw new Error("shape");
      clientCache[id] = n;
    }
    return clientCache[id];
  }
  function haveClients() { return clientTable !== null; }
  async function seedOf(id) {
    if (seedCache[id] === undefined) {
      var r = await agreed("eth_call", call(SEL.seedOf + word(id)));
      if (r.length !== 66) throw new Error("shape");
      if (/^0x0+$/.test(r)) return r;                        // a waiting token has no seed yet: NEVER cached, or the token would be drawn from zero for ever once it is revealed
      seedCache[id] = r;
    }
    return seedCache[id];
  }
  async function loadToken(id) {
    try {
      for (var attempt = 0; attempt < 2; attempt++) {
        try {
          var v = verdictOf(id);
          if (v === null) throw new Error("no verdict");
          // only a rejected token's image depends on its seed, so only it needs that read
          G[id] = await drawToken(await clientOf(id), v, v ? "0x" + "00".repeat(32) : await seedOf(id));
          if (showing === id && $("dlg").open) fillDialog(id);
          return;
        } catch (e) { await sleep(1500 * (attempt + 1)); }
      }
    } finally { delete inFlight[id]; }     // not verified now: not shown yet, tried again on the next tick
  }
  function paint() {
    if (!view) return;
    var total = Number(view.total), revealed = Number(view.revealed), have = 0, need = 0;
    for (var id = 1; id <= MAX; id++) {
      if (id > total) { delete G[id]; setCell(id, "none"); }
      else if (id > revealed) { delete G[id]; setCell(id, "waiting"); }
      else if (G[id]) { setCell(id, "art"); have++; need++; }
      else { setCell(id, "loading"); if (wanted[id]) need++; }
    }
    var t;
    if (artNote) t = artNote + " " + plural(revealed, "token") + " revealed.";   // whenever it is set, not only when the self-test failed
    else if (!verdictBytes) t = "Reading the rule's verdicts from the contract…";
    else if (!W) t = "Reading the hundred clients' weights from the contract…";
    else if (!haveClients() && !have && !need) t = "Reading which client each token holds…";
    else if (have < need) t = "Drawing from the contract's weights: " + have + " of " + need + (haveClients() ? "." : ", one token at a time: the table of clients could not be read, so each is being asked for separately.");
    else t = plural(revealed, "revealed token") + ". Select one for its client, verdict, owner and seed.";
    setText($("s-load"), t);
  }

  // ---------- which client each token holds ----------
  // `uint8[100] _client` sits in four storage words, one byte per token, lowest token in the
  // lowest byte. Four reads give all hundred, where asking clientOf(id) for each would be a
  // hundred; the table is then checked against clientOf itself before it is used, and
  // dropped for the slow way if it does not match.
  var CLIENT_SLOT = 17, clientTable = null, clientsFor = null;
  function decodeClients(words) {
    var out = [], w, i, b;
    for (w = 0; w < words.length; w++) {
      for (i = 0; i < 32; i++) {
        b = parseInt(words[w].substr(2 + 64 - 2 * (i + 1), 2), 16);
        if (out.length < CLIENTS) out.push(b);
      }
    }
    return out;
  }
  async function loadClients(st) {
    var revealed = Number(st.revealed);
    if (revealed === 0 || clientsFor === String(st.revealed)) return;
    var words = [];
    for (var k = 0; k < 4; k++) words.push(await agreed("eth_getStorageAt", [ADDR, "0x" + (CLIENT_SLOT + k).toString(16), st.tag]));
    var table = decodeClients(words);
    if (table.length !== CLIENTS || table.some(function (c) { return c > CLIENTS - 1; })) throw new Error("shape");
    var ids = [1, Math.max(1, Math.ceil(revealed / 2)), revealed];
    for (var j = 0; j < ids.length; j++) {
      var one_ = Number(one(await agreed("eth_call", call(SEL.clientOf + word(ids[j]), st.tag))));
      if (one_ !== table[ids[j] - 1]) throw new Error("the storage table does not match clientOf");
    }
    clientTable = table; clientsFor = String(st.revealed);
    for (var id = 1; id <= revealed; id++) clientCache[id] = table[id - 1];
  }

  // ---------- the consensus mosaic ----------
  var consensusFor = null;
  // The rule's consensus is the truncated mean of the weights of the tokens it trusts, so the
  // page works it out from the weights and the verdicts it already has. Asking the contract
  // for it (consensusBandsQuadrant) costs about ten million gas a read.
  async function loadConsensus(st) {
    if (!artOk || !W || !clientTable || !verdictBytes || st.revealed === 0n || consensusFor === String(st.revealed)) return;
    var frame = $("consensus");
    try {
      var kept = [];
      for (var id = 1; id <= Number(st.revealed); id++) if (verdictBytes[id - 1] === 1) kept.push(W[clientTable[id - 1]]);
      var mean = PORT.consensus(kept);
      if (!mean) throw new Error("nothing trusted");
      var bands = PORT.bandsQuadrant(mean);
      if (!view || view.tag !== st.tag) return;
      frame.textContent = "";
      var img = document.createElement("img");
      img.alt = "The consensus mosaic, drawn from the average of the weights of every token the rule trusts";
      img.src = svgUrl(PORT.svg(bands, true, new Uint8Array(32), []));
      frame.appendChild(img);
      consensusFor = String(st.revealed);
      setText($("consensus-cap"), "The mosaic drawn from the rule's consensus: the average of the weights of every token the rule " + (st.revealed < BigInt(MAX) ? "currently trusts, with " + plural(st.revealed, "token") + " revealed. It changes as tokens are revealed, and is final once all 100 are — which nobody is obliged to complete." : "trusts, with all 100 tokens revealed. It is final."));
    } catch (e) {
      if (!frame.querySelector("img")) frame.textContent = "";
      if (!frame.querySelector("img")) frame.appendChild(el("p", "The consensus could not be confirmed by two different public nodes just now. The page will try again.", "note"));
    }
  }

  // ---------- the verdicts ----------
  async function loadVerdicts(st) {
    if (!configured || st.revealed === 0n) { verdictBytes = null; return; }
    if (verdictFor === String(st.revealed)) return;
    var hex = await agreed("eth_call", call(SEL.verdicts, st.tag), 20000);
    var b = abiBytes(hex);
    if (b.length !== Number(st.revealed) || Array.prototype.some.call(b, function (x) { return x > 1; })) throw new Error("shape");
    verdictBytes = b; verdictFor = String(st.revealed);
    for (var id = 1; id <= MAX; id++) { delete G[id]; delete seedCache[id]; }   // a verdict may have changed: every image is drawn again, and no seed read before this reveal is reused
  }

  var refreshing = false;
  async function refresh() {
    if (!configured) return;
    var my = ++seq, st;
    refreshing = true;
    try { st = await readState(); }
    catch (e) {
      refreshing = false;
      if (my !== seq) return;
      if (view) setText($("s-stale"), "Not updated since " + lastGood + ". Two different public nodes could not confirm the contract's state; the page will keep trying.");
      else setText($("s-load"), "The contract's state could not be confirmed by two different public nodes. Check your connection; the page will keep trying.");
      return;
    }
    refreshing = false;
    if (my !== seq) return;
    view = st; lastGood = clock(); setText($("s-stale"), "");
    setText($("f-minted"), String(st.total));
    setText($("f-revealed"), String(st.revealed));
    setText($("f-price"), ethText(st.price));
    setText($("f-left"), String(BigInt(MAX) - st.total));
    try { await loadVerdicts(st); } catch (e) { if (my === seq) verdictFor = null; }
    if (my !== seq) return;
    var rejected = 0;
    if (verdictBytes) { for (var i = 0; i < verdictBytes.length; i++) if (verdictBytes[i] === 0) rejected++; }
    setText($("f-rejected"), verdictBytes ? String(rejected) + " of " + verdictBytes.length : "—");
    try { await loadClients(st); } catch (e) { if (my === seq) clientsFor = null; }
    if (my !== seq) return;
    try { if (artOk) { await loadWeights(); if (W) artNote = ""; } }
    catch (e) {                                              // the three refusals loadWeights can make, each said in its own words
      var why = String((e && e.message) || "");
      artNote = why === "the contract states other weights" ? "The collection names weights other than the ones this page was published with, so no mosaics are shown. Do not trust this page: check the contract on Etherscan."
        : why === "the weights do not hash to the published value" ? "The weights this page was served do not hash to the published value, so no mosaics are shown. A public node may be answering wrongly; the page will try again."
        : why === "the weight store is not the right size" ? "The weight store this page was served is not the right size, so no mosaics are shown. A public node may be answering wrongly; the page will try again."
        : "The hundred clients' weights could not be confirmed just now, so no mosaics are shown. The page will try again.";
    }
    if (my !== seq) return;
    want(); paint(); loadConsensus(st); buttons();
  }

  // ---------- wallet: found at Connect, chosen explicitly, pinned ----------
  var provider = null, account = null, chainOk = false, announced = [], connecting = false, whoNote = "";
  window.addEventListener("eip6963:announceProvider", function (e) {
    try {
      var d = e.detail; if (!d || !d.provider || typeof d.provider.request !== "function") return;
      for (var i = 0; i < announced.length; i++) if (announced[i].provider === d.provider) return;
      var name = String((d.info && d.info.name) || "").replace(/[^\x20-\x7e]/g, "").slice(0, 40) || "Wallet";
      var rdns = String((d.info && d.info.rdns) || "").replace(/[^a-zA-Z0-9.\-]/g, "").slice(0, 60);
      announced.push({ name: name, rdns: rdns, provider: d.provider });
    } catch (err) {}
  });
  function clearStale() {
    if (/^(wrong-chain|account-changed|wallet-unready):/.test(lastSig["s-mint"] || "")) render("s-mint", "", "", function () {}, false);
    if (/^stale:/.test(lastSig["s-reveal"] || "")) render("s-reveal", "", "", function () {}, false);
  }
  function onAccounts(a) { account = Array.isArray(a) && isAddr(a[0]) ? a[0].toLowerCase() : null; clearStale(); buttons(); }
  function onChain(c) { chainOk = isMain(c); clearStale(); buttons(); }
  function onDisconnect() { account = null; chainOk = false; buttons(); }
  function unpin() {
    var p = provider; provider = null; account = null; chainOk = false;
    if (p && typeof p.removeListener === "function") {
      try { p.removeListener("accountsChanged", onAccounts); p.removeListener("chainChanged", onChain); p.removeListener("disconnect", onDisconnect); } catch (e) {}
    }
  }
  function pin(p) {
    if (provider) unpin();
    provider = p;
    if (typeof p.on === "function") { try { p.on("accountsChanged", onAccounts); p.on("chainChanged", onChain); p.on("disconnect", onDisconnect); } catch (e) {} }
  }
  function choose(cands) {
    return new Promise(function (resolve) {
      var dlg = $("dlg-wallet"), list = $("w-list"), picked = null;
      list.textContent = "";
      cands.forEach(function (c) {
        var twin = cands.filter(function (o) { return o.name === c.name; }).length > 1;
        var b = el("button", c.name + (twin && c.rdns ? " (" + c.rdns + ")" : ""), "ghost"); b.type = "button";
        b.addEventListener("click", function () { picked = c; dlg.close(); });
        list.appendChild(b);
      });
      dlg.addEventListener("close", function done() { dlg.removeEventListener("close", done); resolve(picked); });
      dlg.showModal();
    });
  }
  async function connect() {
    if (connecting || !configured) return;
    connecting = true; whoNote = ""; buttons();
    try {
      if (!provider) {
        try { window.dispatchEvent(new Event("eip6963:requestProvider")); } catch (e) {}
        var found = function () { return announced.length > 0 || (window.ethereum && typeof window.ethereum.request === "function"); };
        for (var i = 0; i < 15 && !found(); i++) await sleep(200);
        if (found()) await sleep(200);                       // give a second wallet the chance to announce itself
        var cands = announced.length ? announced.slice() : (found() ? [{ name: "Browser wallet", provider: window.ethereum }] : []);
        if (!cands.length) { whoNote = "No wallet was found yet. If you are inside a wallet app's browser, wait a moment and press Connect again."; return; }
        var pick = cands.length === 1 ? cands[0] : await choose(cands);
        if (!pick) return;
        pin(pick.provider);
      }
      var p = provider, acc;
      try { acc = await p.request({ method: "eth_requestAccounts" }); }
      catch (e) { unpin(); whoNote = e && e.code === 4001 ? "The connection was declined in the wallet." : "The wallet did not connect. Unlock it and press Connect again."; return; }
      if (p !== provider) return;
      if (!Array.isArray(acc) || !isAddr(acc[0])) { unpin(); whoNote = "The wallet returned no account."; return; }
      account = acc[0].toLowerCase();
      var c = null; try { c = await withTimeout(p.request({ method: "eth_chainId" }), 8000); } catch (e) {}
      if (!isMain(c)) {
        try { await withTimeout(p.request({ method: "wallet_switchEthereumChain", params: [{ chainId: "0x1" }] }), 60000); } catch (e) {}
        try { c = await withTimeout(p.request({ method: "eth_chainId" }), 8000); } catch (e) { c = null; }
      }
      if (p === provider) chainOk = isMain(c);
      clearStale();
    } finally {
      connecting = false; buttons();
      if (!$("b-connect").disabled) $("b-connect").focus(); else if (!$("b-mint").disabled) $("b-mint").focus();
    }
  }

  // ---------- mint: three outcomes, and a record that survives a reload ----------
  var KEY = "byz:" + ADDR + ":pending", sentN = null, sentAt = 0, reorgN = null, errN = null, notAskedN = null, storeFailed = false;
  var revealBusy = false, revealWait = false;
  function priceText() { return view ? ethText(view.price) : "the price"; }
  function txLine(hash) {
    var p = el("p", "Transaction: "); p.appendChild(el("code", hash, "hash")); p.appendChild(document.createTextNode(" "));
    var a = el("a", "View on Etherscan"); a.href = EXPLORER + "/tx/" + hash; a.target = "_blank"; a.rel = "noopener noreferrer"; p.appendChild(a);
    return p;
  }
  var lastSig = {};
  function render(boxId, cls, sig, build, announce) {
    if (lastSig[boxId] === sig) return;
    lastSig[boxId] = sig;
    var box = $(boxId); box.className = "status" + (cls ? " " + cls : ""); box.textContent = "";
    build(box);
    if (announce) {
      var said = Array.prototype.filter.call(box.querySelectorAll("p"), function (p) { return !p.querySelector("code"); }).map(function (p) { return p.textContent; }).join(" ");
      $("live").textContent = ""; $("live").textContent = said;
    }
  }
  // The way out of a panel that still holds a record. `stuck` says the note could not be cleared
  // from storage, which would otherwise leave Mint off with nothing to press (H-5).
  function forgetLine(stuck) {
    var wrap = el("div", "", "row spread");
    if (stuck) wrap.appendChild(el("p", "This browser would not let the page clear its note of this mint, in storage or by deleting it, so Mint stays off in this tab. Allow site data for this page, or close this tab; nothing more is owed on the mint above.", "note"));
    var b = el("button", "Forget this mint…", "ghost"); b.type = "button"; b.id = "b-forget";
    b.addEventListener("click", function () { $("dlg-forget").showModal(); $("g-no").focus(); });
    wrap.appendChild(b);
    return wrap;
  }
  function showMint(kind, rec, extra) {
    extra = extra || {};
    var simple = {
      "checking": ["", "Checking the contract…"],
      "unverified": ["warn", "The contract's state could not be confirmed by two different public nodes just now. No mint was sent. Try again in a moment."],
      "soldout": ["warn", "All 100 tokens have been minted. No mint was sent."],
      "closed": ["warn", "Minting is not open yet. No mint was sent."],
      "wallet-unready": ["warn", "Your wallet did not answer. No mint was sent. Unlock it and try again."],
      "wrong-chain": ["warn", "Your wallet is not on Ethereum mainnet. No mint was sent. Switch network and try again."],
      "account-changed": ["warn", "The account in your wallet has changed. No mint was sent. Press Connect wallet again."],
      "declined": ["warn", "You declined the request in your wallet. No mint was sent."],
      "other-tab": ["warn", "Another tab of this page has a mint in progress. No mint was sent from this tab."],
      "dismissed": ["warn", "The mint record was forgotten. Look at your wallet's activity before you mint again."],
      "failed": ["bad", "Confirmed: this transaction failed and minted nothing. The payment was not taken; the gas fee was."],
      "no-store": ["warn", "This browser is not letting this page remember a mint in progress, so it cannot protect you from paying twice. No mint was sent. Allow site data for this page, or mint from a browser that does."],
      "clock": ["warn", "This device's clock is set to a date before this collection existed, and the note this page keeps of a mint in progress would not be accepted back. No mint was sent. Set the clock to the correct date and try again."]
    };
    if (kind === "sent") { sentN = rec.n; sentAt = Date.now(); }
    if (kind === "unknown" && extra.why === "reorg") reorgN = rec.n;
    if (kind === "unknown" && (extra.why === "wallet-error" || (extra.why === "no-hash" && flow.state.busy))) errN = rec.n;
    if (kind === "unknown" && extra.why === "not-asked") notAskedN = rec.n;
    if ((kind === "minted" || kind === "failed" || kind === "cleared" || (kind === "other-verdict" && extra.forgotten)) && $("dlg-forget").open) {
      $("dlg-forget").close();
      setTimeout(function () { if (!$("b-mint").disabled) $("b-mint").focus(); else if (!$("b-connect").disabled) $("b-connect").focus(); }, 0);
    }
    if (kind === "cleared") {
      // The note this tab had adopted is no longer on record. Who wrote the tombstone cannot be
      // told from here -- the tab that resolved the mint, or any page of this origin -- so the
      // page says only what it knows and warns before a second payment.
      render("s-mint", "warn", "cleared", function (box) { box.appendChild(el("p", "The mint this tab was watching is no longer on record in this browser. Another tab of this page may have resolved or forgotten it. Look at your wallet's activity, or at your address on Etherscan, before you mint again.")); }, false);
      buttons(); return;
    }
    if (kind === "other-verdict") {                      // a verdict from somewhere other than THIS tab's own wallet: said plainly, believed by nothing
      render("s-mint", "warn", "other:" + rec.n + ":" + extra.k + ":" + extra.src + ":" + !!extra.forgotten, function (box) {
        var what = extra.k === "minted" ? "minted Byzantine #" + extra.id : "failed and minted nothing";
        if (extra.src === "nodes") box.appendChild(el("p", "Two of the public nodes this page asks report that this transaction " + what + ". Your wallet has not confirmed that." + (extra.forgotten ? " The record has been forgotten as you asked, but check the transaction on Etherscan or in your wallet's activity before minting again." : " Check the transaction on Etherscan or in your wallet's activity before minting again.")));
        else box.appendChild(el("p", "A note of a mint from " + rec.account + " was found in this browser's storage; this page did not send it. Your wallet reports that transaction " + what + "." + (extra.forgotten ? " The note has been forgotten as you asked." : " If that is yours, press Forget to clear the note.")));
        box.appendChild(txLine(rec.hash));
        if (!extra.forgotten) box.appendChild(forgetLine(false));
        else if (extra.kept) box.appendChild(forgetLine(true));
      }, true);
      buttons(); return;
    }
    if (kind === "account-changed" || kind === "wrong-chain") { if (kind === "account-changed") account = null; else chainOk = false; }
    if (simple[kind]) {
      render("s-mint", simple[kind][0], kind + ":" + (rec ? rec.n : "") + ":" + !!extra.kept, function (box) {
        box.appendChild(el("p", simple[kind][1]));
        if (kind === "failed" && rec && rec.hash) box.appendChild(txLine(rec.hash));
        if (extra.kept && rec) box.appendChild(forgetLine(true));
      }, kind !== "checking");
    } else if (kind === "approve") {
      render("s-mint", "", "approve:" + rec.n, function (box) {
        box.appendChild(el("p", "Approve the mint of one token for " + priceText() + " in your wallet. Check there that the payment goes to the contract address shown at the bottom of this page."));
        if (!extra.saved || storeFailed) box.appendChild(el("p", "This browser is not saving data. Do not close or reload this page until the mint is confirmed."));
      }, true);
    } else if (kind === "minted") {
      render("s-mint", "ok", "minted:" + rec.n + ":" + !!extra.kept, function (box) {
        box.appendChild(el("p", "Confirmed: this transaction minted Byzantine #" + extra.id + " to " + rec.account + ". Wait a block or two, then press Reveal."));
        box.appendChild(txLine(rec.hash));
        if (extra.kept) box.appendChild(forgetLine(true));
      }, true);
      refresh(); settle(rec);
    } else if (kind === "sent" || kind === "unknown") {
      var fresh = rec.hash && sentN === rec.n && (kind === "sent" || extra.why === "waiting") && Date.now() - sentAt < 180000 && !(extra.owned || []).length && reorgN !== rec.n;
      var owned = (extra.owned || []).join(",");
      render("s-mint", "warn", (fresh ? "sent:" : "unknown:") + rec.n + ":" + (rec.hash || "") + ":" + owned + ":" + (errN === rec.n) + (notAskedN === rec.n) + storeFailed + (reorgN === rec.n) + (extra.why === "foreign") + !!extra.mine, function (box) {
        if (fresh) box.appendChild(el("p", "Mint sent from " + rec.account + ". Waiting for it to be included. Do not mint again."));
        else if (extra.why === "foreign" && extra.mine) box.appendChild(el("p", "Not confirmed. A mint you started in this tab is on record from " + rec.account + ", and this page cannot confirm the outcome itself after a reload. Minting from this tab is switched off until the note is cleared. Look for the transaction in your wallet's activity, or at that address on Etherscan; then press Forget to clear the note."));
        else if (extra.why === "foreign") box.appendChild(el("p", "A note of a mint from " + rec.account + " was found in this browser's storage; this page did not send it, so it cannot confirm the outcome" + (rec.hash ? " on that account's behalf" : "") + ". Minting from this tab is switched off until the note is cleared. Look for the transaction in your wallet's activity, or at that address on Etherscan; then press Forget to clear the note."));
        else if (rec.hash && reorgN === rec.n) box.appendChild(el("p", "Not confirmed. This mint from " + rec.account + " was confirmed earlier, but the nodes this page asks no longer confirm it. The block that held it may have been replaced by the network; if so, the transaction is usually included again within minutes. Do not mint again: you could pay twice. Check the transaction on Etherscan or in your wallet's activity."));
        else if (rec.hash) box.appendChild(el("p", "Not confirmed. A mint was sent from " + rec.account + " and this page cannot yet confirm the result. Do not mint again: you could pay twice. Check the transaction on Etherscan or in your wallet's activity."));
        else if (notAskedN === rec.n) box.appendChild(el("p", "No mint was sent from this tab: another tab of this page had a mint on record at the moment this one was about to ask your wallet, and that record has since gone. Your wallet was never asked. Look at your wallet's activity, or at your address on Etherscan, before you mint again."));
        else if (errN === rec.n) box.appendChild(el("p", "Not confirmed. Your wallet did not return a transaction hash, so this page cannot tell whether a mint was sent from " + rec.account + ". Do not mint again until you have looked in your wallet's activity, or at your address on Etherscan, for a transaction to the Byzantine contract."));
        else box.appendChild(el("p", "Not confirmed. A mint was started from " + rec.account + " in this browser, and this page cannot tell whether it was sent. If your wallet still shows a request waiting for approval, reject it. Do not mint again until you have looked in your wallet's activity, or at your address on Etherscan, for a transaction to the Byzantine contract."));
        if (storeFailed) box.appendChild(el("p", "This browser is not saving data. Do not close or reload this page until the mint is confirmed."));
        if (rec.hash) box.appendChild(txLine(rec.hash));
        (extra.owned || []).forEach(function (id) { box.appendChild(el("p", "Since then " + rec.account + " has become the owner of Byzantine #" + id + ".")); });
        if (!fresh) box.appendChild(forgetLine(false));
      }, true);
    }
    buttons();
  }
  // After "Confirmed", keep looking for about six blocks. If the receipt disappears (the block was replaced), watch the mint again.
  async function settle(rec) {
    for (var i = 0; i < 6; i++) {
      await sleep(15000);
      if (flow.state.rec || flow.state.busy) return;
      var w = null, p = provider;
      try {
        if (p && isMain(await withTimeout(p.request({ method: "eth_chainId" }), 8000))) {
          var r = await withTimeout(p.request({ method: "eth_getTransactionReceipt", params: [rec.hash] }), 15000);
          if (isMain(await withTimeout(p.request({ method: "eth_chainId" }), 8000))) w = MONEY.judge(r, rec.hash, rec.account, ADDR);
        }
      } catch (e) { w = null; }
      if (w && w.k === "minted") continue;
      var raw = []; try { raw = await nodeReceipts(rec.hash); } catch (e) {}
      var none = 0, minted = 0, failed = 0;
      raw.forEach(function (x) { var v = MONEY.judge(x, rec.hash, rec.account, ADDR); if (v.k === "none") none++; else if (v.k === "minted") minted++; else if (v.k === "failed") failed++; });
      if (minted === 0 && ((w && w.k === "failed") || failed >= 2 || ((!w || w.k === "none") && none >= 2))) {
        if (!flow.state.rec && !flow.state.busy) { flow.reopen(rec); buttons(); }
        return;
      }
    }
  }
  var flow = MONEY.createFlow({
    addr: ADDR, price: PRICE,
    provider: function () { return provider; },
    account: function () { return account; },
    readState: readState, nodeReceipts: nodeReceipts, ownedSince: ownedSince,
    store: {
      get: function () { return localStorage.getItem(KEY); },
      set: function (t) { var ok = false; try { localStorage.setItem(KEY, t); ok = localStorage.getItem(KEY) === t; } catch (e) {} storeFailed = !ok; return ok; },
      del: function () { localStorage.removeItem(KEY); }
    },
    mine: {                                              // which record this TAB asked the wallet for. sessionStorage is per tab, not per document: a page of this origin the tab navigates to can read and write it, so this decides wording only -- money.js retires nothing on its word
      get: function () { return sessionStorage.getItem(KEY + ":mine"); },
      set: function (n) { try { sessionStorage.setItem(KEY + ":mine", n); } catch (e) {} },
      clear: function () { try { sessionStorage.removeItem(KEY + ":mine"); } catch (e) {} }
    },
    lock: function () {                                  // resolves to a release function, or to null while another tab of this browser holds the lock
      return new Promise(function (resolve) {
        var none = function () {}, L = null;
        try { L = navigator.locks; } catch (e) {}
        if (!L || typeof L.request !== "function") { resolve(none); return; }     // no Web Locks: the stored record and the 50 ms look are the guard
        try {
          L.request(KEY, { ifAvailable: true }, function (l) {
            if (!l) { resolve(null); return; }
            return new Promise(function (done) { resolve(done); });               // held until mint() calls the release function, or the tab closes
          }).then(null, function () { resolve(none); });
        } catch (e) { resolve(none); }
      });
    },
    ui: { show: showMint },
    now: function () { return Date.now(); },
    random16: function () { var a = new Uint8Array(8); crypto.getRandomValues(a); return Array.prototype.map.call(a, function (x) { return x.toString(16).padStart(2, "0"); }).join(""); },
    sleep: sleep, withTimeout: withTimeout
  });

  function buttons() {
    var ready = !!view, has = !!account, rec = flow.state.rec;
    var soldOut = ready && view.total >= BigInt(MAX), closed = ready && view.revealed < BigInt(FOUNDERS);
    var waiting = ready ? view.total - view.revealed : 0n;
    setText($("b-connect"), connecting ? "Connecting…" : has ? "Wallet connected" : "Connect wallet");
    $("b-connect").disabled = connecting || !configured || (has && chainOk);
    setText($("b-mint"), soldOut ? "Sold out" : ready ? "Mint for " + priceText() : "Mint");
    var why = !configured ? "This page is not pointed at a deployed collection."
      : rec ? "Mint is switched off until the earlier mint shown below is resolved."
      : !ready ? "Mint is off until the contract has been read."
      : soldOut ? "All 100 tokens have been minted."
      : closed ? "Minting opens once the 20 founder tokens are revealed."
      : !has ? "Connect a wallet to mint."
      : !chainOk ? "Switch your wallet to Ethereum mainnet to mint."
      : flow.state.busy ? "A mint is in progress. Look at your wallet."
      : revealBusy ? "A reveal is being prepared. Look at your wallet." : "";
    $("b-mint").disabled = why !== "";
    setText($("s-why"), why);
    setText($("b-reveal"), waiting > 0n ? "Reveal " + plural(waiting, "waiting token") : "Reveal waiting tokens");
    $("b-reveal").disabled = !configured || !ready || !has || !chainOk || waiting === 0n || revealBusy || revealWait || flow.state.busy || !!flow.state.rec;   // never offer a second transaction while a mint's outcome is unknown
    setText($("who"), has ? "Connected: " + account + (chainOk ? "" : ". Wrong network: switch your wallet to Ethereum mainnet, then press Connect wallet.") : whoNote);
  }
  function mintClick() {
    if (flow.state.busy || flow.state.rec || revealBusy) return;
    ++seq;
    flow.mint().then(buttons, buttons);
    buttons();
  }

  // ---------- reveal ----------
  function judgeReveal(r, hash) {
    try {
      if (r === null || r === undefined) return { k: "none" };
      if (typeof r !== "object" || !isHash(r.transactionHash) || r.transactionHash.toLowerCase() !== hash) return { k: "odd" };
      if (typeof r.blockNumber !== "string" || !/^0x[0-9a-fA-F]{1,16}$/.test(r.blockNumber)) return { k: "odd" };
      var st = MONEY.statusOf(r.status), block = r.blockNumber.toLowerCase().replace(/^0x0+(?=.)/, "0x");
      if (st === "bad") return { k: "failed", block: block, n: 0, m: 0 };
      if (st !== "ok" || !Array.isArray(r.logs)) return { k: "odd" };
      var n = 0, m = 0;
      r.logs.forEach(function (l) {
        if (!l || typeof l !== "object" || !isAddr(l.address) || l.address.toLowerCase() !== ADDR.toLowerCase()) return;
        if (!Array.isArray(l.topics) || !isHash(l.topics[0])) return;
        var t = l.topics[0].toLowerCase(); if (t === T_REVEALED) n++; else if (t === T_REANCHORED) m++;
      });
      return { k: "ok", block: block, n: n, m: m };
    } catch (e) { return { k: "odd" }; }
  }
  async function revealResult(p, hash) {
    var nulls = 0;
    for (var i = 0; i < 80; i++) {                         // about ten minutes
      await sleep(i < 30 ? 4000 : 10000);
      var w = null;
      try {
        if (isMain(await withTimeout(p.request({ method: "eth_chainId" }), 8000))) {
          var r = await withTimeout(p.request({ method: "eth_getTransactionReceipt", params: [hash] }), 15000);
          if (isMain(await withTimeout(p.request({ method: "eth_chainId" }), 8000))) w = judgeReveal(r, hash);
        }
      } catch (e) { w = null; }
      if (w && (w.k === "ok" || w.k === "failed")) return w;
      nulls = w && w.k === "none" ? nulls + 1 : 0;
      if (w && w.k === "none" && nulls < 5) continue;
      var raw = []; try { raw = await nodeReceipts(hash); } catch (e) {}
      var seen = {};
      for (var k = 0; k < raw.length; k++) {
        var v = judgeReveal(raw[k], hash); if (v.k !== "ok" && v.k !== "failed") continue;
        var key = v.k + ":" + v.n + ":" + v.m + ":" + v.block; seen[key] = (seen[key] || 0) + 1;
        if (seen[key] >= 2) return v;
      }
    }
    return { k: "unknown" };
  }
  function sayReveal(cls, text, hash, pre) {
    render("s-reveal", cls, (pre || "") + text + (hash || ""), function (box) { box.appendChild(el("p", text)); if (hash) box.appendChild(txLine(hash)); }, false);
  }
  async function reveal() {
    if (revealBusy || revealWait || flow.state.busy || !configured) return;
    var p = provider, acct = account;                      // locals only from here on
    if (!p || !acct) return;
    ++seq; revealBusy = true; buttons();
    try {
      sayReveal("", "Checking the contract…");
      var st, anchor;
      try {
        st = await readState();
        if (st.total > st.revealed) anchor = one(await read("eth_call", call(SEL.anchorOf + word(st.revealed + 1n), st.tag)));
      } catch (e) { sayReveal("warn", "The contract's state could not be confirmed by two different public nodes just now. No reveal was sent. Try again in a moment."); return; }
      var waiting = st.total - st.revealed;
      if (waiting === 0n) { sayReveal("", "Nothing is waiting. Every minted token is revealed."); return; }
      if (BigInt(st.tag) < anchor + 1n) { sayReveal("warn", "Too soon: the block that fixes the next token's client has not been mined yet. No reveal was sent. Try again in about 15 seconds."); return; }
      var c, a;
      try { c = await withTimeout(p.request({ method: "eth_chainId" }), 8000); a = await withTimeout(p.request({ method: "eth_accounts" }), 8000); }
      catch (e) { sayReveal("warn", "Your wallet did not answer. No reveal was sent. Unlock it and try again.", null, "stale:"); return; }
      if (!isMain(c)) { chainOk = false; sayReveal("warn", "Your wallet is not on Ethereum mainnet. No reveal was sent.", null, "stale:"); return; }
      if (!Array.isArray(a) || !isAddr(a[0]) || a[0].toLowerCase() !== acct) { account = null; sayReveal("warn", "The account in your wallet has changed. No reveal was sent. Press Connect wallet again.", null, "stale:"); return; }
      // room for tokens that others may mint, and become ready, while this reveal waits
      var room = BigInt(MAX) - st.total, gas = 300000n + 80000n * (waiting + (room < 10n ? room : 10n));
      sayReveal("", "Approve the reveal in your wallet. It costs gas only.");
      var hash;
      try { hash = await p.request({ method: "eth_sendTransaction", params: [{ from: acct, to: ADDR, data: SEL.reveal, gas: "0x" + gas.toString(16) }] }); }
      catch (e) {
        if (e && e.code === 4001) sayReveal("warn", "You declined the request in your wallet. No reveal was sent.");
        else sayReveal("warn", "The reveal may or may not have been sent. Revealing again is harmless but costs gas.");
        return;
      }
      if (!isHash(hash)) { sayReveal("warn", "The reveal may or may not have been sent. Revealing again is harmless but costs gas."); return; }
      hash = hash.toLowerCase();
      sayReveal("", "Reveal sent. Waiting for it to be included in a block.", hash);
      revealWait = true; revealBusy = false; buttons();    // Mint is usable again while the reveal is awaited
      var v = await revealResult(p, hash);
      if (v.k === "failed") sayReveal("bad", "The reveal failed; only the gas fee was spent. It is safe to try again.", hash);
      else if (v.k === "unknown") sayReveal("warn", "Not confirmed. The reveal may or may not have been included. Revealing again is harmless but costs gas.", hash);
      else if (v.n > 0) sayReveal("ok", "Revealed " + plural(v.n, "token") + ". A reveal can change which tokens the rule trusts, so other mosaics on this page may change too.", hash);
      else if (v.m > 0) sayReveal("warn", "No token could be revealed. " + plural(v.m, "token") + " had waited longer than about 27 hours and " + (v.m === 1 ? "was" : "were") + " given a new block; " + (v.m === 1 ? "it" : "they") + " will get a different client. Press Reveal again after two blocks.", hash);
      else sayReveal("warn", "This transaction revealed nothing: either nothing was ready yet, or someone else revealed first.", hash);
    } finally { revealBusy = false; revealWait = false; buttons(); refresh(); }
  }

  // ---------- one token ----------
  var showing = 0, verifying = false;
  function fillDialog(id) {
    var frame = $("d-frame"); frame.textContent = "";
    if (G[id]) {
      var img = document.createElement("img");
      img.alt = "The mosaic of Byzantine number " + id;
      img.src = svgUrl(G[id]); frame.appendChild(img);
    } else {
      frame.appendChild(el("span", view && id <= Number(view.revealed)
        ? (artNote || "This mosaic is still being read.")
        : "Minted, and waiting to be revealed. It has no client and no mosaic yet.", "note"));
    }
    var v = verdictOf(id);
    setText($("d-client"), view && id > Number(view.revealed) ? "not fixed yet" : clientCache[id] === undefined ? "…" : String(clientCache[id]));
    var open = !view || view.revealed < BigInt(MAX);        // with all 100 revealed the verdict IS final: stop saying otherwise
    setText($("d-verdict"), view && id > Number(view.revealed) ? "not revealed yet"
      : v === null ? "…" : (v ? "Trusted" : "Rejected") + (open ? " — not final until all 100 tokens are revealed, which nobody is obliged to complete" : " — final: all 100 tokens are revealed"));
    $("d-verify").disabled = !configured || !G[id] || verifying;
  }
  async function onCell(ev) {
    var id = Number(ev.currentTarget.dataset.id); showing = id; verifying = false;
    $("d-title").textContent = "Byzantine #" + id;
    render("d-check", "", "", function () {}, false);
    wanted[id] = true; want();
    fillDialog(id);
    $("d-owner").textContent = "…"; $("d-seed").textContent = "…";
    $("d-link").href = EXPLORER + "/nft/" + ADDR + "/" + id;
    $("dlg").showModal();
    if (!configured) { setText($("d-owner"), "—"); setText($("d-seed"), "—"); return; }
    try {
      var o = await read("eth_call", call(SEL.ownerOf + word(id)));
      if (o.length !== 66 || !/^0x0{24}/.test(o)) throw new Error("shape");
      var owner = "0x" + o.slice(26);
      if (showing === id) setText($("d-owner"), owner + (account && owner === account ? " (you)" : ""));
    } catch (e) { if (showing === id) setText($("d-owner"), "could not be confirmed just now"); }
    try {
      var seed = await seedOf(id);
      var waiting = !view || BigInt(id) > view.revealed;     // only a token this page has not seen revealed can honestly be called unfixed
      if (showing === id) setText($("d-seed"), /^0x0+$/.test(seed) ? (waiting ? "not fixed yet" : "could not be confirmed just now") : seed);
    } catch (e) { if (showing === id) setText($("d-seed"), "could not be confirmed just now"); }
    if (showing === id) fillDialog(id);
  }
  // Read the contract's OWN image for this token and compare it with the one drawn here.
  // One such read costs up to 11.9 million gas, so it happens only when asked for.
  async function verify() {
    var id = showing;
    if (!configured || verifying || !G[id]) return;
    verifying = true; $("d-verify").disabled = true;
    render("d-check", "", "checking:" + id, function (box) { box.appendChild(el("p", "Asking the contract to draw token " + id + " itself. This is the heaviest read in the collection and can take a few seconds.")); }, false);
    try {
      var tag = view ? view.tag : "latest";                  // the block the image on screen was drawn from: a reveal landing mid-check must not look like a wrong drawing
      var hex = await agreed("eth_call", [{ to: ADDR, data: SEL.tokenURI + word(id), gas: URI_GAS }, tag], 30000);
      var uri = abiText(hex);
      var want = PORT.tokenUri(id, true, G[id], clientCache[id], verdictOf(id), b64);
      if (showing !== id) return;
      if (uri === want) {
        render("d-check", "ok", "same:" + id, function (box) {
          box.appendChild(el("p", "The contract returned exactly the metadata and image shown here, " + uri.length + " characters, byte for byte."));
        }, true);
      } else {
        var moved = false;                                   // before accusing the contract, make sure the collection did not move under the check
        try { var now = await readState(); moved = now.revealed !== (view ? view.revealed : now.revealed); } catch (e2) { moved = true; }
        if (showing !== id) return;
        if (moved) {
          render("d-check", "warn", "moved:" + id, function (box) {
            box.appendChild(el("p", "Another token was revealed while this check was running, so the contract's answer and the image on screen are from different moments. The page is reading the collection again; open the token once more to check it."));
          }, false);
        } else render("d-check", "bad", "differs:" + id, function (box) {
          box.appendChild(el("p", "The contract's answer is NOT the image shown here. Trust the contract, not this page. Please report it: the address is at the bottom of the page."));
        }, true);
      }
    } catch (e) {
      if (showing !== id) return;
      render("d-check", "warn", "nocheck:" + id, function (box) {
        box.appendChild(el("p", "Two different public nodes did not both run that read. It needs about 11.9 million gas, which some endpoints refuse. Nothing is wrong with the token; the check simply could not be made here."));
      }, false);
    } finally { verifying = false; if (showing === id) fillDialog(id); }
  }

  // ---------- light or dark: follows the device unless the visitor chooses ----------
  var THEME = "byz:theme", root = document.documentElement;
  function isDark() { var t = root.getAttribute("data-theme"); return t ? t === "dark" : !!(window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches); }
  function themeLabel() { setText($("b-theme"), isDark() ? "Light mode" : "Dark mode"); }
  try { var saved = localStorage.getItem(THEME); if (saved === "light" || saved === "dark") root.setAttribute("data-theme", saved); } catch (e) {}
  themeLabel();
  $("b-theme").addEventListener("click", function () {
    var next = isDark() ? "light" : "dark";
    root.setAttribute("data-theme", next); themeLabel();
    try { localStorage.setItem(THEME, next); } catch (e) {}
  });

  // ---------- start ----------
  var link = $("a-contract");
  if (configured) { link.href = EXPLORER + "/address/" + ADDR; link.textContent = ADDR; }
  else { link.removeAttribute("href"); link.textContent = "not deployed yet"; }
  setText($("f-nodes"), "The nodes this page reads from: " + RPCS.map(function (u) { return u.replace(/^https:\/\//, "").split("/")[0]; }).join(", ") + ". An answer is used only when two different ones agree.");
  $("d-close").addEventListener("click", function () { $("dlg").close(); });
  $("dlg").addEventListener("click", function (e) { if (e.target === $("dlg")) $("dlg").close(); });
  $("d-verify").addEventListener("click", verify);
  $("w-cancel").addEventListener("click", function () { $("dlg-wallet").close(); });
  $("g-no").addEventListener("click", function () { $("dlg-forget").close(); });
  $("g-yes").addEventListener("click", function () {
    $("dlg-forget").close();
    if (!flow.state.rec || flow.state.busy) return;
    render("s-mint", "warn", "forgetting", function (box) { box.appendChild(el("p", "Looking once more before forgetting…")); }, false);
    var after = function () { buttons(); if (!$("b-mint").disabled) $("b-mint").focus(); else if (!$("b-connect").disabled) $("b-connect").focus(); };
    flow.dismiss().then(after, after);
  });
  $("b-connect").addEventListener("click", connect);
  $("b-mint").addEventListener("click", mintClick);
  $("b-reveal").addEventListener("click", reveal);
  window.addEventListener("storage", function (e) { if (e.key === KEY || e.key === null) { flow.load(); buttons(); } });
  window.addEventListener("beforeunload", function (e) { if (flow.state.rec) { e.preventDefault(); e.returnValue = ""; } });
  window.addEventListener("pageshow", function (e) { if (e.persisted) { flow.load(); refresh(); } });
  buildGrid();
  if (configured) flow.load();
  buttons();
  if (configured) { refresh(); setInterval(function () { if (!document.hidden && !flow.state.busy && !revealBusy && !refreshing) refresh(); }, 45000); }
  else setText($("s-load"), "No collection is configured, so nothing was read.");
})();
