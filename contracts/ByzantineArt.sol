// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {ByzantineArtData} from "./ByzantineArtData.sol";

/// @title Byzantine — on-chain renderer
/// @notice Draws a token's mosaic as an SVG. Must produce exactly the bytes of
///         `svg` and `placeholder` in fl/render_reference.py, which is the specification.
/// @dev    Holds no state and reads none. The fixed text is in ByzantineArtData.sol.
///
/// HOW THE IMAGE IS BUILT
///  - One quarter of the mosaic is drawn and the SVG mirrors it three times.
///  - The quarter is 26 x 26 tiles: three rings of border, then the 23 x 23 field the
///    network draws. Cell (row r, column c), both 0..25, 0 at the outer edge.
///  - Tiles are dashed horizontal strokes, one path per colour. A run of n same-coloured
///    tiles in row r starting at column c is the text `M{c} {r}h{n}`.
///  - A field tile is ink where its band differs from the band to its left or above it.
///    Otherwise its colour comes from BAND_COLOUR.
///  - A rejected token uses the tarnished colours and loses tiles: up to 5 to 8 ragged
///    round patches and 16 single tiles, placed by SHA-256 hashes of the token's seed.
///    No further patch is started once the patches so far have written 135 tiles (tiles
///    written twice count twice). The 16 single tiles are always lost and are not counted.
///    Where tiles are missing the ground shows, with the faint overlay still over it.
abstract contract ByzantineArt is ByzantineArtData {
    uint256 private constant Q = 26; // tiles per side of the quarter
    uint256 private constant BORDER = 3; // border rings
    uint256 private constant FIELD = 23; // the network's quarter
    uint256 private constant COLOURS = 6;
    uint256 private constant INK = 5;
    uint256 private constant NONE = 6; // no colour: ends the last run of a row

    /// The longest run text is nine bytes, for example `M10 25h16`.
    uint256 private constant RUN_MAX = 9;
    /// Room for every field cell to be a run of its own, whatever the weights are.
    uint256 private constant FIELD_CAP = FIELD * FIELD * RUN_MAX;
    /// At most 8 patches of at most 11 rows, and 16 single tiles.
    uint256 private constant PATCH_CAP = (8 * 11 + 16) * RUN_MAX;
    /// No further patch is started once the patches have written this many tiles (LOSS_LIMIT in the reference).
    uint256 private constant LOSS_LIMIT = 135;

    /// @dev A revealed token's image.
    /// @param bands The 529 colour bands of the token's client, row-major (ByzantineModel._bandsQuadrant).
    /// @param trusted The rule's current verdict on the token.
    /// @param seed The token's seed. Used only for a rejected token's missing tiles.
    function _svg(bytes memory bands, bool trusted, bytes32 seed) internal pure returns (bytes memory) {
        bytes[6] memory field = _fieldPaths(bands);
        bytes memory first = abi.encodePacked(
            HEAD,
            trusted ? GROUND_TRUSTED : GROUND_REJECTED,
            QUARTER_OPEN,
            _path(trusted ? TRUSTED_0 : REJECTED_0, BORDER_0, field[0]),
            _path(trusted ? TRUSTED_1 : REJECTED_1, BORDER_1, field[1]),
            _path(trusted ? TRUSTED_2 : REJECTED_2, BORDER_2, field[2])
        );
        bytes memory second = abi.encodePacked(
            _path(trusted ? TRUSTED_3 : REJECTED_3, BORDER_3, field[3]),
            _path(trusted ? TRUSTED_4 : REJECTED_4, BORDER_4, field[4]),
            _path(trusted ? TRUSTED_5 : REJECTED_5, BORDER_5, field[5])
        );
        if (trusted) return abi.encodePacked(first, second, TAIL);
        return abi.encodePacked(first, second, PATCH_OPEN, _patchPath(seed), '"/>', TAIL);
    }

    /// @dev An unrevealed token's image: bare ground with four gold tiles at the centre.
    /// One short fixed text, so that an unrevealed token's metadata is cheap to read.
    function _placeholder() internal pure returns (bytes memory) {
        return bytes(PLACEHOLDER);
    }

    /// One colour's path: its border runs, which are the same for every token, then its field runs.
    function _path(string memory colour, string memory border, bytes memory field) private pure returns (bytes memory) {
        return abi.encodePacked('<path stroke="', colour, '" d="', border, field, '"/>');
    }

    /// The colour (0..5) of field cell (i, j), both 0..22.
    function _colourAt(bytes memory bands, uint256 i, uint256 j) private pure returns (uint256) {
        uint256 k = i * FIELD + j;
        bytes1 b = bands[k];
        if (j != 0 && bands[k - 1] != b) return INK;
        if (i != 0 && bands[k - FIELD] != b) return INK;
        return uint8(BAND_COLOUR[uint8(b)]);
    }

    /// The field's run texts, one buffer per colour, rows top to bottom and runs left to right.
    function _fieldPaths(bytes memory bands) private pure returns (bytes[6] memory out) {
        assert(bands.length == FIELD * FIELD);
        uint256[6] memory ptr; // next byte to write in each colour's buffer
        uint256[6] memory end; // first byte past each buffer
        for (uint256 colour; colour < COLOURS; ++colour) {
            bytes memory buf = new bytes(FIELD_CAP);
            uint256 start;
            assembly ("memory-safe") {
                start := add(buf, 32)
            }
            out[colour] = buf;
            ptr[colour] = start;
            end[colour] = start + FIELD_CAP;
        }
        for (uint256 i; i < FIELD; ++i) {
            uint256 from; // column the current run starts at
            uint256 current = _colourAt(bands, i, 0);
            for (uint256 j = 1; j <= FIELD; ++j) {
                uint256 colour = j < FIELD ? _colourAt(bands, i, j) : NONE;
                if (colour != current) {
                    ptr[current] = _writeRun(ptr[current], end[current], BORDER + from, BORDER + i, j - from);
                    from = j;
                    current = colour;
                }
            }
        }
        for (uint256 colour; colour < COLOURS; ++colour) {
            _setLength(out[colour], ptr[colour]);
        }
    }

    /// The run texts of the tiles a rejected token has lost.
    ///
    /// Patch k of 5 + seed[31] mod 4 is placed by h = SHA-256(seed, k): centre column
    /// h[0] mod 26, centre row h[1] mod 26, radius 2 + h[2] mod 4. Row t of the patch,
    /// t = 0 at its top, reaches `half` tiles left and right of the centre, `half` being a
    /// circle's width at that row; each side is then moved by -1, 0, 1 or 2 tiles by two
    /// bits of h[3 + t]. Runs are clipped to the quarter. No further patch is started once
    /// the patches so far have written 135 tiles (tiles written twice count twice), so there
    /// may be fewer than 5 + seed[31] mod 4 of them. Last, 16 single tiles are lost at
    /// (g[2i] mod 26, g[2i + 1] mod 26), g = SHA-256(seed, 255); these are always lost and
    /// are not counted towards the 135.
    function _patchPath(bytes32 seed) private pure returns (bytes memory out) {
        out = new bytes(PATCH_CAP);
        uint256 ptr;
        assembly ("memory-safe") {
            ptr := add(out, 32)
        }
        uint256 end = ptr + PATCH_CAP;
        uint256 patches = 5 + (uint8(seed[31]) % 4);
        uint256 lost; // tiles the patches have written so far
        for (uint256 k; k < patches && lost < LOSS_LIMIT; ++k) {
            bytes32 h = sha256(abi.encodePacked(seed, uint8(k)));
            int256 cx = int256(uint256(uint8(h[0])) % Q);
            int256 cy = int256(uint256(uint8(h[1])) % Q);
            int256 rad = int256(2 + (uint256(uint8(h[2])) % 4));
            for (int256 t; t <= 2 * rad; ++t) {
                int256 r = cy - rad + t;
                if (r < 0 || r >= int256(Q)) continue;
                int256 dy = t - rad;
                int256 half = int256(_isqrt(uint256(rad * rad - dy * dy)));
                uint256 v = uint8(h[uint256(3 + t)]);
                int256 c0 = cx - (half + int256(v & 3) - 1);
                int256 c1 = cx + (half + int256((v >> 2) & 3) - 1);
                if (c0 < 0) c0 = 0;
                if (c1 > int256(Q) - 1) c1 = int256(Q) - 1;
                if (c1 >= c0) {
                    ptr = _writeRun(ptr, end, uint256(c0), uint256(r), uint256(c1 - c0 + 1));
                    lost += uint256(c1 - c0 + 1);
                }
            }
        }
        bytes32 g = sha256(abi.encodePacked(seed, uint8(255)));
        for (uint256 i; i < 16; ++i) {
            ptr = _writeRun(ptr, end, uint256(uint8(g[2 * i])) % Q, uint256(uint8(g[2 * i + 1])) % Q, 1);
        }
        _setLength(out, ptr);
    }

    /// floor(sqrt(n)) for the small n used here (at most 25).
    function _isqrt(uint256 n) private pure returns (uint256 s) {
        while ((s + 1) * (s + 1) <= n) ++s;
    }

    /// Writes `M{c} {r}h{n}` at `ptr` and returns the position after it. `end` is the first
    /// byte past the buffer. Refuses to write past it, and refuses numbers that are not one
    /// or two digits. Only the bytes of the text are written.
    function _writeRun(uint256 ptr, uint256 end, uint256 c, uint256 r, uint256 n) private pure returns (uint256) {
        assert(ptr + RUN_MAX <= end);
        assert(c < Q && r < Q && n != 0 && c + n <= Q);
        assembly ("memory-safe") {
            function digits(p, v) -> q {
                q := p
                if gt(v, 9) {
                    mstore8(q, add(48, div(v, 10)))
                    q := add(q, 1)
                }
                mstore8(q, add(48, mod(v, 10)))
                q := add(q, 1)
            }
            mstore8(ptr, 0x4d) // M
            ptr := digits(add(ptr, 1), c)
            mstore8(ptr, 0x20) // space
            ptr := digits(add(ptr, 1), r)
            mstore8(ptr, 0x68) // h
            ptr := digits(add(ptr, 1), n)
        }
        return ptr;
    }

    /// Shortens `buf` to end at `ptr`, which must lie within it.
    function _setLength(bytes memory buf, uint256 ptr) private pure {
        uint256 start;
        assembly ("memory-safe") {
            start := add(buf, 32)
        }
        assert(ptr >= start && ptr - start <= buf.length);
        assembly ("memory-safe") {
            mstore(buf, sub(ptr, start))
        }
    }
}
