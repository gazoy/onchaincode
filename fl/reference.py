"""Byzantine — integer reference model.

This file is the specification the Solidity contract must match exactly.
Everything here is integer arithmetic only: no floats, no library maths.
Division truncates toward zero (as EVM SDIV); shifts are arithmetic (as EVM SAR).
"""
from math import isqrt, tanh, sin

T = 46            # tiles per side
NB = 10           # colour bands
IN, H = 5, 8      # inputs, hidden units
P = IN * H + H + H * H + H + H + 1   # 129 weights per token
S1, S2, S3 = 7, 7, 5
K_MAD = 6         # rejection threshold: median + K_MAD * MAD of distances
MIN_QUORUM = 5    # below this many revealed tokens nobody is rejected

# Activation tables (256 entries, index = clipped pre-activation + 128).
# Generated once here with floats, then frozen: the contract stores these bytes.
TANH = [int(round(127 * tanh((k - 128) / 32))) for k in range(256)]
SIN = [int(round(127 * sin((k - 128) / 32))) for k in range(256)]


def tdiv(a, b):
    q = abs(a) // abs(b)
    return q if (a >= 0) == (b >= 0) else -q


def clip8(v):
    return -128 if v < -128 else 127 if v > 127 else v


def coord(i):
    """Tile index -> coordinate in [-124, 124]; exactly mirror-symmetric about the centre."""
    return tdiv((2 * i + 1 - T) * 127, T)


def features(i, j):
    """Tile (row i, column j) -> five int features in [-127, 127]."""
    x, y = coord(j), coord(i)
    r2 = x * x + y * y
    r = isqrt(r2 // 2)
    num = x * x * x * x - 6 * x * x * y * y + y * y * y * y   # r^4 * cos(4*theta)
    c4 = tdiv(num * r, r2 * r2)
    return [abs(x), abs(y), r, c4, 127]


def unpack(w):
    k = 0
    W1 = [[w[k + i * H + j] for j in range(H)] for i in range(IN)]; k += IN * H
    b1 = w[k:k + H]; k += H
    W2 = [[w[k + i * H + j] for j in range(H)] for i in range(H)]; k += H * H
    b2 = w[k:k + H]; k += H
    W3 = w[k:k + H]; k += H
    b3 = w[k]
    return W1, b1, W2, b2, W3, b3


def forward(w, f):
    """One tile: 129 int8 weights + features -> int8 output."""
    W1, b1, W2, b2, W3, b3 = unpack(w)
    h1 = [TANH[clip8((sum(W1[i][j] * f[i] for i in range(IN)) + b1[j] * 127) >> S1) + 128] for j in range(H)]
    h2 = [SIN[clip8((sum(W2[i][j] * h1[i] for i in range(H)) + b2[j] * 127) >> S2) + 128] for j in range(H)]
    return clip8((sum(W3[i] * h2[i] for i in range(H)) + b3 * 127) >> S3)


def bands(w):
    """Whole mosaic: T x T colour-band indices (0..NB-1), row-major."""
    return [((forward(w, features(i, j)) + 128) * NB) >> 8 for i in range(T) for j in range(T)]


def bands_quadrant(w):
    """Top-left quadrant only (T/2 x T/2). The other three are its mirror images."""
    b = bands(w)
    return [b[i * T + j] for i in range(T // 2) for j in range(T // 2)]


def lower_median(vals):
    return sorted(vals)[(len(vals) - 1) // 2]


def aggregate(weight_sets):
    """Byzantine-robust rule over the revealed tokens' weights.

    Returns (verdicts, consensus): verdicts[k] is True if token k is trusted.
    """
    n = len(weight_sets)
    med = [lower_median([w[c] for w in weight_sets]) for c in range(P)]
    dist = [sum(abs(w[c] - med[c]) for c in range(P)) for w in weight_sets]
    if n < MIN_QUORUM:
        trusted = [True] * n
    else:
        dm = lower_median(dist)
        mad = lower_median([abs(d - dm) for d in dist])
        thr = dm + K_MAD * mad
        trusted = [d <= thr for d in dist]
    keep = [w for w, t in zip(weight_sets, trusted) if t]
    consensus = [tdiv(sum(w[c] for w in keep), len(keep)) for c in range(P)]
    return trusted, consensus
