// The page is one file, so the two modules it shares with these tests are copied into it.
// This checks the copies are the exact bytes of website/source/port.js and money.js, and that
// the page is the one website/source/build.py builds from the sources as they stand.
//
// Run: node website/test/t_inline.js
const fs = require("fs");
const path = require("path");
const { runPython } = require(path.join(__dirname, "..", "..", "test", "helpers", "python.js"));

const root = path.join(__dirname, "..", "..");
const site = path.join(root, "website");
let pass = 0;
const fail = [];
const check = (name, got, want) => { if (String(got) === String(want)) pass++; else fail.push(`${name}\n  got  ${got}\n  want ${want}`); };

const page = fs.readFileSync(path.join(site, "index.html"), "utf8");
for (const name of ["port.js", "money.js", "page.js"]) {
  const body = fs.readFileSync(path.join(site, "source", name), "utf8").replace(/\n+$/, "");
  check(`${name} is in the page, byte for byte`, page.indexOf(body) !== -1, true);
}
check("the page holds one script element", (page.match(/<script[\s>]/g) || []).length, 1);
check("the page holds one style element", (page.match(/<style[\s>]/g) || []).length, 1);
check("no inline style attribute, which a hashed style-src would block", /\sstyle="/.test(page), false);
check("no carriage returns, which would break the hashes", /\r/.test(page), false);
check("the policy is the second element of the head", /<meta charset="utf-8">\s*<meta http-equiv="Content-Security-Policy"/.test(page), true);
check("the policy forbids everything not named", /default-src 'none'/.test(page), true);
check("no outside script, style, font or image", /<script src|@import|url\(http/.test(page), false);
// A <link> used to be banned outright, as a proxy for "nothing is fetched". The favicon is a
// <link> carrying the image inline, so the ban is written out properly instead: every link must
// be inline data, and the rels that fetch something are refused whatever they point at.
const links = page.match(/<link\s[^>]*>/g) || [];
check("every link tag carries its data inline", links.every((l) => /href="data:/.test(l)), true);
check("no link tag fetches a stylesheet, font or preload", links.some((l) => /rel="(stylesheet|preload|prefetch|preconnect|dns-prefetch|manifest)"/i.test(l)), false);
check("images may only be inline data", /img-src data:/.test(page), true);
check("forms and base tags are forbidden", /base-uri 'none'; form-action 'none'/.test(page), true);
check("the referrer is never sent", /<meta name="referrer" content="no-referrer">/.test(page), true);
// Counting the two attributes separately passes if every rel is on the wrong tag, so each
// anchor is read: a target="_blank" must carry its own rel, in its own tag.
const anchors = page.match(/<a\s[^>]*>/g) || [];
const blankAnchors = anchors.filter((a) => /target="_blank"/.test(a));
check("the page has outside links to check", blankAnchors.length > 0, true);
check("each one carries its own noopener noreferrer", blankAnchors.filter((a) => /rel="noopener noreferrer"/.test(a)).length, blankAnchors.length);
check("no rel sits on a link that does not open a new tab", anchors.filter((a) => /rel="noopener noreferrer"/.test(a) && !/target="_blank"/.test(a)).length, 0);
// The frame check must RUN before anything else the script does, so its position is what is
// asserted, not its presence: a grep passes wherever the statement sits.
// Comments are not code: a sentence ending "...refuses sessionStorage." must not read as a use
// of it. Strings are left alone -- a URL or a method name in a string is not a call either, and
// nothing before the frame check has any business holding one.
const code = (t) => t.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/(^|[^:])\/\/[^\n]*/g, "$1");
const touches = /(?:\bfetch\s*\(|\blocalStorage\s*[.[]|\bsessionStorage\s*[.[]|\baddEventListener\s*\(|\bdocument\s*\.\s*(?:getElementById|querySelector|createElement)\s*\(|\bcrypto\s*\.\s*(?:subtle|getRandomValues))/;
const pageSrc = fs.readFileSync(path.join(site, "source", "page.js"), "utf8").replace(/\n+$/, "");
const scriptBody = page.slice(page.indexOf("<script>") + "<script>".length);
const frameAt = pageSrc.indexOf("if (window.top !== window.self)");
check("the frame check is in page.js", frameAt !== -1, true);
check("nothing in the two modules before it reads the network, storage or the page", touches.test(code(scriptBody.slice(0, scriptBody.indexOf(pageSrc)))), false);
check("nothing in page.js before the frame check does either", touches.test(code(pageSrc.slice(0, frameAt))), false);
check("and the frame check comes before the first function page.js defines", frameAt < pageSrc.search(/\bfunction\s+\w/), true);
// The property is that NOTHING RUNS before the check, not that it sits within so many bytes: a
// byte bound breaks the moment a comment is added above it, which is no safety at all. So the
// code before it, with comments and string literals removed, must contain no call at all.
const bare = code(pageSrc.slice(0, frameAt)).replace(/'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"/g, '""');
check("and nothing before it calls anything", /[\w\]\)]\s*\(/.test(bare.replace(/\bfunction\s*\(/g, "function")), false);
// the regex above must be able to match each name it names, or it is guarding nothing
["fetch(x)", "localStorage.getItem(k)", "sessionStorage.setItem(k,v)", "addEventListener(\"x\", f)", "document.getElementById(\"x\")", "crypto.subtle.digest(a, b)", "crypto.getRandomValues(a)"].forEach(function (sample) {
  check("the pre-frame-check guard can see " + sample, touches.test(sample), true);
});

// the hashes in the policy are the hashes of what the page holds
// --unconfigured: the page in the repository is the template, with no address, price or host in
// it yet. The published page is built with --release and must pass --check without this switch.
const out = runPython(path.join(site, "source", "build.py"), ["--check", path.join(site, "index.html"), "--unconfigured"]);
check("the script hash matches the policy", /script .*matches the policy/.test(out), true);
check("the style hash matches the policy", /style .*matches the policy/.test(out), true);

// The endpoint list is hand-edited, and `agreed()` asks by index: two identical URLs would make
// "two different endpoints agreed" one endpoint agreeing with itself, and build.py dedupes hosts
// for connect-src, so the built page would look perfectly normal. Nothing else checks this.
const urls = (/var RPCS = \[([\s\S]*?)\];/.exec(page)[1].match(/"(https?:\/\/[^"]+)"/g) || []).map((u) => u.replace(/"/g, ""));
check("the page reads from at least three endpoints", urls.length >= 3, true);
check("and every one of them is a different URL", new Set(urls).size, urls.length);
check("and a different host", new Set(urls.map((u) => new URL(u).host)).size, urls.length);
// The policy must name exactly those hosts: connect-src sits outside both hashed bodies, so the
// hashes cannot catch drift between the list and the policy that lets the page reach it.
const connect = (/connect-src ([^;"]+)/.exec(page) || [, ""])[1].trim().split(/\s+/).filter(Boolean);
check("the policy's connect-src is exactly those hosts", connect.slice().sort().join(" "), urls.map((u) => "https://" + new URL(u).host).sort().join(" "));

// and the built page is what the sources build to, with nothing edited by hand afterwards
const tmp = path.join(require("os").tmpdir(), "byz-page-check.html");
runPython(path.join(site, "source", "build.py"), ["--rebuild", tmp]);
check("website/index.html is what the sources build", fs.readFileSync(tmp, "utf8") === page, true);
fs.unlinkSync(tmp);

console.log(`${pass} passed, ${fail.length} failed`);
if (fail.length) { console.log("\n" + fail.join("\n")); process.exit(1); }
