// Do the public endpoints this page reads from actually do what it needs?
//
//   node scripts/check-endpoints.js                      # the four in website/source/page.js
//   node scripts/check-endpoints.js https://a https://b   # or any list you give it
//   node scripts/check-endpoints.js --candidates          # a longer list of keyless endpoints
//   node scripts/check-endpoints.js --whose               # make each one refuse something, and
//                                                        # read whose words it refuses in
//   BYZANTINE_ADDRESS=0x... node scripts/check-endpoints.js   # REQUIRED for the heavy tokenURI read
//
// Run this from the machine and network the page will be served to, BEFORE publishing. Nothing
// here can be established in a sandbox: these hosts are reachable only from a real network, and
// what a free tier allows changes without notice.
//
// The page believes a read when two DIFFERENT endpoints agree, so each one has to answer on its
// own terms: with no key, to a browser, at a pinned block, and with the 13,421,772-gas allowance
// one tokenURI read needs. An endpoint that fails the last two is not unusable -- the gallery
// still draws, because the page computes the images itself -- but "Check against the chain" needs
// the heavy call, and the client table needs the pinned-block storage read. Failing eth_call,
// eth_getCode or the receipt method does rule it out: no mosaic is drawn without eth_getCode, and
// the receipt is how a mint's outcome is settled when the wallet cannot say.
const fs = require("fs");
const path = require("path");

const ORIGIN = process.env.ORIGIN || "https://byzantinefault.art";
// Keyless mainnet endpoints worth trying, with who runs them. The point of the exercise is four
// SEPARATE operators: an endpoint that answers in another provider's words (Blast answered in
// Alchemy's) is that provider, and two of those would make "two different nodes agreed" a lie.
// Nothing here is a recommendation -- run the check and read what each one says for itself.
const whoseList = {};
const CANDIDATES = [
  ["https://ethereum-rpc.publicnode.com", "PublicNode (Allnodes)"],
  ["https://eth.llamarpc.com", "LlamaNodes"],
  ["https://rpc.ankr.com/eth", "Ankr"],
  ["https://eth.merkle.io", "Merkle -- rate-limits a handful of reads from one address"],
  ["https://rpc.mevblocker.io", "MEV Blocker (Agnostic/CoW)"],
  ["https://eth.meowrpc.com", "MeowRPC -- does not serve eth_call; was in the page until it was asked directly"],
  ["https://api.securerpc.com/v1", "SecureRPC (Manifold)"],
  ["https://eth-pokt.nodies.app", "Nodies -- a POKT gateway: serves the page, but the node behind it is not a fixed party"],
  ["https://rpc.payload.de", "Payload"],
  ["https://endpoints.omniatech.io/v1/eth/mainnet/public", "Omnia"],
  ["https://api.zan.top/node/v1/eth/mainnet/public", "ZAN -- demands a registered origin"],
  ["https://eth.rpc.blxrbdn.com", "bloXroute Labs -- own bare-metal relays on Ethereum since 2018; in the page"],
  ["https://cloudflare-eth.com", "Cloudflare -- answers eth_chainId but returns Internal error for eth_call"],
  ["https://eth.api.onfinality.io/public", "OnFinality"],
  ["https://eth-mainnet.public.blastapi.io", "Blast (Bware Labs) -- answered in Alchemy's words"],
  ["https://eth.drpc.org", "dRPC -- an aggregator over third-party partners"],
  ["https://ethereum.blockpi.network/v1/rpc/public", "BlockPI -- the public path still wants a key"],
  ["https://ethereum.rpc.subquery.network/public", "SubQuery"],
  ["https://0xrpc.io/eth", "0xRPC"],
  ["https://rpc.therpc.io/ethereum", "TheRPC"],
  ["https://eth.blockrazor.xyz", "BlockRazor -- own transaction infrastructure, listed on ethereum.org; passes every check, fastest of them"],
  ["https://eth.public-rpc.com", "Ankr -- refused in Ankr's own words, so it is Ankr"],
  ["https://core.gashawk.io/rpc", "GasHawk"],
  ["https://rpc.flashbots.net", "Flashbots Protect -- whitelists transaction methods only, no eth_call"],
];
const URI_GAS = "0xcccccc";                         // 13,421,772, the same constant page.js sends for one tokenURI
// A contract that is certainly there, to prove eth_call works at all: USDC's decimals().
const KNOWN = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48";
const DECIMALS = "0x313ce567";
const TOTAL = "0x18160ddd";
const SEL_TOKEN_URI = "0xc87b56dd";                 // tokenURI(uint256), the page's heaviest read
// A transaction that has been on mainnet since 2015, to prove the receipt method is served at all.
const KNOWN_TX = "0x5c504ed432cb51138bcf09aa5e8a410dd4a1e204ef84bfed1be16dfba1b22060";                         // totalSupply(), the fallback when that chain is not mainnet
const CLIENT_SLOT = 17;                             // uint8[100] _client begins here

function endpointsFromPage() {
  const src = fs.readFileSync(path.join(__dirname, "..", "website", "source", "page.js"), "utf8");
  const block = /var RPCS = \[([\s\S]*?)\];/.exec(src);
  if (!block) throw new Error("could not find the RPCS list in website/source/page.js");
  return (block[1].match(/"(https?:\/\/[^"]+)"/g) || []).map((s) => s.replace(/"/g, ""));
}

// A rate limit is not a refusal, and this check fires several requests at once where a visitor
// fires one. So every request is spaced, retried with backoff, and a host that is still limiting
// afterwards is reported as limited rather than broken.
const LIMITED = /rate ?limit|too many requests|compute units|capacity|quota|429|exceeded/i;
const KEYED = /api ?key|unauthoriz|forbidden|\b40[13]\b|sign ?up|register/i;
// No answer at all is not a refusal: it is this machine, this connection or this moment. An
// endpoint that never spoke must be reported as untested, never as one that turned the page away.
const DEAD = /abort|timed? ?out|fetch failed|ENOTFOUND|ECONNRESET|ECONNREFUSED|EAI_AGAIN|socket|handshake/i;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// Every probe's verdict is three-valued, and only ONE of the three counts against an endpoint:
//   true  -- it answered, in the right shape
//   false -- it answered, and refused, or answered rubbish. This is the only verdict that condemns.
//   null  -- nothing was established: no reply, a rate limit, a key demand. NOT a refusal.
// Collapsing null into false is how a slow network comes to look like an endpoint turning the page
// away, and reviewers A and B each proved it by stalling a rig node that serves eth_call perfectly.
function verdict(r, shaped) {
  if (shaped) return true;
  if (r.limited || r.keyed || DEAD.test(String(r.error || ""))) return null;
  return false;
}
const HEX32 = (v) => /^0x[0-9a-f]{64}$/i.test(String(v == null ? "" : v));

async function rpcTried(url, method, params, timeoutMs) {
  let last = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt) await wait(attempt === 1 ? 1500 : 4000);
    last = await rpc(url, method, params, timeoutMs);
    last.limited = LIMITED.test(String(last.error || "")) || last.status === 429;
    last.keyed = KEYED.test(String(last.error || ""));
    // A rate limit is worth waiting out. A timeout, a dead host or a flat refusal is not: it
    // would only make a check of sixteen endpoints take minutes to say what it knew at once.
    if (!last.error || !last.limited) return last;
  }
  return last;
}

async function rpc(url, method, params, timeoutMs) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs || 20000);
  const started = Date.now();
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", origin: ORIGIN },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: method, params: params || [] }),
      signal: ctl.signal,
    });
    // Capped: --whose asks for every log since block 0, and a node that actually serves that
    // range would otherwise be buffered into memory in full.
    const body = await res.arrayBuffer();
    const text = Buffer.from(body.slice(0, 65536)).toString("utf8");
    let json = null;
    try {
      json = JSON.parse(text);
    } catch (e) {
      json = null;
    }
    return {
      ms: Date.now() - started,
      status: res.status,
      cors: res.headers.get("access-control-allow-origin"),
      result: json && json.result,
      error: json && json.error ? json.error.message || JSON.stringify(json.error) : res.ok ? null : "HTTP " + res.status,
      body: text.slice(0, 120),
    };
  } catch (e) {
    return { ms: Date.now() - started, status: 0, cors: null, result: null, error: String(e.message || e) };
  } finally {
    clearTimeout(timer);
  }
}

// A browser sends a preflight for a cross-origin POST with a JSON content type.
async function preflight(url) {
  // The page's reads are cross-origin POSTs carrying content-type: application/json, which is
  // never a "simple" request: a browser sends the OPTIONS first and sends NOTHING if it fails. So
  // the preflight is the authority here, and it must also allow the content-type header -- an
  // endpoint that allows the origin but not the header fails in every browser and used to pass.
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 10000);     // the one request here that had no bound
  try {
    const res = await fetch(url, {
      method: "OPTIONS",
      headers: { origin: ORIGIN, "access-control-request-method": "POST", "access-control-request-headers": "content-type" },
      signal: ctl.signal,
    });
    const allow = res.headers.get("access-control-allow-origin");
    const heads = String(res.headers.get("access-control-allow-headers") || "").toLowerCase();
    const okOrigin = allow === "*" || allow === ORIGIN;
    const okHeader = heads === "*" || /(^|[,\s])content-type([,\s]|$)/.test(heads);
    return {
      ok: res.status < 400 && okOrigin && okHeader,
      status: res.status,
      allow: allow,
      heads: res.headers.get("access-control-allow-headers"),
      why: res.status >= 400 ? "preflight answered HTTP " + res.status : !okOrigin ? "preflight allows " + (allow || "no origin") : !okHeader ? "preflight does not allow the content-type header (" + (heads || "none") + ")" : null,
    };
  } catch (e) {
    return { ok: false, status: 0, allow: null, dead: true, why: String(e.message || e) };
  } finally {
    clearTimeout(timer);
  }
}


// ---------- --whose: make each endpoint refuse something, and read whose words come back ----------
// This is the only test an outsider has for "who is actually behind this endpoint". It is how
// Blast was found to front Alchemy: it refused a read in Alchemy's words. Each provocation is
// something most providers cap or price -- a huge log range, an absurd gas allowance, a trace
// method that usually needs a plan -- and the raw error text is printed unchanged.
async function whose(urls) {
  const probes = [
    ["eth_getLogs over every block", "eth_getLogs", [{ fromBlock: "0x0", toBlock: "latest" }]],
    ["eth_call with a 4-billion-gas allowance", "eth_call", [{ to: "0x0000000000000000000000000000000000000000", gas: "0xffffffff" }, "latest"]],
    ["trace_block, which usually needs a plan", "trace_block", ["0x1"]],
  ];
  for (const url of urls) {
    console.log("\n" + url + (whoseList[url] ? "   [" + whoseList[url] + "]" : ""));
    for (const [what, method, params] of probes) {
      await wait(500);
      const r = await rpc(url, method, params, 15000);
      const said = (r.error || (r.result === undefined ? "no result" : "answered it")) + "";
      console.log("  " + pad(what, 40) + said.replace(/\s+/g, " ").slice(0, 150));
    }
  }
  console.log("\nRead those for another provider's vocabulary: compute units (Alchemy), project id or");
  console.log("credits (Infura, QuickNode), CU/s, plan names, or a support URL on another company's domain.");
  console.log("An endpoint that answers in someone else's words is that someone, and two of those are one party.");
  console.log("");
  console.log("Separate companies is not the only thing that matters. An endpoint whose business is SENDING");
  console.log("transactions -- MEV protection, private routing, rebates -- serves reads as a courtesy and can stop:");
  console.log("Flashbots Protect whitelists transaction methods outright, and MeowRPC had quietly dropped eth_call.");
  console.log("A page that only ever reads is steadier on operators whose business is reading.");
}

const pad = (s, n) => String(s) + " ".repeat(Math.max(0, n - String(s).length));
const mark = (ok) => (ok === true ? "yes" : ok === false ? "NO " : " ? ");

(async function () {
  const given = process.argv.slice(2).filter((a) => /^https?:\/\//.test(a));
  const wantAll = process.argv.includes("--candidates");
  const urls = given.length ? given : wantAll ? CANDIDATES.map((c) => c[0]) : endpointsFromPage();
  for (const [u, who] of CANDIDATES) whoseList[u] = who;
  if (process.argv.includes("--whose")) {
    console.log("Provoking each endpoint, to see whose words it refuses in.");
    await whose(urls);
    return;
  }
  const addr = process.env.BYZANTINE_ADDRESS || null;
  console.log(`Checking ${urls.length} endpoint(s) as a browser on ${ORIGIN} would.`);
  if (!addr) {
    console.log("BYZANTINE_ADDRESS is not set, so the heavy tokenURI read CANNOT be tested and is reported as such:");
    console.log("a large gas field accepted on a cheap call says nothing about a node that caps execution instead.\n");
  } else {
    console.log("The heavy read is a real tokenURI(1) against the collection, carrying the gas one takes.\n");
  }

  // The endpoints are different hosts, so they are checked at the same time: spacing matters
  // within a host, never between them. Each prints its own line as it lands, because a check that
  // says nothing for two minutes looks like a hang -- and the first version of this did.
  async function one(url) {
    const row = { url: url };
    const chain = await rpcTried(url, "eth_chainId", [], 8000);
    row.key = chain.error === null || !KEYED.test(String(chain.error));
    row.mainnet = chain.result === "0x1";
    row.ms = chain.ms;
    row.why = chain.error;
    row.limited = chain.limited;
    row.keyed = chain.keyed;

    const pre = await preflight(url);
    // No `|| chain.cors === "*"`: a header on the POST cannot rescue a preflight the browser
    // never got past. If the preflight itself could not be reached, nothing is established.
    row.cors = pre.dead ? null : pre.ok;
    row.corsSaid = pre.why || pre.allow || chain.cors || "no header";

    if (row.mainnet) {                                 // a host that will not say which chain it is on is not worth four more requests
      await wait(600);
      const head = await rpcTried(url, "eth_blockNumber", [], 8000);
      row.head = head.result || null;
      if (head.result) {
        const back = BigInt(head.result) - 8n;                        // a few blocks back, as the page reads
        const at = "0x" + (back > 0n ? back : 0n).toString(16);        // but never before the first block
        const slot = "0x" + CLIENT_SLOT.toString(16);
        await wait(600);
        const st = await rpcTried(url, "eth_getStorageAt", [addr || "0x0000000000000000000000000000000000000000", slot, at], 10000);
        row.pinned = verdict(st, HEX32(st.result));
        row.pinnedWhy = st.error || (HEX32(st.result) ? null : "wrong shape: " + String(st.result).slice(0, 40));
        // Without the collection this reads slot 17 of the zero address, which every node answers
        // with a zero word, so a pass says only that the method is served at a recent block.
        row.pinnedWeak = !addr;
      }
      // eth_call itself, before anything about gas: the whole page is built on it, and an
      // endpoint that does not serve it is no use here whatever else it does. Asked of a contract
      // that is certainly there on mainnet, so an empty answer is about the chain, not the method.
      await wait(600);
      let to = KNOWN;
      let data = DECIMALS;
      let plain = await rpcTried(url, "eth_call", [{ to, data }, "latest"], 15000);
      if (plain.error === null && plain.result === "0x") {
        // The method worked and returned nothing, so there is no code at that address: this chain
        // reports id 1 without being mainnet (a rig, a devnet, an unforked node). Ask the
        // collection instead where we have it, and never read this as a refusal of eth_call.
        if (addr) {
          to = addr;
          data = TOTAL;
          await wait(600);
          plain = await rpcTried(url, "eth_call", [{ to, data }, "latest"], 15000);
          row.notMainnet = true;
        } else {
          row.call = null;
          row.callWhy = "eth_call answered, but USDC has no code here, so this is not mainnet: set BYZANTINE_ADDRESS to test it";
        }
      }
      if (row.call === undefined) {
        row.call = verdict(plain, HEX32(plain.result));
        row.callWhy = plain.error || (HEX32(plain.result) ? null : "unexpected: " + String(plain.result).slice(0, 40));
      }
      row.limited = row.limited || plain.limited;
      row.keyed = row.keyed || plain.keyed;

      // The heavy read. A big `gas` field accepted on a cheap call proves nothing: free tiers cap
      // compute units or wall-clock, not the field. Only tokenURI against the real collection
      // exercises what "Check against the chain" actually asks of a node, so without an address
      // this is reported as untested rather than passed -- which is the hole reviewers A and B
      // both found, where a 2,400-gas decimals() call was standing in for 11.9 million.
      if (row.call !== true) {
        row.bigGas = null;
        row.bigGasWhy = "not asked: eth_call was not established";
      } else if (!addr) {
        row.bigGas = null;
        row.bigGasWhy = "not tested: set BYZANTINE_ADDRESS to the collection to exercise a real tokenURI read";
      } else {
        await wait(600);
        const big = await rpcTried(url, "eth_call", [{ to: addr, data: SEL_TOKEN_URI + "".padStart(64, "0").slice(0, 63) + "1", gas: URI_GAS }, "latest"], 45000);
        // A revert is an answer: the token may not be minted yet, and the node still did the work.
        // Only a gas, compute-unit or timeout refusal counts against the endpoint.
        const did = typeof big.result === "string" && big.result.length > 2;
        const reverted = !!big.error && /revert|execution reverted|invalid opcode|out of bounds|nonexistent/i.test(String(big.error));
        row.bigGas = did || reverted ? true : verdict(big, false);
        row.bigGasWhy = big.error || (did ? null : "no result");
        if (reverted) row.bigGasWhy = "the read ran and the call reverted (" + String(big.error).slice(0, 60) + "): the allowance was accepted";
      }

      // eth_getCode: the weight store, about 12.9 KB, and without two endpoints serving it NO
      // mosaic is drawn at all. eth_getTransactionReceipt: how a mint's outcome is settled when
      // the wallet cannot say. Both are methods a transaction-selling endpoint may whitelist out,
      // which is the trap MeowRPC was one notch along from. Reviewer B found them unprobed.
      await wait(600);
      const target = addr || KNOWN;
      const code = await rpcTried(url, "eth_getCode", [target, "latest"], 20000);
      const gotCode = typeof code.result === "string" && code.result.length > 2;
      if (code.error === null && !gotCode && !addr) {
        // The method answered; there is simply no code at the stand-in address, because this chain
        // is not mainnet. That says nothing about the endpoint, and must not condemn it.
        row.code = null;
        row.codeWhy = "eth_getCode answered, but there is no code at the stand-in address on this chain: set BYZANTINE_ADDRESS";
      } else {
        row.code = verdict(code, gotCode);
        row.codeWhy = code.error || (gotCode ? null : "no code at " + target);
      }
      await wait(600);
      const rcpt = await rpcTried(url, "eth_getTransactionReceipt", [KNOWN_TX], 20000);
      // null is a legitimate answer (unknown hash); what matters is that the method is served.
      row.receipt = verdict(rcpt, rcpt.error === null && "result" in rcpt);
      row.receiptWhy = rcpt.error;
    }
    row.unknown = !row.mainnet && !row.keyed && !row.limited && DEAD.test(String(row.why || ""));
    const say = row.keyed
      ? "needs a key"
      : row.unknown
        ? "no reply -- untested"
        : !row.mainnet
          ? "no answer"
          : row.limited
            ? "rate-limited"
            : row.cors === false
              ? "no CORS"
              : row.call === false || row.code === false || row.receipt === false
                ? "refuses a method the page needs"
                : row.call !== true
                  ? "eth_call not established"
                  : "answers";
    console.log("  " + pad(url.replace(/^https?:\/\//, ""), 46) + say);
    return row;
  }

  // Four at a time. Twenty-four hosts at once put two dozen DNS lookups and TLS handshakes in
  // flight together, and on a home connection they time out in a heap -- which looked exactly
  // like two dozen endpoints refusing the page, and was nothing of the kind.
  async function lanes(list, width) {
    const out = [];
    let next = 0;
    async function lane() {
      while (next < list.length) {
        const i = next++;
        out[i] = await one(list[i]);
      }
    }
    await Promise.all(Array.from({ length: Math.min(width, list.length) }, lane));
    return out;
  }

  let rows = await lanes(urls, 4);

  // Anything that never spoke gets one more turn on its own, where nothing competes with it.
  const silent = rows.filter((r) => r.unknown).map((r) => r.url);
  if (silent.length) {
    console.log(`\n${silent.length} endpoint(s) did not reply at all. Trying those again one at a time.`);
    const again = await lanes(silent, 1);
    rows = rows.map((r) => {
      const fresh = again.find((a) => a.url === r.url);
      return fresh && !fresh.unknown ? fresh : r;
    });
  }
  console.log("");

  console.log(pad("endpoint", 42) + "no key  mainnet  CORS  eth_call  getCode  receipt  pinned  tokenURI   ms");
  console.log("-".repeat(100));
  for (const r of rows) {
    console.log(
      pad(r.url.replace(/^https:\/\//, ""), 42) +
        pad(mark(r.unknown ? null : r.key), 8) +
        pad(mark(r.unknown ? null : r.mainnet), 9) +
        pad(mark(r.unknown ? null : r.cors), 6) +
        pad(mark(r.call), 10) +
        pad(mark(r.code), 9) +
        pad(mark(r.receipt), 9) +
        pad(mark(r.pinned), 8) +
        pad(mark(r.bigGas), 11) +
        r.ms
    );
  }
  console.log("");
  for (const r of rows) {
    const notes = [];
    if (r.unknown) notes.push("no reply from here, twice: " + (r.why || "no answer") + " -- untested, not refused");
    else if (!r.key || !r.mainnet) notes.push("chainId: " + (r.why || "no answer"));
    if (!r.cors && !r.unknown) notes.push("CORS: " + r.corsSaid);
    if (r.cors === null) notes.push("CORS: " + r.corsSaid + " -- the preflight could not be reached, so this is untested");
    if (r.mainnet && r.call === false) notes.push("eth_call, which every read on the page uses: " + r.callWhy);
    else if (r.mainnet && r.call === null) notes.push("eth_call NOT ESTABLISHED: " + r.callWhy);
    if (r.mainnet && r.code === false) notes.push("eth_getCode, which the weight store is read with: " + r.codeWhy);
    else if (r.mainnet && r.code === null) notes.push("eth_getCode not established: " + r.codeWhy);
    if (r.mainnet && r.receipt === false) notes.push("eth_getTransactionReceipt, which settles a mint's outcome: " + r.receiptWhy);
    else if (r.mainnet && r.receipt === null) notes.push("eth_getTransactionReceipt not established: " + r.receiptWhy);
    if (r.mainnet && r.pinned === false) notes.push("pinned-block storage read: " + (r.pinnedWhy || "wrong shape"));
    else if (r.mainnet && r.pinned === null) notes.push("pinned-block storage read not established: " + (r.pinnedWhy || "no answer"));
    if (r.mainnet && r.bigGas === false) notes.push("the heavy tokenURI read: " + r.bigGasWhy);
    else if (r.mainnet && r.bigGas === null) notes.push("the heavy tokenURI read: " + r.bigGasWhy);
    if (notes.length) console.log(r.url + (whoseList[r.url] ? "   [" + whoseList[r.url] + "]" : "") + "\n  " + notes.join("\n  "));
  }
  const heads = rows.map((r) => r.head).filter(Boolean);
  if (heads.length > 1) {
    const span = heads.map((h) => BigInt(h)).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    console.log(`\nblock heights span ${span[span.length - 1] - span[0]} block(s) across the endpoints that answered.`);
  }
  const limited = rows.filter((r) => r.limited && !r.keyed);
  const untested = rows.filter((r) => r.unknown);
  // Refused: it answered, and what it answered rules it out. Nothing else belongs here.
  const refused = rows.filter((r) => !r.unknown && (r.keyed || (!r.mainnet && !r.limited) || r.cors === false || r.call === false || r.code === false || r.receipt === false));
  // Unproven: it is in the page's list and something the page depends on was never established.
  // This is NOT a refusal, and it is NOT a pass either, which is the distinction the exit code
  // used to lose -- it returned 0 for a run in which no endpoint had answered anything at all.
  const needed = ["call", "code", "receipt", "pinned"];
  const unproven = rows.filter((r) => !r.unknown && !refused.includes(r) && (r.cors === null || needed.some((k) => r[k] !== true)));
  if (limited.length) {
    console.log(`\n${limited.length} endpoint(s) were still rate-limiting after three tries: ` + limited.map((r) => r.url).join(", "));
    console.log("A limit is not a refusal -- a visitor fires one request where this fires several -- but an endpoint");
    console.log("that limits a handful of reads will also limit a gallery of a hundred tokens. Try again in a minute to");
    console.log("tell a burst limit from a standing one.");
  }
  if (untested.length) {
    console.log(`\n${untested.length} endpoint(s) never replied, so this check says nothing about them: ` + untested.map((r) => r.url).join(", "));
    console.log("That is this machine, this connection or this moment -- not a refusal. Run it again, or on another");
    console.log("connection, before striking any of them off.");
  }
  if (refused.length) {
    console.log(`\n${refused.length} endpoint(s) cannot serve this page at all: ` + refused.map((r) => r.url).join(", "));
    console.log("Replace them. `node scripts/check-endpoints.js --candidates` tries a longer list of keyless endpoints.");
  }
  if (unproven.length) {
    console.log(`\n${unproven.length} endpoint(s) answered, but something this page depends on was NOT established:`);
    for (const r of unproven) {
      const open = needed.filter((k) => r[k] !== true).map((k) => ({ call: "eth_call", code: "eth_getCode", receipt: "eth_getTransactionReceipt", pinned: "the pinned-block read" })[k]);
      if (r.cors === null) open.push("the CORS preflight");
      console.log("  " + pad(r.url.replace(/^https?:\/\//, ""), 44) + open.join(", "));
    }
    console.log("Not a refusal, and not a pass. Run it again before relying on these.");
  }
  const clean = !limited.length && !refused.length && !untested.length && !unproven.length;
  if (clean) console.log("\nAll of them answer a keyless browser read on mainnet, and serve every method this page uses.");
  else if (!refused.length) console.log("\nNothing was ruled out, but the run is incomplete: see above for what was not established.");
  console.log("\neth_call is what every read on this page is made of: without it an endpoint is no use here at all.");
  console.log("The pinned-block read is needed for the table of clients, the gas allowance for \u201cCheck against the chain\u201d.");
  console.log("Neither this script nor any test here can tell you whether two of these are the same company underneath --");
  console.log("but an error message sometimes does: an endpoint that answers in another provider's words is that provider.");
  // 0 only when every endpoint answered everything the page needs. 1 when one is ruled out.
  // 2 when the run simply did not establish enough to say -- the case that used to exit 0.
  process.exit(refused.length ? 1 : limited.length || untested.length || unproven.length ? 2 : 0);
})();
