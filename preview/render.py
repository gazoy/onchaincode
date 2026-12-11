"""Byzantine — preview sheet (not normative).

Run:  python preview/render.py
Draws preview/sheet.png from data/weights.json. Colour bands and verdicts come
from fl/reference.py (integers); the tile jitter and colours here are only a
preview of the look and are NOT what the contract will output.
"""
import json, os, sys, colorsys
import numpy as np, matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
from matplotlib.collections import PolyCollection
sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "fl"))
import reference as R

T, FR = R.T, 3
GOLD = ["#d9aa2b", "#c9981f", "#e6c04e", "#b98518", "#f0d57a"]
PAL = {"lapis": ["#1c3f95", "#17336f", "#2a55b8"], "crimson": ["#8f1d21", "#74161a", "#a92a2a"],
       "ivory": ["#efe5cc", "#e2d6b8", "#f7f0dc"], "emerald": ["#17694f", "#11523d", "#1f8263"],
       "ink": ["#1d1815", "#262019"]}
BANDS = ["gold", "lapis", "ivory", "gold", "crimson", "gold", "emerald", "ivory", "lapis", "gold"]
rgb = matplotlib.colors.to_rgb
c = (np.arange(T) + .5) / T * 2 - 1

def tarnish(col, keep):
    h, l, s = colorsys.rgb_to_hls(*col)
    return colorsys.hls_to_rgb(h if keep else .09, min(1, l * .8 + .05), s * (.5 if keep else .18))

def mosaic(ax, w, seed, trusted=True):
    g = np.random.default_rng(seed)
    band = np.array(R.bands(w)).reshape(T, T)
    edge = np.zeros((T, T), bool)
    edge[:, 1:] |= band[:, 1:] != band[:, :-1]; edge[1:, :] |= band[1:, :] != band[:-1, :]
    dm = np.kron(g.normal(size=(8, 8)), np.ones((6, 6)))[:T, :T]
    for _ in range(3): dm = (dm + np.roll(dm, 1, 0) + np.roll(dm, -1, 0) + np.roll(dm, 1, 1) + np.roll(dm, -1, 1)) / 5
    cut = np.quantile(dm, .68); polys, cols = [], []; s = 2 / T
    for i in range(T):
        for j in range(T):
            d = min(i, j, T - 1 - i, T - 1 - j)
            if d < FR: name = ["crimson", "gold", "lapis"][d] if (i + j) % 2 else "gold"
            elif d == FR or edge[i, j]: name = "ink"
            else: name = BANDS[band[i, j]]
            if not trusted and ((dm[i, j] > cut and g.random() < .9) or (d < FR and g.random() < .45) or g.random() < .04): continue
            col = np.clip(np.array(rgb(g.choice(GOLD if name == "gold" else PAL[name]))) * (1 + g.normal(0, .08)), 0, 1)
            if not trusted: col = np.array(tarnish(col, name not in ("gold", "ivory")))
            hs = s * .44; q = np.array([[-hs, -hs], [hs, -hs], [hs, hs], [-hs, hs]]) + g.normal(0, s * .04, (4, 2))
            a = g.normal(0, .06); rot = np.array([[np.cos(a), -np.sin(a)], [np.sin(a), np.cos(a)]])
            polys.append(q @ rot.T + [c[j], -c[i]]); cols.append(col)
    ax.add_collection(PolyCollection(polys, facecolors=cols, edgecolors="none"))
    ax.set_xlim(-1.01, 1.01); ax.set_ylim(-1.01, 1.01); ax.set_aspect("equal")
    ax.set_facecolor("#120e0b" if trusted else "#2b2622"); ax.set_xticks([]); ax.set_yticks([])
    for sp in ax.spines.values(): sp.set_visible(False)

d = json.load(open("data/weights.json")); W, roles = d["weights"], d["roles"]
trusted, consensus = R.aggregate(W)
loyal = [i for i in range(len(W)) if roles[i] == "loyal"][:7]
pick = lambda k, ok: [i for i in range(len(W)) if roles[i] == k and trusted[i] == ok][:1]
bad = pick("sign-flip", False) + pick("noise", False) + pick("label-flip", False) + pick("small-shift", False) + pick("small-shift", True)
order = loyal[:2] + bad[:1] + loyal[2:4] + bad[1:2] + loyal[4:5] + bad[2:3] + loyal[5:6] + bad[3:4] + loyal[6:7] + bad[4:5]
BG, TXT, RED = "#0c0a08", "#d8c58a", "#b4564a"
fig = plt.figure(figsize=(20, 12.6), facecolor=BG)
fig.text(.5, .955, "B Y Z A N T I N E", ha="center", fontsize=34, color=TXT, family="serif")
fig.text(.5, .922, "preview from the real federated round  ·  bands and verdicts from the integer reference model", ha="center", fontsize=12, color="#8d8163", family="serif")
L = fig.add_gridspec(3, 2, left=.03, right=.335, top=.87, bottom=.04, wspace=.08, hspace=.16)
Rg = fig.add_gridspec(3, 4, left=.365, right=.975, top=.87, bottom=.04, wspace=.08, hspace=.16)
ax = fig.add_subplot(L[0:2, 0:2]); mosaic(ax, consensus, 1)
ax.set_title("THE CONSENSUS  ·  mean of the tokens the rule trusted", color=TXT, fontsize=12, family="serif", pad=8)
n = len(W); plain = [R.tdiv(sum(w[k] for w in W), n) for k in range(R.P)]
ax = fig.add_subplot(L[2, 0]); mosaic(ax, plain, 2); ax.set_title("plain average, traitors included", color="#8d8163", fontsize=10, family="serif")
for k, t in enumerate(order):
    ax = fig.add_subplot(Rg[k // 4, k % 4]); mosaic(ax, W[t], 100 + t, trusted[t])
    note = "" if (roles[t] == "loyal") == trusted[t] else "  (traitor, undetected)"
    ax.set_title(f"№ {t+1:03d}  ·  {'TRUSTED' if trusted[t] else 'REJECTED'}{note}", color=TXT if trusted[t] else RED, fontsize=11, family="serif")
fig.savefig(os.path.join(os.path.dirname(__file__), "sheet.png"), dpi=100, facecolor=BG); plt.close(fig)
print("wrote preview/sheet.png")
