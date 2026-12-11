// The money path, tested without a chain or a browser: what counts as a mint's outcome, what
// the stored record may be, and what the flow does in each case. Carried over from
// Federation's tests for the same logic, with Byzantine's price and token range.
//
// Run: node website/test/t_money.js
const path = require("path");
const M = require(path.join(__dirname, "..", "source", "money.js"));

let pass = 0;
const fail = [];
function check(name, got, want) {
  const g = typeof got === "object" ? JSON.stringify(got) : String(got);
  const w = typeof want === "object" ? JSON.stringify(want) : String(want);
  if (g === w) pass++; else fail.push(`${name}\n  got  ${g}\n  want ${w}`);
}

// Reading a value out of whatever is in the store must never throw: a mutation that leaves the
// store empty, or leaves a record where a tombstone belongs, has to fail an assertion and let the
// rest of the run finish.
const field = (text, name) => { try { const o = JSON.parse(text); return o && typeof o === "object" ? o[name] : undefined; } catch (e) { return undefined; } };

const ADDR = "0x1111111111111111111111111111111111111111";
const ACCT = "0x2222222222222222222222222222222222222222";
const OTHER = "0x3333333333333333333333333333333333333333";
const HASH = "0x" + "ab".repeat(32);
const PRICE = 30000000000000000n; // 0.03 ETH, as a page constant
const topic = (hex) => "0x" + hex.replace(/^0x/, "").padStart(64, "0");
const mintLog = (id, to = ACCT, addr = ADDR) => ({ address: addr, topics: [M.TRANSFER, topic("0"), topic(to.slice(2)), topic(id.toString(16))] });
const receipt = (o) => Object.assign({ transactionHash: HASH, blockNumber: "0x10", status: "0x1", from: ACCT, to: ADDR, logs: [mintLog(21)] }, o);

// ---------- judge ----------
check("no receipt yet", M.judge(null, HASH, ACCT, ADDR).k, "none");
check("undefined receipt", M.judge(undefined, HASH, ACCT, ADDR).k, "none");
check("not an object", M.judge("0x1", HASH, ACCT, ADDR).k, "odd");
check("another transaction's receipt", M.judge(receipt({ transactionHash: "0x" + "cd".repeat(32) }), HASH, ACCT, ADDR).k, "odd");
check("the hash in upper case still matches", M.judge(receipt({ transactionHash: HASH.toUpperCase().replace("0X", "0x") }), HASH, ACCT, ADDR).k, "minted");
check("no block number", M.judge(receipt({ blockNumber: null }), HASH, ACCT, ADDR).k, "odd");
check("a block number that is not a quantity", M.judge(receipt({ blockNumber: "ten" }), HASH, ACCT, ADDR).k, "odd");
check("minted, status 0x1", M.judge(receipt({}), HASH, ACCT, ADDR), { k: "minted", id: 21, block: "0x10" });
check("minted, status 0x01", M.judge(receipt({ status: "0x01" }), HASH, ACCT, ADDR).k, "minted");
check("minted, status as a number", M.judge(receipt({ status: 1 }), HASH, ACCT, ADDR).k, "minted");
check("status true is not a status", M.judge(receipt({ status: true }), HASH, ACCT, ADDR).k, "odd");
check("status empty string is not a status", M.judge(receipt({ status: "" }), HASH, ACCT, ADDR).k, "odd");
check("no status at all", M.judge(receipt({ status: undefined }), HASH, ACCT, ADDR).k, "odd");
check("failed, status 0x0, from this account to this contract", M.judge(receipt({ status: "0x0", logs: [] }), HASH, ACCT, ADDR), { k: "failed", block: "0x10" });
check("failed, status 0x00", M.judge(receipt({ status: "0x00", logs: [] }), HASH, ACCT, ADDR).k, "failed");
check("failed, status as the number 0", M.judge(receipt({ status: 0, logs: [] }), HASH, ACCT, ADDR).k, "failed");
check("a stranger's failed transaction is not this mint", M.judge(receipt({ status: "0x0", from: OTHER, logs: [] }), HASH, ACCT, ADDR).k, "odd");
check("a failure to another contract is not this mint", M.judge(receipt({ status: "0x0", to: OTHER, logs: [] }), HASH, ACCT, ADDR).k, "odd");
check("a failure with no from field", M.judge(receipt({ status: "0x0", from: undefined, logs: [] }), HASH, ACCT, ADDR).k, "odd");
check("the block number is normalised", M.judge(receipt({ blockNumber: "0x0010" }), HASH, ACCT, ADDR).block, "0x10");
check("no logs array", M.judge(receipt({ logs: null }), HASH, ACCT, ADDR).k, "odd");
check("no mint log", M.judge(receipt({ logs: [] }), HASH, ACCT, ADDR).k, "odd");
check("two mint logs", M.judge(receipt({ logs: [mintLog(21), mintLog(22)] }), HASH, ACCT, ADDR).k, "odd");
check("a mint log from another contract is ignored", M.judge(receipt({ logs: [mintLog(21, ACCT, OTHER), mintLog(22)] }), HASH, ACCT, ADDR).id, 22);
check("a transfer to someone else is ignored", M.judge(receipt({ logs: [mintLog(21, OTHER), mintLog(23)] }), HASH, ACCT, ADDR).id, 23);
check("a transfer that is not a mint is ignored", M.judge(receipt({ logs: [{ address: ADDR, topics: [M.TRANSFER, topic(OTHER.slice(2)), topic(ACCT.slice(2)), topic("15")] }, mintLog(24)] }), HASH, ACCT, ADDR).id, 24);
check("a log with three topics is ignored", M.judge(receipt({ logs: [{ address: ADDR, topics: [M.TRANSFER, topic("0"), topic(ACCT.slice(2))] }, mintLog(25)] }), HASH, ACCT, ADDR).id, 25);
check("a founder token id cannot be minted here", M.judge(receipt({ logs: [mintLog(20)] }), HASH, ACCT, ADDR).k, "odd");
check("token 21 is the first public id", M.judge(receipt({ logs: [mintLog(21)] }), HASH, ACCT, ADDR).id, 21);
check("token 100 is the last", M.judge(receipt({ logs: [mintLog(100)] }), HASH, ACCT, ADDR).id, 100);
check("an id above the collection", M.judge(receipt({ logs: [mintLog(101)] }), HASH, ACCT, ADDR).k, "odd");
check("a receipt that throws on inspection", M.judge({ get transactionHash() { throw new Error("x"); } }, HASH, ACCT, ADDR).k, "odd");

// ---------- decide ----------
const minted = { k: "minted", id: 21, block: "0x10" }, failed = { k: "failed", block: "0x10" };
check("the wallet's minted verdict decides", M.decide(minted, []), minted);
check("the wallet's failed verdict decides", M.decide(failed, []), failed);
check("the wallet's 'none' decides nothing", M.decide({ k: "none" }, []).k, "unknown");
check("one node alone is never believed", M.decide(null, [minted]).k, "unknown");
check("two nodes agreeing are believed", M.decide(null, [minted, Object.assign({}, minted)]), minted);
check("two nodes disagreeing on the id", M.decide(null, [minted, { k: "minted", id: 22, block: "0x10" }]).k, "unknown");
check("two nodes disagreeing on the block", M.decide(null, [minted, { k: "minted", id: 21, block: "0x11" }]).k, "unknown");
check("two nodes agreeing on a failure", M.decide(null, [failed, Object.assign({}, failed)]).k, "failed");
check("a node's 'odd' is not a verdict", M.decide(null, [{ k: "odd" }, { k: "odd" }]).k, "unknown");
check("nulls are not verdicts", M.decide(null, [null, null]).k, "unknown");

// ---------- ethText: the price the page prints, exactly ----------
check("the price this collection charges", M.ethText(20000000000000000n), "0.02 ETH");
check("a price the old expression rounded up", M.ethText(2500000000000000n), "0.0025 ETH");
check("a price the old expression printed as nothing", M.ethText(100000000000000n), "0.0001 ETH");
check("one wei is not zero", M.ethText(1n), "0.000000000000000001 ETH");
check("zero", M.ethText(0n), "0 ETH");
check("a whole ether", M.ethText(1000000000000000000n), "1 ETH");
check("more than one ether", M.ethText(1500000000000000000n), "1.5 ETH");
check("a long fraction is not shortened", M.ethText(111100000000000000n), "0.1111 ETH");
check("a hundred ether", M.ethText(100000000000000000000n), "100 ETH");

// ---------- validRecord ----------
const rec = { v: 1, n: "0123456789abcdef", account: ACCT, hash: null, at: 1800000000000, total: 30 };
const rtext = (o) => JSON.stringify(Object.assign({}, rec, o));
check("a good record", M.validRecord(rtext({})), rec);
check("a good record with a hash", M.validRecord(rtext({ hash: HASH })).hash, HASH);
check("not a string", M.validRecord(rec), null);
check("not JSON", M.validRecord("{"), null);
check("an array", M.validRecord("[]"), null);
check("null", M.validRecord("null"), null);
check("too long", M.validRecord(rtext({ n: "0".repeat(400) })), null);
check("a missing key", M.validRecord('{"v":1,"n":"0123456789abcdef","account":"' + ACCT + '","hash":null,"at":1800000000000}'), null);
check("an extra key", M.validRecord(rtext({ extra: 1 })), null);
check("the wrong version", M.validRecord(rtext({ v: 2 })), null);
check("a short n", M.validRecord(rtext({ n: "abc" })), null);
check("n in upper case", M.validRecord(rtext({ n: "0123456789ABCDEF" })), null);
check("an account in upper case", M.validRecord(rtext({ account: "0xAbCdef1234567890abcdef1234567890abcdef12" })), null);
check("the same account in lower case", M.validRecord(rtext({ account: "0xabcdef1234567890abcdef1234567890abcdef12" })).account, "0xabcdef1234567890abcdef1234567890abcdef12");
check("a hash in upper case", M.validRecord(rtext({ hash: HASH.toUpperCase().replace("0X", "0x") })), null);
check("a hash that is not a hash", M.validRecord(rtext({ hash: "0xabc" })), null);
check("a date before the collection existed", M.validRecord(rtext({ at: 1 })), null);
check("a date in the future is still valid", M.validRecord(rtext({ at: 9900000000000 })).at, 9900000000000);
check("a total below the founders", M.validRecord(rtext({ total: 19 })), null);
check("a total of 100", M.validRecord(rtext({ total: 100 })), null);
check("a total of 20", M.validRecord(rtext({ total: 20 })).total, 20);
check("a fractional total", M.validRecord(rtext({ total: 30.5 })), null);

// ---------- validTomb: what a retired record leaves behind ----------
const tomb = { v: 1, n: "0123456789abcdef", done: "minted", at: 1800000000000 };
const ttext = (o) => JSON.stringify(Object.assign({}, tomb, o));
check("a good tombstone", M.validTomb(ttext({})), tomb);
check("a failed tombstone", M.validTomb(ttext({ done: "failed" })).done, "failed");
check("a dismissed tombstone", M.validTomb(ttext({ done: "dismissed" })).done, "dismissed");
check("an outcome that is not one of the three", M.validTomb(ttext({ done: "paid" })), null);
check("a tombstone with an extra key", M.validTomb(JSON.stringify(Object.assign({}, tomb, { hash: HASH }))), null);
check("a record is not a tombstone", M.validTomb(rtext({})), null);
check("a tombstone is not a record", M.validRecord(ttext({})), null);   // load-bearing: mint() reads it as "nothing on record"
check("a tombstone with a bad id", M.validTomb(ttext({ n: "zz" })), null);
check("a tombstone from before the project existed", M.validTomb(ttext({ at: 1 })), null);

// ---------- the flow ----------
function harness(o) {
  o = o || {};
  const shown = [], store = { text: o.stored === undefined ? null : o.stored, writes: 0 };
  // o.mineAt: the record this tab asked the wallet for (a reload of the minting tab). The claim
  // is the record's own fields, as money.js writes them, not its id.
  const markOf = (r) => [r.v, r.n, r.account, r.hash || "", r.at, r.total].join("|");
  const mine = { n: o.mineAt === undefined ? null : markOf(o.mineAt) };
  let locked = o.lockedByOtherTab === true;
  const env = {
    addr: ADDR, price: PRICE,
    provider: () => (o.noWallet ? null : env.p),
    account: () => (o.noAccount ? null : ACCT),
    readState: async () => {
      if (o.stateThrows) throw new Error("not verifiable");
      return Object.assign({ total: 30n, revealed: 25n, price: PRICE }, o.state || {});
    },
    nodeReceipts: async () => o.nodeReceipts || [],
    ownedSince: async () => o.owned || [],
    store: {
      get: () => { if (o.storeGetThrows) throw new Error("x"); return store.text; },
      set: (t) => { store.writes++; if (o.storeSetFails) return false; if (o.tombSetFails && M.validTomb(t)) return false; store.text = t; if (o.onWrite) o.onWrite(store); return true; },
      del: () => { store.text = null; }
    },
    lock: async () => (locked ? null : function () { locked = false; }),
    mine: { get: () => mine.n, set: (n) => { mine.n = n; }, clear: () => { mine.n = null; } },   // this tab's own claim: sessionStorage in the page
    ui: { show: (kind, rec, extra) => shown.push({ kind: kind, rec: rec, extra: extra || {} }) },
    now: () => (o.now === undefined ? 1800000000000 : o.now), random16: () => "a1b2c3d4e5f60718",
    sleep: async () => {}, withTimeout: (p) => p, maxRounds: o.maxRounds === undefined ? 1 : o.maxRounds
  };
  env.p = {
    calls: [],
    request: async (r) => {
      env.p.calls.push(r.method);
      if (r.method === "eth_chainId") return o.chainId === undefined ? "0x1" : o.chainId;
      if (r.method === "eth_accounts") return o.accounts === undefined ? [ACCT] : o.accounts;
      if (r.method === "eth_getTransactionReceipt") return o.walletReceipt === undefined ? null : o.walletReceipt;
      if (r.method === "eth_sendTransaction") {
        env.p.sent = (env.p.sent || []).concat([r.params[0]]);
        if (o.walletThrows) { const e = new Error("wallet"); e.code = o.walletThrows; throw e; }
        return o.walletReturns === undefined ? HASH : o.walletReturns;
      }
      throw new Error("unexpected " + r.method);
    }
  };
  return { env: env, flow: M.createFlow(env), shown: shown, store: store, kinds: () => shown.map((s) => s.kind) };
}

(async function () {
  let h;
  h = harness({ noWallet: true });
  check("no wallet: nothing happens", await h.flow.mint(), "no-wallet");
  check("no wallet: nothing was stored", h.store.text, null);

  h = harness({ stateThrows: true });
  check("the state cannot be verified", await h.flow.mint(), "unverified");
  check("nothing was sent", h.env.p.sent, undefined);
  check("nothing was stored", h.store.text, null);

  h = harness({ state: { price: PRICE + 1n } });
  check("a price that is not the page's constant", await h.flow.mint(), "unverified");
  h = harness({ state: { total: 100n } });
  check("sold out", await h.flow.mint(), "soldout");
  h = harness({ state: { revealed: 19n } });
  check("minting not open yet", await h.flow.mint(), "closed");
  h = harness({ state: { revealed: 31n } });
  check("more revealed than minted is refused", await h.flow.mint(), "unverified");

  h = harness({ chainId: "0x89" });
  check("the wallet is on another chain", await h.flow.mint(), "wrong-chain");
  check("nothing was sent", h.env.p.sent, undefined);
  h = harness({ chainId: "0x01" });
  check("chain 0x01 is mainnet", await h.flow.mint(), "sent");
  h = harness({ chainId: 1 });
  check("chain as the number 1 is mainnet", await h.flow.mint(), "sent");
  h = harness({ chainId: "0x1 " });
  check("a chain id with a space is not mainnet", await h.flow.mint(), "wrong-chain");
  h = harness({ chainId: true });
  check("chain true is not mainnet", await h.flow.mint(), "wrong-chain");
  h = harness({ accounts: [OTHER] });
  check("the account changed in the wallet", await h.flow.mint(), "account-changed");
  check("nothing was sent", h.env.p.sent, undefined);

  h = harness({ lockedByOtherTab: true });
  check("another tab is minting", await h.flow.mint(), "blocked");
  check("the visitor is told so", h.kinds().join(","), "checking,other-tab");
  check("nothing was sent", h.env.p.sent, undefined);

  h = harness({ stored: rtext({ hash: HASH }) });
  check("a mint is already on record", await h.flow.mint(), "blocked");
  check("the stored record was not written over", field(h.store.text, "n"), rec.n);
  check("the tab shows that record", h.shown[h.shown.length - 1].kind, "unknown");

  h = harness({ onWrite: (s) => { s.text = rtext({ n: "ffffffffffffffff" }); } });
  check("another tab replaced the record during the 50 ms look", await h.flow.mint(), "blocked");
  check("nothing was sent", h.env.p.sent, undefined);
  check("this tab now shows the other record", field(h.store.text, "n"), "ffffffffffffffff");

  h = harness({ onWrite: (s) => { s.text = null; } });
  check("another tab cleared the record during the 50 ms look", await h.flow.mint(), "blocked");
  check("nothing was sent", h.env.p.sent, undefined);

  h = harness({ walletThrows: 4001 });
  check("declined in the wallet", await h.flow.mint(), "declined");
  check("the record is retired", M.validRecord(h.store.text), null);
  check("by a tombstone", field(h.store.text, "done"), "dismissed");
  check("the last thing shown", h.kinds().pop(), "declined");
  check("and Mint is usable again", h.flow.canMint(), true);

  h = harness({ walletThrows: -32603 });
  check("any other wallet error", await h.flow.mint(), "unknown");
  check("the record is kept", field(h.store.text, "n"), "a1b2c3d4e5f60718");
  check("the record has no hash", field(h.store.text, "hash"), null);

  h = harness({ walletReturns: "not a hash" });
  check("the wallet returned something that is not a hash", await h.flow.mint(), "unknown");
  check("the record is kept", field(h.store.text, "hash"), null);

  h = harness({});
  check("an ordinary mint", await h.flow.mint(), "sent");
  check("one transaction was sent", h.env.p.sent.length, 1);
  check("to the contract", h.env.p.sent[0].to, ADDR);
  check("for the page's price", h.env.p.sent[0].value, "0x" + PRICE.toString(16));
  check("with mint()'s own data", h.env.p.sent[0].data, M.MINT);
  check("from the connected account", h.env.p.sent[0].from, ACCT);
  check("the hash is in the record", field(h.store.text, "hash"), HASH);
  check("Mint stays off", h.flow.canMint(), false);

  // Part 4 of the change set: without a record there is no protection to give, so the wallet is not asked.
  h = harness({ storeSetFails: true });
  check("a browser that cannot store refuses to mint", await h.flow.mint(), "no-store");
  check("and nothing was sent", h.env.p.sent, undefined);
  check("and the visitor is told why", h.kinds().pop(), "no-store");
  check("and the tab is not left holding a record", h.flow.state.rec, null);

  // A device whose clock is set before the collection existed would not get its own record back:
  // that is refused before the wallet is asked, and named, instead of ending in an empty box.
  h = harness({ now: 1600000000000 });
  check("a clock set before the collection existed refuses to mint", await h.flow.mint(), "no-store");
  check("and names the clock", h.kinds().pop(), "clock");
  check("and nothing was sent", h.env.p.sent, undefined);

  h = harness({ storeGetThrows: true });
  check("a store that will not answer refuses to mint", await h.flow.mint(), "no-store");
  check("and nothing was sent", h.env.p.sent, undefined);
  check("and the wallet was never asked", (h.env.p.calls || []).indexOf("eth_sendTransaction"), -1);

  h = harness({});
  const two = await Promise.all([h.flow.mint(), h.flow.mint()]);
  check("two clicks at once: one send", h.env.p.sent.length, 1);
  check("the second was blocked", two.filter((r) => r === "blocked").length, 1);

  // the watch loop and its verdicts
  h = harness({ walletReceipt: receipt({}), maxRounds: 2 });
  await h.flow.mint();
  await new Promise((r) => setTimeout(r, 5));
  check("the wallet confirms the mint", h.kinds().pop(), "minted");
  check("the record is retired by a tombstone, not a deletion", field(h.store.text, "done"), "minted");
  check("and the tombstone is not a record", M.validRecord(h.store.text), null);
  check("so Mint is usable again", h.flow.canMint(), true);

  h = harness({ walletReceipt: receipt({ status: "0x0", logs: [] }), maxRounds: 2 });
  await h.flow.mint();
  await new Promise((r) => setTimeout(r, 5));
  check("the wallet reports a failure", h.kinds().pop(), "failed");
  check("the record is retired by a tombstone", field(h.store.text, "done"), "failed");

  h = harness({ walletReceipt: null, nodeReceipts: [receipt({})], maxRounds: 2 });
  await h.flow.mint();
  await new Promise((r) => setTimeout(r, 5));
  check("one node claiming a mint is not believed", h.kinds().pop(), "unknown");
  check("the record is kept", field(h.store.text, "hash"), HASH);

  // Route 1 of the change set's table: two endpoints inventing a receipt. Reported, never believed.
  h = harness({ walletReceipt: null, nodeReceipts: [receipt({}), receipt({})], maxRounds: 6 });
  await h.flow.mint();
  await new Promise((r) => setTimeout(r, 20));
  check("two nodes agreeing do not confirm a mint", h.kinds().pop(), "other-verdict");
  check("the verdict is attributed to the nodes", h.shown[h.shown.length - 1].extra.src, "nodes");
  check("the record is kept", field(h.store.text, "hash"), HASH);
  check("and Mint stays off", h.flow.canMint(), false);

  h = harness({ walletReceipt: null, nodeReceipts: [receipt({ status: "0x0", logs: [] }), receipt({ status: "0x0", logs: [] })], maxRounds: 6 });
  await h.flow.mint();
  await new Promise((r) => setTimeout(r, 20));
  check("two nodes agreeing do not confirm a failure either", h.kinds().pop(), "other-verdict");
  check("so the page never says the payment was not taken", h.kinds().indexOf("failed"), -1);
  check("the record is kept", field(h.store.text, "hash"), HASH);

  h = harness({ walletReceipt: null, nodeReceipts: [receipt({ status: "0x0", from: OTHER, logs: [] }), receipt({ status: "0x0", from: OTHER, logs: [] })], maxRounds: 6 });
  await h.flow.mint();
  await new Promise((r) => setTimeout(r, 20));
  check("a stranger's failed transaction is not this mint", h.kinds().pop(), "unknown");

  // a record this tab is watching cannot be taken away by another page
  h = harness({ walletThrows: -1, maxRounds: 1000 });
  await h.flow.mint();
  h.store.text = null; h.flow.load();
  check("another page deleting the record does not unlock this tab", h.flow.state.rec !== null, true);
  h.store.text = rtext({ n: "ffffffffffffffff" }); h.flow.load();
  check("another page's record does not replace this tab's own", h.flow.state.rec.n, "a1b2c3d4e5f60718");

  // ... but a foreign record locks a tab that has no mint of its own
  h = harness({ stored: rtext({ hash: HASH }) });
  h.flow.load();
  check("a stored record locks the tab", h.flow.canMint(), false);
  check("and is shown", h.kinds().pop(), "unknown");

  h = harness({ stored: "garbage" });
  h.flow.load();
  check("a record that is not valid is removed", h.store.text, null);
  check("and the tab is not locked", h.flow.state.rec, null);

  // forgetting
  // F-1: a tombstone is four fields and the only one an attacker must guess is the id, which is
  // written inside the record they are already reading. It must not retire THIS TAB's own mint.
  h = harness({ maxRounds: 1000 });
  await h.flow.mint();
  check("this tab has its own mint on record", h.flow.state.rec.hash, HASH);
  h.store.text = JSON.stringify({ v: 1, n: h.flow.state.rec.n, done: "minted", at: 1800000000000 }); h.flow.load();
  check("another page's tombstone does not retire this tab's own record", h.flow.state.rec === null, false);
  check("and Mint stays off", h.flow.canMint(), false);
  check("and the page claims no confirmation", h.kinds().filter((k) => k === "minted" || k === "cleared").length, 0);
  // a tombstone naming any record, this one or another, is noise: this tab's own record goes back
  h.store.text = JSON.stringify({ v: 1, n: "ffffffffffffffff", done: "minted", at: 1800000000000 }); h.flow.load();
  check("and a tombstone for another record is written over too", field(h.store.text, "hash"), HASH);

  // J-1: one four-field write from a page of the origin must not erase the pending record that
  // every later load depends on -- a fresh tab would then have nothing to stop it minting again.
  h = harness({ maxRounds: 1000 });
  await h.flow.mint();
  var mineN = h.flow.state.rec.n;
  h.store.text = JSON.stringify({ v: 1, n: mineN, done: "minted", at: 1800000000000 }); h.flow.load();
  check("a forged tombstone does not erase the pending record from storage", field(h.store.text, "hash"), HASH);
  check("so a fresh tab would still find it", M.validRecord(h.store.text) !== null, true);
  check("and this tab is still locked on it", h.flow.canMint(), false);

  // and when the store will not keep a tombstone, retiring falls back to a deletion rather than
  // leaving the visitor with a Forget button that cannot clear anything (J-2)
  h = harness({ walletReceipt: receipt({}), maxRounds: 2, tombSetFails: true });
  await h.flow.mint();
  await new Promise((r) => setTimeout(r, 5));
  check("the mint is confirmed", h.kinds().pop(), "minted");
  check("and the note is gone even though no tombstone could be written", h.store.text, null);
  check("so Mint comes back", h.flow.canMint(), true);

  // F-3: the same door with a legitimate hand on it -- Forget pressed in another tab writes a
  // dismissed tombstone, which must not release the tab that is between its click and the chain.
  h = harness({ maxRounds: 1000 });
  await h.flow.mint();
  h.store.text = JSON.stringify({ v: 1, n: h.flow.state.rec.n, done: "dismissed", at: 1800000000000 }); h.flow.load();
  check("another tab's Forget does not release the authoring tab", h.flow.canMint(), false);

  // F-2: a record carrying this tab's own id, but a hash this tab never received, is somebody
  // else's note. The id is copyable; the claim in sessionStorage is not.
  h = harness({ walletReceipt: receipt({ transactionHash: "0x" + "cd".repeat(32), status: "0x0", logs: [] }), maxRounds: 0 });
  await h.flow.mint();
  const myId = h.flow.state.rec.n;
  const planted = rtext({ n: myId, hash: "0x" + "cd".repeat(32) });
  h.store.text = planted;
  h.flow.state.rec = null; h.flow.state.running = false;      // as a reload leaves it: sessionStorage kept, memory empty
  h.flow.load();
  check("the planted record is taken up", h.flow.state.rec.hash, "0x" + "cd".repeat(32));
  check("but not as this tab's own", h.shown[h.shown.length - 1].extra.why, "foreign");
  await new Promise((r) => setTimeout(r, 5));
  check("so the wallet's verdict about it never confirms", h.kinds().filter((k) => k === "failed" || k === "minted").length, 0);
  check("and the record is not retired", M.validRecord(h.store.text) === null, false);

  h = harness({ maxRounds: 0 });
  await h.flow.mint();
  const own = { hash: field(h.store.text, "hash") };
  h.flow.state.rec = null; h.flow.state.running = false;      // the same reload, with the record untouched
  h.flow.load();
  check("this tab's own record IS taken up as its own after a reload", h.shown[h.shown.length - 1].extra.why, "reload");
  check("the hash is the one this tab received", h.flow.state.rec.hash, own.hash);

  h = harness({ stored: rtext({ hash: HASH }), walletReceipt: null, nodeReceipts: [] });
  h.flow.load();
  await h.flow.dismiss();
  check("forgetting an undecided mint retires it", M.validRecord(h.store.text), null);
  check("by a tombstone", field(h.store.text, "done"), "dismissed");
  check("and says so", h.kinds().pop(), "dismissed");

  // After a reload the claim is in sessionStorage, which is scoped to the TAB and not to the
  // document: a page of the origin the tab navigated to can write it. So it labels the record as
  // this tab's own, and nothing more -- the verdict is reported, never confirmed, and the visitor
  // retires the note themselves.
  h = harness({ stored: rtext({ hash: HASH }), mineAt: Object.assign({}, rec, { hash: HASH }), walletReceipt: receipt({}) });
  h.flow.load();
  await h.flow.dismiss();
  check("after a reload, a wallet-confirmed MINT is confirmed on sessionStorage's word", h.kinds().pop(), "minted");
  check("and the note is retired", M.validRecord(h.store.text), null);

  // ...but never a failure: "the payment was not taken" is what a planted record exists to say.
  h = harness({ stored: rtext({ hash: HASH }), mineAt: Object.assign({}, rec, { hash: HASH }), walletReceipt: receipt({ status: "0x0", logs: [] }) });
  h.flow.load();
  await h.flow.dismiss();
  check("after a reload, a wallet-reported FAILURE is never confirmed", h.kinds().pop(), "other-verdict");
  check("and is attributed to the wallet", h.shown[h.shown.length - 1].extra.src, "wallet");
  check("and marked as this tab's own note", h.shown[h.shown.length - 1].extra.mine, true);
  check("and the note is retired as the visitor asked", M.validRecord(h.store.text), null);

  // The document that actually asked the wallet does confirm its own mint.
  h = harness({ walletReceipt: receipt({}), maxRounds: 0 });
  await h.flow.mint();
  await h.flow.dismiss();
  check("forgetting the mint this document sent looks once more and confirms it", h.kinds().pop(), "minted");

  // Route 2 and 3: a verdict about a record this tab did not send is reported, never confirmed.
  h = harness({ stored: rtext({ hash: HASH }), walletReceipt: receipt({}) });
  h.flow.load();
  await h.flow.dismiss();
  check("forgetting a record this tab did not send never says Confirmed", h.kinds().pop(), "other-verdict");
  check("the verdict is attributed to the wallet", h.shown[h.shown.length - 1].extra.src, "wallet");
  check("and it says the record was forgotten", h.shown[h.shown.length - 1].extra.forgotten, true);

  h = harness({ stored: rtext({ hash: HASH }), walletReceipt: null, nodeReceipts: [receipt({}), receipt({})], maxRounds: 6 });
  h.flow.load();
  await h.flow.dismiss();
  check("forgetting with two nodes claiming a mint does not confirm it", h.kinds().pop(), "other-verdict");
  check("the page never printed a confirmation", h.kinds().filter((k) => k === "minted" || k === "failed").length, 0);

  // Route 4: another page removes the key. A record is retired by a tombstone, never by a disappearance.
  h = harness({ stored: rtext({ hash: HASH }), maxRounds: 0 });
  h.flow.load();
  h.store.text = null; h.flow.load();
  check("a record this tab adopted survives another page removing the key", h.flow.state.rec.n, rec.n);
  check("and is written back", field(h.store.text, "n"), rec.n);
  check("and Mint stays off", h.flow.canMint(), false);

  h = harness({ stored: rtext({ hash: HASH }), maxRounds: 0 });
  h.flow.load();
  h.store.text = JSON.stringify({ v: 1, n: rec.n, done: "minted", at: 1800000000000 }); h.flow.load();
  check("a tombstone releases no tab that is holding the record, adopted or not", h.flow.state.rec.n, rec.n);
  check("so Mint stays off until the visitor forgets it here", h.flow.canMint(), false);
  check("and the record is written back over the tombstone", field(h.store.text, "hash"), HASH);
  check("and the tab is told nothing it cannot trust", h.kinds().filter((k) => k === "cleared" || k === "minted").length, 0);

  h = harness({ stored: rtext({ hash: HASH }), maxRounds: 0 });
  h.flow.load();
  h.store.text = JSON.stringify({ v: 1, n: "ffffffffffffffff", done: "minted", at: 1800000000000 }); h.flow.load();
  check("a tombstone for another record is ignored", h.flow.state.rec.n, rec.n);
  check("and this tab's record is written back", field(h.store.text, "n"), rec.n);

  // A planted hash cannot enter a record this tab is already watching.
  h = harness({ maxRounds: 1000, walletThrows: -1 });
  await h.flow.mint();
  check("the wallet failed, so this tab's record has no hash", h.flow.state.rec.hash, null);
  h.store.text = rtext({ n: "a1b2c3d4e5f60718", hash: HASH }); h.flow.load();
  check("another page cannot plant a hash into it", h.flow.state.rec.hash, null);

  h = harness({ maxRounds: 0 });
  h.flow.state.busy = true; h.flow.state.rec = rec;
  await h.flow.dismiss();
  check("forgetting does nothing while the wallet is being asked", h.flow.state.rec, rec);

  console.log(`${pass} passed, ${fail.length} failed`);
  if (fail.length) { console.log("\n" + fail.join("\n")); process.exit(1); }
})();
