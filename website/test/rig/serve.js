// The rig's four "public nodes" and its static host, in one process.
//
//   node website/test/rig/serve.js            (nodes on 8642, the page on 8643)
//
// /n0 to /n3 are JSON-RPC endpoints that pass requests to the rig's chain on 8641. Each can be
// told to lie, to stall or to fail, so the page can be tested against a hostile or broken node:
//
//   POST /control  {"node":1,"mode":"lie","method":"eth_call","result":"0x..."}
//   POST /control  {"node":2,"mode":"stall","ms":20000}
//   POST /control  {"node":0,"mode":"off"}        every request fails
//   POST /control  {"reset":true}
//
// Nothing here is part of the site. It exists so that the page can be driven in a browser.
const http = require("http");
const fs = require("fs");
const path = require("path");

const P_CHAIN = Number(process.env.PORT_CHAIN || 8641), P_NODES = Number(process.env.PORT_NODES || 8642), P_SITE = Number(process.env.PORT_SITE || 8643);
const CHAIN = process.env.CHAIN || ("http://127.0.0.1:" + P_CHAIN);
const NODES = 4;
const rules = {};
const counts = {};

function reset() { for (let i = 0; i < NODES; i++) { rules[i] = { mode: "ok" }; counts[i] = 0; } }
reset();

function body(req) {
  return new Promise((res, rej) => {
    let b = "";
    req.on("data", (c) => { b += c; if (b.length > 4e6) req.destroy(); });
    req.on("end", () => res(b));
    req.on("error", rej);
  });
}
const cors = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "content-type",
  "access-control-allow-methods": "POST, OPTIONS",
  "cache-control": "no-store"
};

async function toChain(text) {
  const r = await fetch(CHAIN, { method: "POST", headers: { "content-type": "application/json" }, body: text });
  return await r.text();
}

const nodes = http.createServer(async (req, res) => {
  if (req.method === "OPTIONS") { res.writeHead(204, cors); res.end(); return; }
  const url = new URL(req.url, "http://x");
  if (url.pathname === "/control") {
    const o = JSON.parse((await body(req)) || "{}");
    if (o.reset) reset(); else rules[o.node] = o;
    res.writeHead(200, Object.assign({ "content-type": "application/json" }, cors));
    res.end(JSON.stringify({ rules: rules, counts: counts }));
    return;
  }
  if (url.pathname === "/counts") {
    res.writeHead(200, Object.assign({ "content-type": "application/json" }, cors));
    res.end(JSON.stringify(counts));
    return;
  }
  const m = /^\/n([0-3])$/.exec(url.pathname);
  if (!m || req.method !== "POST") { res.writeHead(404, cors); res.end(); return; }
  const n = Number(m[1]), rule = rules[n];
  counts[n]++;
  const text = await body(req);
  const asked = (() => { try { return JSON.parse(text).method; } catch (e) { return ""; } })();
  if (rule.mode === "off") { res.destroy(); return; }
  if (rule.mode === "stall" && (!rule.method || rule.method === asked)) {
    await new Promise((r) => setTimeout(r, rule.ms || 20000));
  }
  if (rule.mode === "lie" && rule.method === asked) {
    res.writeHead(200, Object.assign({ "content-type": "application/json" }, cors));
    res.end(JSON.stringify({ jsonrpc: "2.0", id: JSON.parse(text).id, result: rule.result }));
    return;
  }
  if (rule.mode === "junk" && (!rule.method || rule.method === asked)) {
    res.writeHead(200, Object.assign({ "content-type": "application/json" }, cors));
    res.end(rule.text === undefined ? "{}" : rule.text);
    return;
  }
  try {
    const out = await toChain(text);
    res.writeHead(200, Object.assign({ "content-type": "application/json" }, cors));
    res.end(out);
  } catch (e) { res.writeHead(502, cors); res.end("{}"); }
});

const types = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".png": "image/png", ".svg": "image/svg+xml" };
const DIR = process.env.WWW || path.join(__dirname, "www");
const site = http.createServer((req, res) => {
  const name = req.url === "/" ? "/index.html" : req.url.split("?")[0];
  const file = path.join(DIR, path.normalize(name).replace(/^(\.\.[/\\])+/, ""));
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404, { "content-type": "text/plain" }); res.end("not here"); return; }
    // No headers are set beyond the content type: the page must stand on its own <meta> policy,
    // which is what a header-less host such as GitHub Pages gives it.
    res.writeHead(200, { "content-type": types[path.extname(file)] || "application/octet-stream", "cache-control": "no-store" });
    res.end(data);
  });
});

nodes.listen(P_NODES, "127.0.0.1", () => console.log("rig: nodes on http://127.0.0.1:" + P_NODES + "/n0 .. /n3"));
site.listen(P_SITE, "127.0.0.1", () => console.log("rig: page on http://127.0.0.1:" + P_SITE + "/ from " + DIR));
