"""Byzantine — the sheet of real on-chain images (preview/onchain-look.png).

Run:  python preview/onchain_look.py
Draws preview/onchain-look.png: sixteen tokens as the CONTRACT draws them. Every tile comes
from fl/render_reference.py, which the contract matches byte for byte, so this sheet is the
look itself, not an impression of it (preview/render.py is the impression).

Each image is rendered on its own, as a document of its own, because the tokens share element
ids: several tokens' markup in one document would borrow each other's quarters.

Needs rsvg-convert (librsvg) or CairoSVG for the rendering, and numpy and matplotlib for the
sheet. The seeds are the test seeds of fl/export_fixture.py: SHA-256("byzantine test seed N"),
N the token id, here client + 1.
"""
import hashlib
import json
import os
import shutil
import subprocess
import sys
import tempfile

import numpy as np
import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "fl"))
import reference as R
import render_reference as V

PX = 360  # pixels per token in the sheet
SHOWN = list(range(9)) + [9, 10, 18, 23, 29, 20]  # nine trusted, five rejected, one undetected traitor


def render(svg_bytes, px):
    """One SVG to an RGB array, through whichever renderer is installed."""
    with tempfile.TemporaryDirectory() as d:
        src, out = os.path.join(d, "t.svg"), os.path.join(d, "t.png")
        open(src, "wb").write(svg_bytes)
        if shutil.which("rsvg-convert"):
            subprocess.run(["rsvg-convert", "-w", str(px), "-h", str(px), "-o", out, src], check=True)
        else:
            try:
                import cairosvg
            except ImportError:
                raise SystemExit("needs rsvg-convert (librsvg) or CairoSVG to render the images")
            cairosvg.svg2png(url=src, write_to=out, output_width=px, output_height=px)
        return plt.imread(out)[:, :, :3]


def main():
    data = json.load(open("data/weights.json"))
    weights = data["weights"]
    trusted, _ = R.aggregate(weights)
    poisoned = {k for k, role in enumerate(data["roles"]) if role != "loyal"}

    fig, axes = plt.subplots(4, 4, figsize=(15.4, 17.1), dpi=100)
    fig.patch.set_facecolor("#0b0907")
    fig.suptitle("BYZANTINE  ·   drawn by the reference renderer, as the contract will draw them",
                 color="#e8dcc0", fontsize=19, family="serif", y=.985)
    for ax, client in zip(axes.flat, SHOWN + [None]):
        ax.set_axis_off()
        if client is None:  # the last cell: a token that is minted but not revealed
            ax.imshow(render(V.placeholder(), PX))
            ax.set_title("not yet revealed", color="#8d8277", fontsize=13, family="serif", y=-.12)
            continue
        seed = hashlib.sha256(b"byzantine test seed %d" % (client + 1)).digest()
        ok = bool(trusted[client])
        ax.imshow(render(V.svg(R.bands_quadrant(weights[client]), ok, seed), PX))
        note = "  (traitor, undetected)" if ok and client in poisoned else ""
        ax.set_title("client %d  ·  %s%s" % (client, "TRUSTED" if ok else "REJECTED", note),
                     color="#e8dcc0" if ok else "#c08f86", fontsize=13, family="serif", y=-.12)
    fig.subplots_adjust(left=.015, right=.985, top=.955, bottom=.035, wspace=.08, hspace=.22)
    fig.savefig("preview/onchain-look.png", facecolor=fig.get_facecolor())
    print("wrote preview/onchain-look.png (%d tokens, %d px each)" % (len(SHOWN) + 1, PX))


if __name__ == "__main__":
    main()
