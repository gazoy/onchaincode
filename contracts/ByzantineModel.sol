// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {ByzantineTables} from "./ByzantineTables.sol";

/// @title Byzantine — on-chain model
/// @notice The neural network, mosaic bands and Byzantine-robust aggregation rule.
///         Must reproduce fl/reference.py exactly. Integer arithmetic only:
///         `/` truncates toward zero and `>>` on signed values is arithmetic, as in the reference.
/// @dev    Holds no token logic. Minting and reveal are in Byzantine.sol.
contract ByzantineModel is ByzantineTables {
    uint256 internal constant T = 46; // tiles per side
    uint256 internal constant HALF = 23; // one quadrant; the mosaic is mirror-symmetric
    uint256 internal constant NB = 10; // colour bands
    uint256 internal constant IN = 5;
    uint256 internal constant H = 8;
    uint256 internal constant P = 129; // weights per client
    uint256 internal constant N = 100; // clients
    uint256 internal constant K_MAD = 6;
    uint256 internal constant MIN_QUORUM = 5;

    /// @notice Data contract whose code is 0x00 followed by N * P int8 weights.
    /// It can do nothing and cannot send anything on: ETH or tokens sent to it are lost.
    address public immutable weightStore;

    error BadWeightsLength();
    error BadWeightsHash();
    error StoreDeployFailed();
    error NoClients();
    error BadClient();
    error TooManyClients();

    constructor(bytes memory weights) {
        if (weights.length != N * P) revert BadWeightsLength();
        // Only the published weights can be deployed: see WEIGHTS_SHA256 in ByzantineTables.sol.
        if (sha256(weights) != WEIGHTS_SHA256) revert BadWeightsHash();
        // init code: PUSH2 size, DUP1, PUSH1 12, PUSH1 0, CODECOPY, PUSH1 0, RETURN; then STOP + data
        bytes memory init = abi.encodePacked(hex"61", uint16(weights.length + 1), hex"80600c6000396000f3", hex"00", weights);
        address a;
        assembly ("memory-safe") {
            a := create(0, add(init, 32), mload(init))
        }
        if (a == address(0)) revert StoreDeployFailed();
        weightStore = a;
    }

    // ------------------------------------------------------------------ views

    /// @notice Colour bands (0..9) of the top-left quadrant of one client's mosaic, row-major.
    /// @param client A client number, 0 to 99. This is NOT a token id: a token's client is
    ///        whatever its reveal drew, and no token holds a client until it is revealed.
    function bandsQuadrantOf(uint256 client) public view returns (bytes memory) {
        if (client >= N) revert BadClient();
        address a = weightStore;
        bytes memory one = new bytes(P);
        uint256 offset = 1 + client * P;
        assembly ("memory-safe") {
            extcodecopy(a, add(one, 32), offset, 129)
        }
        int256[] memory w = new int256[](P);
        unchecked {
            for (uint256 c; c < P; ++c) w[c] = int256(int8(uint8(one[c])));
        }
        return _bandsQuadrant(w);
    }

    /// @notice Robust rule over the given clients. `trusted[k]` is 1 if clients[k] is trusted.
    ///         `consensus` is the P int8 weights of the mean of the trusted clients.
    /// @param clients Client numbers, 0 to 99, at most 100 of them; not token ids. The answer
    ///        is for exactly the list given, in the order given, repeats included. It says
    ///        nothing about the collection unless the list is the revealed tokens' clients.
    function aggregate(uint256[] memory clients) public view returns (bytes memory trusted, bytes memory consensus) {
        int256[] memory cw;
        (trusted, cw) = _aggregate(clients);
        consensus = new bytes(P);
        unchecked {
            for (uint256 c; c < P; ++c) consensus[c] = bytes1(uint8(int8(cw[c])));
        }
    }

    /// @notice Quadrant bands of the consensus mosaic for the given clients.
    /// @param clients Client numbers, 0 to 99, not token ids; see `aggregate`.
    function consensusBandsQuadrant(uint256[] memory clients) public view returns (bytes memory) {
        (, int256[] memory cw) = _aggregate(clients);
        return _bandsQuadrant(cw);
    }

    // -------------------------------------------------------------- internals

    /// One client's 129 weights, widened, from the weight store's contents.
    function _clientWeights(bytes memory all, uint256 client) internal pure returns (int256[] memory w) {
        assert(client < N && all.length == N * P);
        w = new int256[](P);
        unchecked {
            uint256 base = client * P;
            for (uint256 c; c < P; ++c) w[c] = int256(int8(uint8(all[base + c])));
        }
    }

    function _allWeights() internal view returns (bytes memory w) {
        address a = weightStore;
        uint256 n = N * P;
        w = new bytes(n);
        assembly ("memory-safe") {
            extcodecopy(a, add(w, 32), 1, n)
        }
    }

    /// The robust rule. The two heavy loops are in assembly for the same reason as
    /// `_bandsQuadrant`; they follow `aggregate` in fl/reference.py step for step.
    function _aggregate(uint256[] memory clients) internal view returns (bytes memory trusted, int256[] memory consensus) {
        bytes memory all;
        (trusted, all) = _verdicts(clients);
        consensus = _consensus(clients, trusted, all);
    }

    /// Which of the given clients the rule trusts: byte k is 1 if clients[k] is trusted.
    /// Also returns the weight store's contents, so a caller needing the consensus
    /// does not read it twice.
    function _verdicts(uint256[] memory clients) internal view returns (bytes memory trusted, bytes memory all) {
        uint256 n = clients.length;
        if (n == 0) revert NoClients();
        if (n > N) revert TooManyClients(); // the one-byte counters below hold at most 255
        for (uint256 k; k < n; ++k) if (clients[k] >= N) revert BadClient();
        all = _allWeights();
        int256[] memory med = new int256[](P);
        uint256[] memory dist = new uint256[](n);
        bytes memory cnt = new bytes(256); // how many clients hold each of the 256 weight values
        trusted = new bytes(n);
        uint256 target = (n - 1) / 2;
        assembly ("memory-safe") {
            let ap := add(all, 32)
            let cp := add(clients, 32)
            let np := add(cnt, 32)
            let mp := add(med, 32)
            let dp := add(dist, 32)
            // coordinate-wise lower median, by counting (weights are int8)
            for { let c := 0 } lt(c, 129) { c := add(c, 1) } {
                for { let z := 0 } lt(z, 256) { z := add(z, 32) } { mstore(add(np, z), 0) }
                let col := add(ap, c)
                for { let k := 0 } lt(k, n) { k := add(k, 1) } {
                    // the weight byte with its sign bit flipped, so unsigned order is signed order
                    let slot := add(np, xor(byte(0, mload(add(col, mul(mload(add(cp, mul(k, 32))), 129)))), 0x80))
                    mstore8(slot, add(byte(0, mload(slot)), 1))
                }
                let run := 0
                let v := 0
                // skip whole words of empty counters; some counter is non-zero because n > 0
                for {} iszero(mload(add(np, v))) {} { v := add(v, 32) }
                for {} 1 {} {
                    run := add(run, byte(0, mload(add(np, v))))
                    if gt(run, target) { break }
                    v := add(v, 1)
                }
                mstore(add(mp, mul(c, 32)), sub(v, 128))
            }
            // L1 distance of each client to the median
            for { let k := 0 } lt(k, n) { k := add(k, 1) } {
                let row := add(ap, mul(mload(add(cp, mul(k, 32))), 129))
                let d := 0
                for { let c := 0 } lt(c, 129) { c := add(c, 1) } {
                    let diff := sub(signextend(0, byte(0, mload(add(row, c)))), mload(add(mp, mul(c, 32))))
                    if slt(diff, 0) { diff := sub(0, diff) }
                    d := add(d, diff)
                }
                mstore(add(dp, mul(k, 32)), d)
            }
        }
        // reject beyond median + K_MAD * MAD
        uint256 thr = type(uint256).max;
        if (n >= MIN_QUORUM) {
            uint256 dm = _lowerMedian(dist);
            uint256[] memory dev = new uint256[](n);
            unchecked {
                for (uint256 k; k < n; ++k) dev[k] = dist[k] > dm ? dist[k] - dm : dm - dist[k];
            }
            thr = dm + K_MAD * _lowerMedian(dev);
        }
        assembly ("memory-safe") {
            let dp := add(dist, 32)
            let tp := add(trusted, 32)
            for { let k := 0 } lt(k, n) { k := add(k, 1) } {
                if iszero(gt(mload(add(dp, mul(k, 32))), thr)) { mstore8(add(tp, k), 1) }
            }
        }
    }

    /// Mean of the trusted clients' weights, truncated toward zero. At least one client
    /// is always trusted, because the threshold is never below the median distance.
    function _consensus(
        uint256[] memory clients,
        bytes memory trusted,
        bytes memory all
    ) internal pure returns (int256[] memory consensus) {
        uint256 n = clients.length;
        consensus = new int256[](P);
        assembly ("memory-safe") {
            let ap := add(all, 32)
            let cp := add(clients, 32)
            let tp := add(trusted, 32)
            let sp := add(consensus, 32)
            let kept := 0
            for { let k := 0 } lt(k, n) { k := add(k, 1) } {
                if byte(0, mload(add(tp, k))) {
                    kept := add(kept, 1)
                    let row := add(ap, mul(mload(add(cp, mul(k, 32))), 129))
                    for { let c := 0 } lt(c, 129) { c := add(c, 1) } {
                        let s := add(sp, mul(c, 32))
                        mstore(s, add(mload(s), signextend(0, byte(0, mload(add(row, c))))))
                    }
                }
            }
            for { let c := 0 } lt(c, 129) { c := add(c, 1) } {
                let s := add(sp, mul(c, 32))
                mstore(s, sdiv(mload(s), kept))
            }
        }
    }

    /// @dev Lower median: element (n-1)/2 of the sorted values, by insertion sort into
    ///      a copy. `vals` is not modified and must not be empty.
    function _lowerMedian(uint256[] memory vals) internal pure returns (uint256 m) {
        uint256 n = vals.length;
        uint256[] memory sorted = new uint256[](n);
        assembly ("memory-safe") {
            let vp := add(vals, 32)
            let sp := add(sorted, 32)
            for { let i := 0 } lt(i, n) { i := add(i, 1) } {
                let x := mload(add(vp, mul(i, 32)))
                let j := add(sp, mul(i, 32))
                for {} gt(j, sp) {} {
                    let prev := mload(sub(j, 32))
                    if iszero(gt(prev, x)) { break }
                    mstore(j, prev)
                    j := sub(j, 32)
                }
                mstore(j, x)
            }
            m := mload(add(sp, mul(div(sub(n, 1), 2), 32)))
        }
    }

    /// The network over the top-left quadrant. Written in assembly because the plain
    /// Solidity version cost more gas than one call is allowed (16,777,216); the
    /// arithmetic is the same, step for step, as `forward` and `features` in
    /// fl/reference.py, and test/00-model.test.js compares the two for every client.
    ///
    /// Layout of `w` (129 words): W1[p][q] at p*8+q (p<5), b1 at 40+q, W2[p][q] at
    /// 48+p*8+q (p<8), b2 at 112+q, W3 at 120+p, b3 at 128.
    ///
    /// No step can overflow: |weight| <= 128, |input| <= 127, at most 9 terms.
    function _bandsQuadrant(int256[] memory w) internal pure returns (bytes memory out) {
        out = new bytes(HALF * HALF);
        bytes memory tanhT = TANH;
        bytes memory sinT = SIN;
        // scratch words: features 0..4, layer-1 outputs 5..12, layer-2 outputs 13..20
        int256[] memory scratch = new int256[](21);
        assembly ("memory-safe") {
            function clip8(v) -> r {
                r := v
                if slt(v, sub(0, 128)) { r := sub(0, 128) }
                if sgt(v, 127) { r := 127 }
            }
            // sum of five weights (one every 8 words from wq) times five inputs (consecutive from xp)
            function dot5(wq, xp) -> acc {
                acc := mul(mload(wq), mload(xp))
                acc := add(acc, mul(mload(add(wq, 256)), mload(add(xp, 32))))
                acc := add(acc, mul(mload(add(wq, 512)), mload(add(xp, 64))))
                acc := add(acc, mul(mload(add(wq, 768)), mload(add(xp, 96))))
                acc := add(acc, mul(mload(add(wq, 1024)), mload(add(xp, 128))))
            }
            // the same for three
            function dot3(wq, xp) -> acc {
                acc := mul(mload(wq), mload(xp))
                acc := add(acc, mul(mload(add(wq, 256)), mload(add(xp, 32))))
                acc := add(acc, mul(mload(add(wq, 512)), mload(add(xp, 64))))
            }
            let wp := add(w, 32)
            let fp := add(scratch, 32)
            let h1p := add(fp, 160)
            let h2p := add(h1p, 256)
            let tt := add(tanhT, 32)
            let st := add(sinT, 32)
            let op := add(out, 32)
            for { let i := 0 } lt(i, 23) { i := add(i, 1) } {
                let y := sdiv(mul(sub(add(mul(2, i), 1), 46), 127), 46)
                let y2 := mul(y, y)
                for { let j := 0 } lt(j, 23) { j := add(j, 1) } {
                    {
                        let x := sdiv(mul(sub(add(mul(2, j), 1), 46), 127), 46)
                        let x2 := mul(x, x)
                        let r2 := add(x2, y2)
                        // r = floor(sqrt(r2 / 2)), by Newton's method from above
                        let n := div(r2, 2)
                        let r := n
                        if n {
                            let k := div(add(n, 1), 2)
                            for {} lt(k, r) {} {
                                r := k
                                k := div(add(r, div(n, r)), 2)
                            }
                        }
                        if slt(x, 0) { x := sub(0, x) }
                        mstore(fp, x)
                        let ay := y
                        if slt(ay, 0) { ay := sub(0, ay) }
                        mstore(add(fp, 32), ay)
                        mstore(add(fp, 64), r)
                        // r^4 * cos(4 * theta) = x^4 - 6 x^2 y^2 + y^4
                        let num := add(sub(mul(x2, x2), mul(6, mul(x2, y2))), mul(y2, y2))
                        mstore(add(fp, 96), sdiv(mul(num, r), mul(r2, r2)))
                        mstore(add(fp, 128), 127)
                    }
                    // layer 1: unit q reads W1[.][q] at wq + p*256 and its bias at wq + 1280
                    for { let q := 0 } lt(q, 8) { q := add(q, 1) } {
                        let wq := add(wp, mul(q, 32))
                        let acc := add(mul(mload(add(wq, 1280)), 127), dot5(wq, fp))
                        mstore(add(h1p, mul(q, 32)), signextend(0, byte(0, mload(add(tt, add(clip8(sar(7, acc)), 128))))))
                    }
                    // layer 2: unit q reads W2[.][q] at wq + p*256 and its bias at wq + 2048
                    for { let q := 0 } lt(q, 8) { q := add(q, 1) } {
                        let wq := add(wp, mul(add(48, q), 32))
                        let acc := add(mul(mload(add(wq, 2048)), 127), add(dot5(wq, h1p), dot3(add(wq, 1280), add(h1p, 160))))
                        mstore(add(h2p, mul(q, 32)), signextend(0, byte(0, mload(add(st, add(clip8(sar(7, acc)), 128))))))
                    }
                    // output: W3 at words 120..127, bias at word 128
                    let a := mul(mload(add(wp, 4096)), 127)
                    for { let p := 0 } lt(p, 8) { p := add(p, 1) } {
                        a := add(a, mul(mload(add(wp, mul(add(120, p), 32))), mload(add(h2p, mul(p, 32)))))
                    }
                    a := clip8(sar(5, a))
                    mstore8(add(op, add(mul(i, 23), j)), shr(8, mul(add(a, 128), 10)))
                }
            }
        }
    }
}
