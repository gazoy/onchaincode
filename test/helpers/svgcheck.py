"""Parses one SVG, read on standard input, with a real XML parser and prints a JSON report.

Used by test/08-art.test.js: the regular expressions in that file are not a parser, and the
image is permanent, so it must be well-formed XML with both forms of every reference.
Needs only the Python standard library.
"""
import json
import sys
import xml.etree.ElementTree as ET

SVG = "http://www.w3.org/2000/svg"
XLINK = "http://www.w3.org/1999/xlink"

text = sys.stdin.buffer.read()
root = ET.fromstring(text)  # raises on a malformed document or an undeclared namespace prefix
uses = [e for e in root.iter() if e.tag == "{%s}use" % SVG]
print(json.dumps({
    "root": root.tag,
    # the declaration itself, which an SVG 1.1 renderer needs to resolve xlink:href
    "declaresXlink": ('xmlns:xlink="%s"' % XLINK).encode() in text.split(b">", 1)[0],
    "ids": [e.get("id") for e in root.iter() if e.get("id") is not None],
    "uses": [{"href": e.get("href"), "xlinkHref": e.get("{%s}href" % XLINK),
              "transform": e.get("transform")} for e in uses],
    "tags": sorted({e.tag for e in root.iter()}),
}))
