"""Builds website/index.html, and checks a built page's Content-Security-Policy hashes.

    python website/source/build.py              # build index.html from the sources here
    python website/source/build.py --check      # check the built index.html
    curl -s https://<the site>/ | python website/source/build.py --check -

The page is one file with one <script> and one <style>, and the policy in its <meta> tag
names the SHA-256 of each. The hashes are over the exact bytes between the tags, so a host
that rewrites the HTML or its line endings breaks them and the page goes blank instead of
running something else. The policy's `connect-src` is built from the RPCS list in page.js,
so the two cannot drift apart.

Carried over from Federation's website/source/csp_hashes.py, with the build step added.
"""
import base64
import hashlib
import os
import re
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
OUT = HERE.parent / "index.html"


def between(text, tag):
    """The exact text between the one <tag ...> and its </tag>."""
    opens = re.findall(r"<%s[\s>]" % tag, text)
    if len(opens) != 1:
        raise SystemExit("the page must hold exactly one <%s> element, found %d" % (tag, len(opens)))
    start = text.index(">", text.index("<%s" % tag)) + 1
    end = text.index("</%s>" % tag)
    return text[start:end]


def hash_of(body):
    return "sha256-" + base64.b64encode(hashlib.sha256(body.encode()).digest()).decode()


def check(text, name):
    if "\r" in text:
        raise SystemExit("%s holds carriage-return bytes; the hashes would not match what a browser sees" % name)
    policy = re.search(r'content="([^"]*default-src[^"]*)"', text)
    if policy is None:
        raise SystemExit("%s has no Content-Security-Policy meta tag" % name)
    out = {}
    for which, tag in (("script", "script"), ("style", "style")):
        want = hash_of(between(text, tag))
        stated = re.search(r"%s-src '([^']+)'" % which, policy.group(1))
        if stated is None:
            raise SystemExit("the policy in %s does not state a %s-src hash" % (name, which))
        out[which] = (want, stated.group(1))
    return out


def build(out, addr=None, price=None, rpcs=None, canonical=None, extra_connect=None):
    """Splices the three sources into the template, substitutes the policy's hashes, writes `out`.

    The optional arguments replace the four constants a test copy or a deployment must change,
    so that every built page — the release and every test copy — comes out of this one builder.
    """
    template = read(HERE / "index.template.html")
    page = read(HERE / "page.js")
    if addr is not None:
        page = sub_once(page, r'var ADDR = "0x[0-9a-fA-F]{40}";', 'var ADDR = "%s";' % addr)
    if price is not None:
        page = sub_once(page, r"var PRICE = [^;]+;", "var PRICE = %sn;" % int(price))
    if canonical is not None:
        page = sub_once(page, r'var CANONICAL = "[^"]*";', 'var CANONICAL = "%s";' % canonical)
    if rpcs is not None:
        page = sub_once(page, r"var RPCS = \[.*?\];", "var RPCS = [\n" + "".join('    "%s"%s\n' % (u, "," if k < len(rpcs) - 1 else "") for k, u in enumerate(rpcs)) + "  ];")
    for marker, body in (("PORT", read(HERE / "port.js")), ("MONEY", read(HERE / "money.js")), ("PAGE", page)):
        if ("/*__%s__*/" % marker) not in template:
            raise SystemExit("the template has no /*__%s__*/ marker" % marker)
        template = template.replace("/*__%s__*/" % marker, body.rstrip("\n"))
    urls = re.findall(r'"(https?://[^"]+)"', sub_find(page, r"var RPCS = \[(.*?)\];"))
    if not urls:
        raise SystemExit("no RPC endpoints found in page.js")
    hosts = sorted({u.split("//", 1)[0] + "//" + u.split("//", 1)[1].split("/")[0] for u in urls})
    if extra_connect:
        hosts = sorted(set(hosts) | set(extra_connect))
    template = template.replace("__CONNECT_SRC__", " ".join(hosts))
    # the hashes are over the script and style bodies, which the meta tag is not part of
    template = template.replace("__SCRIPT_HASH__", hash_of(between(template, "script"))[7:])
    template = template.replace("__STYLE_HASH__", hash_of(between(template, "style"))[7:])
    write(Path(out), template)
    got = check(read(Path(out)), str(out))
    for which, (want, stated) in got.items():
        if want != stated:
            raise SystemExit("the %s hash does not match what was written" % which)
    return got, hosts


def sub_once(text, pattern, replacement):
    out, n = re.subn(pattern, replacement.replace("\\", "\\\\"), text, flags=re.S)
    if n != 1:
        raise SystemExit("page.js: %s matched %d times, expected once" % (pattern, n))
    return out


# Read and write with LF line endings on every platform, and never let the host translate them:
# the policy's hashes are over these exact bytes, so a page built on Windows with CRLF would be
# refused by the browser as a script that does not match its own hash.
def read(path):
    with open(path, "r", encoding="utf-8", newline="") as f:
        return f.read()


def write(path, text):
    with open(path, "w", encoding="utf-8", newline="\n") as f:
        f.write(text)


def sub_find(text, pattern):
    m = re.search(pattern, text, re.S)
    if m is None:
        raise SystemExit("page.js: %s not found" % pattern)
    return m.group(1)


def main():
    args = sys.argv[1:]
    if args and args[0] == "--copy":
        # --copy <out> <addr> <price-wei> <rpc,rpc,...> [extra-connect-host,...]
        # The extra hosts are for the rig only: its imitation wallet makes its own requests
        # from inside the page, where a real extension wallet makes them from its own context.
        extra = args[5].split(",") if len(args) > 5 else None
        got, hosts = build(args[1], addr=args[2], price=args[3], rpcs=args[4].split(","), canonical="http://127.0.0.1:%s/" % os.environ.get("PORT_SITE", "8643"), extra_connect=extra)
        print("wrote %s" % args[1])
        for which, (want, _) in got.items():
            print("%-6s %s" % (which, want))
        raise SystemExit(0)
    if args and args[0] == "--release":
        # --release <out> <addr> <price-wei> <canonical> [rpc,rpc,...]
        # The page that is actually published. Editing the three constants in page.js by hand and
        # running the plain build was the only way to make it, and nothing recorded that step.
        if len(args) < 5:
            raise SystemExit("--release <out> <addr> <price-wei> <canonical-url> [rpc,rpc,...]")
        out, addr, price, canonical = args[1], args[2], args[3], args[4]
        rpcs = args[5].split(",") if len(args) > 5 else None
        if not re.fullmatch(r"0x[0-9a-fA-F]{40}", addr) or int(addr, 16) == 0:
            raise SystemExit("--release: the address must be a real contract address, not %s" % addr)
        if not re.fullmatch(r"[0-9]+", price):
            raise SystemExit("--release: the price must be in wei, as digits, not %s" % price)
        if not re.fullmatch(r"https://[a-z0-9.-]+(:[0-9]+)?(/[^\s]*)?", canonical):
            raise SystemExit("--release: the canonical address must be the https URL the page is served from, not %s" % canonical)
        got, hosts = build(out, addr=addr, price=price, rpcs=rpcs, canonical=canonical)
        print("wrote %s" % out)
        for which, (want, _) in got.items():
            print("%-6s %s" % (which, want))
        print("connect-src %s" % " ".join(hosts))
        print("canonical   %s" % canonical)
        raise SystemExit(0)
    if args and args[0] == "--rebuild":
        # build to another path, to check the published page is what the sources build
        if len(args) < 2:
            raise SystemExit("--rebuild <out>   (to rebuild the page in place, run it with no arguments)")
        build(args[1])
        raise SystemExit(0)
    if args and args[0] == "--check":
        where = args[1] if len(args) > 1 else str(OUT)
        unconfigured = "--unconfigured" in args
        text = sys.stdin.read() if where == "-" else read(Path(where))
        got = check(text, where)
        bad = False
        # A page nobody pointed at a collection, or whose frame refusal names no address, must not
        # pass as publishable. --unconfigured says the template itself is what is being checked.
        if not unconfigured:
            for name, pattern, what in (
                ("ADDR", r'var ADDR = "([^"]*)"', "the contract address"),
                ("PRICE", r"var PRICE = ([^;]*);", "the price in wei"),
                ("CANONICAL", r'var CANONICAL = "([^"]*)"', "the address the page is served from"),
            ):
                m = re.search(pattern, text)
                value = "" if m is None else m.group(1).strip()
                empty = value in ("", "null") or re.fullmatch(r"0x0{40}", value) is not None
                if empty:
                    bad = True
                    print("%-6s is not set: %s is missing. Build it with --release, or pass --unconfigured." % (name, what))
        for which, (want, stated) in got.items():
            same = want == stated
            bad = bad or not same
            print("%-6s %s  %s" % (which, want, "matches the policy" if same else "DOES NOT MATCH the policy: " + stated))
        print("%d bytes" % len(text.encode()))
        raise SystemExit(1 if bad else 0)

    got, hosts = build(OUT)
    for which, (want, _) in got.items():
        print("%-6s %s" % (which, want))
    print("connect-src %s" % " ".join(hosts))
    print("wrote %s, %d bytes" % (OUT, len(OUT.read_bytes())))


if __name__ == "__main__":
    main()
