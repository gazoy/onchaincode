// The rig's imitation wallet, injected into the page before its own script runs.
// It is an EIP-1193 provider that talks to the rig's chain, and it can be told to behave
// badly in the ways a real wallet does: decline, throw after broadcasting, answer with
// something that is not a transaction hash, sit on a request, or be on another chain.
//
// Set window.__WALLET before the page loads (Playwright's addInitScript does this), or let
// the defaults apply. Nothing here is part of the site.
(function () {
  var cfg = window.__WALLET || {};
  var RPC = cfg.rpc || "http://127.0.0.1:8641";
  var account = (cfg.account || "0x70997970C51812dc3A010C7d01b50e0d17dc79C8").toLowerCase();
  var listeners = {};
  var log = [];
  window.__WALLET_LOG = log;

  async function toChain(method, params) {
    var r = await fetch(RPC, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: Date.now(), method: method, params: params || [] })
    });
    var j = await r.json();
    if (j.error) { var e = new Error(j.error.message || "node"); e.code = j.error.code; throw e; }
    return j.result;
  }

  var provider = {
    isRig: true,
    request: async function (req) {
      var method = req.method, params = req.params || [];
      log.push({ method: method, params: params, at: Date.now() });
      if (cfg.hang === method) return await new Promise(function () {});     // never answers
      if (cfg.slow === method) await new Promise(function (r) { setTimeout(r, cfg.slowMs || 12000); });
      if (method === "eth_chainId") return cfg.chainId || "0x1";
      if (method === "eth_accounts") return cfg.noAccounts ? [] : [account];
      if (method === "eth_requestAccounts") {
        if (cfg.declineConnect) { var e = new Error("User rejected"); e.code = 4001; throw e; }
        return [account];
      }
      if (method === "wallet_switchEthereumChain") { cfg.chainId = "0x1"; return null; }
      if (method === "eth_sendTransaction") {
        if (cfg.decline) { var d = new Error("User rejected the request."); d.code = 4001; throw d; }
        if (cfg.beforeSend) await new Promise(function (r) { setTimeout(r, cfg.beforeSend); });
        var hash = null;
        if (!cfg.neverBroadcast) {
          hash = await toChain("eth_sendTransaction", params);               // the transaction really is sent
          log.push({ sent: hash });
        }
        if (cfg.throwAfterSend) { var t = new Error(cfg.throwAfterSend); t.code = -32603; throw t; }
        if (cfg.returnNonHash) return "not a transaction hash";
        return hash;
      }
      return await toChain(method, params);
    },
    on: function (ev, fn) { (listeners[ev] = listeners[ev] || []).push(fn); },
    removeListener: function (ev, fn) { listeners[ev] = (listeners[ev] || []).filter(function (f) { return f !== fn; }); }
  };
  window.__WALLET_EMIT = function (ev, arg) { (listeners[ev] || []).forEach(function (f) { f(arg); }); };

  if (!cfg.none) {
    if (cfg.lateMs) {
      setTimeout(function () { window.ethereum = provider; announce(); }, cfg.lateMs);
    } else {
      window.ethereum = provider;
      announce();
    }
  }
  function announce() {
    if (cfg.noAnnounce) return;
    var info = { uuid: "11111111-2222-3333-4444-555555555555", name: cfg.name || "Rig Wallet", icon: "data:image/svg+xml;base64,", rdns: "test.rig.wallet" };
    var fire = function () {
      try { window.dispatchEvent(new CustomEvent("eip6963:announceProvider", { detail: Object.freeze({ info: info, provider: provider }) })); } catch (e) {}
    };
    window.addEventListener("eip6963:requestProvider", fire);
    fire();
    if (cfg.second) {                                                        // a second wallet, so the chooser appears
      var info2 = { uuid: "66666666-7777-8888-9999-000000000000", name: "Other Rig Wallet", icon: "data:image/svg+xml;base64,", rdns: "test.rig.other" };
      var fire2 = function () {
        try { window.dispatchEvent(new CustomEvent("eip6963:announceProvider", { detail: Object.freeze({ info: info2, provider: Object.assign({}, provider) }) })); } catch (e) {}
      };
      window.addEventListener("eip6963:requestProvider", fire2);
      fire2();
    }
  }
})();
