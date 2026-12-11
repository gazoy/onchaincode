"""Byzantine — reference renderer.

This file is the specification of the image the contract must produce: `svg()` returns
the exact bytes of a revealed token's SVG, `placeholder()` those of an unrevealed one.
Integer arithmetic and fixed strings only. Needs only the Python standard library.

HOW THE IMAGE IS BUILT
- One quarter of the mosaic is drawn and mirrored three times.
- The quarter is 26 x 26 tiles: three rings of border, then the 23 x 23 field the
  network draws (fl/reference.py, `bands_quadrant`). Cell (row r, column c), both 0..25,
  with 0 the outer edge and 25 next to the centre lines.
- Tiles are drawn as dashed horizontal strokes, one path per colour. A run of `len`
  same-coloured tiles in row r starting at column c is `M{c} {r}h{len}`; the dash
  pattern (0.9 on, 0.1 off) cuts the run into separate tiles with grout between them.
- A field tile is INK where its band differs from the band to its left or above it,
  which outlines the shapes. Otherwise its colour comes from BAND_COLOUR.
- Tile widths vary a little along each run (the dash pattern has eight different
  lengths), so the tiles do not sit on a perfectly even grid. No SVG filter is used:
  filters are the part of SVG that renderers disagree on most, and this image is permanent.
- A fixed pattern of faint light and dark tiles is laid over the whole image so the
  tiles are not perfectly flat. It is not mirrored.
- A rejected token uses the tarnished colours on a darker ground and loses tiles: up to
  five to eight ragged round patches (no further patch is started once the patches so far
  have written 135 tiles; tiles written twice count twice) and sixteen single tiles, which
  are always lost and are not counted towards the 135, all placed by SHA-256 hashes
  of the token's seed. Where tiles are missing the ground shows, with the faint overlay still over it.
"""

import hashlib
from math import isqrt

Q = 26        # tiles per side of the quarter
BORDER = 3    # border rings
FIELD = 23    # the network's quarter: Q - BORDER
LOSS_LIMIT = 135  # no further patch is started once the patches have written this many tiles

GOLD, LAPIS, IVORY, CRIMSON, EMERALD, INK = range(6)
# colour of each of the network's ten bands
BAND_COLOUR = [GOLD, LAPIS, IVORY, GOLD, CRIMSON, GOLD, EMERALD, IVORY, LAPIS, GOLD]
#                 gold       lapis      ivory      crimson    emerald    ink
TRUSTED = ["#d9aa2b", "#1c3f95", "#efe5cc", "#8f1d21", "#17694f", "#1d1815"]
REJECTED = ["#9a917f", "#4a5676", "#b8b1a2", "#70504c", "#4b6459", "#514a40"]
GROUND_TRUSTED = "#120e0b"
GROUND_REJECTED = "#0d0b09"

HEAD = ('<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="-27 -27 54 54" width="1080" height="1080">'
        '<defs>'
        '<pattern id="s" width="7" height="5" patternUnits="userSpaceOnUse">'
        '<path stroke="#fff" stroke-opacity=".13" stroke-width=".9" stroke-dasharray=".9 .1" d="M.05 .5h1M3.05 1.5h1M5.05 3.5h2M2.05 4.5h1"/>'
        '<path stroke="#000" stroke-opacity=".16" stroke-width=".9" stroke-dasharray=".9 .1" d="M2.05 .5h1M6.05 1.5h1M.05 2.5h2M4.05 3.5h1"/>'
        '</pattern>'
        '<pattern id="t" width="4" height="9" patternUnits="userSpaceOnUse">'
        '<path stroke="#fff" stroke-opacity=".09" stroke-width=".9" stroke-dasharray=".9 .1" d="M1.05 1.5h1M3.05 4.5h1M.05 6.5h1M2.05 8.5h1"/>'
        '<path stroke="#000" stroke-opacity=".11" stroke-width=".9" stroke-dasharray=".9 .1" d="M3.05 .5h1M.05 3.5h1M2.05 5.5h1M1.05 7.5h1"/>'
        '</pattern>'
        '</defs>')
# dash lengths: eight tiles of slightly different widths, each with its grout, each pair 1 wide
DASH = ".9 .1 .86 .14 .93 .07 .88 .12 .92 .08 .85 .15 .91 .09 .87 .13"
QUARTER_OPEN = '<g id="q" transform="translate(-25.95 -25.5)" fill="none" stroke-width=".9" stroke-dasharray="%s">' % DASH

# the missing tiles of a rejected token: a solid stroke ("26 0": no run is longer than 26)
PATCH_OPEN = '<path stroke="%s" stroke-width="1.1" stroke-dasharray="26 0" d="' % GROUND_REJECTED

TAIL = ('</g>'
        '<use href="#q" xlink:href="#q" transform="scale(-1 1)"/>'
        '<use href="#q" xlink:href="#q" transform="scale(1 -1)"/>'
        '<use href="#q" xlink:href="#q" transform="scale(-1 -1)"/>'
        # no fallback paint: "url(#s) none" removes the overlay in QtWebKit
        '<rect x="-26" y="-26" width="52" height="52" fill="url(#s)"/>'
        '<rect x="-26" y="-26" width="52" height="52" fill="url(#t)"/>'
        '</svg>')


def ground(colour):
    return '<rect x="-27" y="-27" width="54" height="54" fill="%s"/>' % colour


def border_colour(r, c):
    """Colour of a border cell: the ring is min(r, c), 0 outermost."""
    ring = min(r, c)
    if ring == 0:
        return CRIMSON if (r + c) % 2 else GOLD
    if ring == 1:
        return GOLD
    return LAPIS if (r + c) % 2 else GOLD


def runs_of(row_colours, r, c0):
    """Runs of equal colour in one row, as (colour, 'M{c} {r}h{len}') in left-to-right order."""
    out = []
    start = 0
    for k in range(1, len(row_colours) + 1):
        if k == len(row_colours) or row_colours[k] != row_colours[start]:
            out.append((row_colours[start], "M%d %dh%d" % (c0 + start, r, k - start)))
            start = k
    return out


def border_paths():
    """The border's path data per colour. The same for every token, so the contract stores it."""
    d = [""] * 6
    for r in range(Q):
        if r < BORDER:
            cells = [border_colour(r, c) for c in range(Q)]
        else:
            cells = [border_colour(r, c) for c in range(BORDER)]
        for colour, run in runs_of(cells, r, 0):
            d[colour] += run
    return d


def field_colours(bands):
    """The 23 x 23 field's colours from the network's bands (row-major list of 529)."""
    out = []
    for i in range(FIELD):
        row = []
        for j in range(FIELD):
            b = bands[i * FIELD + j]
            edge = (j > 0 and b != bands[i * FIELD + j - 1]) or (i > 0 and b != bands[(i - 1) * FIELD + j])
            row.append(INK if edge else BAND_COLOUR[b])
        out.append(row)
    return out


def field_paths(bands):
    d = [""] * 6
    for i, row in enumerate(field_colours(bands)):
        for colour, run in runs_of(row, BORDER + i, BORDER):
            d[colour] += run
    return d


def patch_path(seed):
    """Path data of the tiles a rejected token has lost. `seed` is the token's 32 bytes.

    There are up to 5 to 8 patches: no further patch is started once the patches so far
    have written 135 tiles (tiles written twice count twice; LOSS_LIMIT). Patch k is placed by h = SHA-256(seed, k): centre column
    h[0] mod 26, centre row h[1] mod 26, radius 2 + h[2] mod 4. Row t of the patch (t = 0
    at its top) is a run reaching `half` tiles left and right of the centre, where half is
    the width of a circle at that row, and each side is then moved by -1, 0, 1 or 2 tiles
    by two bits of h[3 + t], which makes the edge ragged. Runs are clipped to the quarter.
    Last, 16 single tiles are lost at (g[2i] mod 26, g[2i+1] mod 26), g = SHA-256(seed, 255);
    these are always lost and are not counted towards the 135.
    """
    d = ""
    lost = 0
    for k in range(5 + seed[31] % 4):
        if lost >= LOSS_LIMIT:
            break
        h = hashlib.sha256(seed + bytes([k])).digest()
        cx = h[0] % Q
        cy = h[1] % Q
        rad = 2 + h[2] % 4
        for t in range(2 * rad + 1):
            r = cy - rad + t
            if r < 0 or r >= Q:
                continue
            dy = t - rad
            half = isqrt(rad * rad - dy * dy)
            left = half + (h[3 + t] & 3) - 1
            right = half + ((h[3 + t] >> 2) & 3) - 1
            c0 = max(0, cx - left)
            c1 = min(Q - 1, cx + right)
            if c1 >= c0:
                d += "M%d %dh%d" % (c0, r, c1 - c0 + 1)
                lost += c1 - c0 + 1
    g = hashlib.sha256(seed + bytes([255])).digest()
    for i in range(16):
        d += "M%d %dh1" % (g[2 * i] % Q, g[2 * i + 1] % Q)
    return d


def svg(bands, trusted, seed):
    """A revealed token's image. `bands`: bands_quadrant of its client; `seed`: its 32-byte seed."""
    palette = TRUSTED if trusted else REJECTED
    border = border_paths()
    field = field_paths(bands)
    s = HEAD + ground(GROUND_TRUSTED if trusted else GROUND_REJECTED) + QUARTER_OPEN
    for colour in range(6):
        s += '<path stroke="%s" d="%s%s"/>' % (palette[colour], border[colour], field[colour])
    if not trusted:
        s += PATCH_OPEN + patch_path(seed) + '"/>'
    return (s + TAIL).encode()


PLACEHOLDER = ('<svg xmlns="http://www.w3.org/2000/svg" viewBox="-27 -27 54 54" width="1080" height="1080">'
               + ground(GROUND_TRUSTED)
               + '<path stroke="%s" stroke-width=".9" d="M-.95 -.5h.9M.05 -.5h.9M-.95 .5h.9M.05 .5h.9"/>' % TRUSTED[GOLD]
               + '</svg>')


def placeholder():
    """An unrevealed token's image: bare ground with four gold tiles at the centre. Kept short,
    so that reading an unrevealed token's metadata stays cheap."""
    return PLACEHOLDER.encode()


DESCRIPTION = ("One of 100 mosaics drawn on-chain, each from the weights one client submitted in a "
               "federated-learning round. 20 of the 100 clients submitted poisoned weights. The contract "
               "is not told which: its robust aggregation rule decides which tokens to trust.")


def token_uri(token_id, revealed, image, client=None, trusted=None):
    """The exact string tokenURI returns. `image` is svg(...) or placeholder(). For a revealed token give
    its client (0..99) and the verdict the image was drawn with; an unrevealed token has no traits."""
    import base64
    assert revealed == (client is not None) == (trusted is not None)
    traits = ('{"trait_type":"Client","value":"%d"},{"trait_type":"Verdict","value":"%s"}'
              % (client, "Trusted" if trusted else "Rejected")) if revealed else ""
    json = ('{"name":"Byzantine #%d%s","description":"%s","image":"data:image/svg+xml;base64,%s","attributes":[%s]}'
            % (token_id, "" if revealed else " (unrevealed)", DESCRIPTION, base64.b64encode(image).decode(), traits))
    return "data:application/json;base64," + base64.b64encode(json.encode()).decode()
