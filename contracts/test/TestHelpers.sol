// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

// Test-only contracts. None of these is deployed with the collection.

import {Byzantine} from "../Byzantine.sol";

interface IERC721Receiver {
    function onERC721Received(address, address, uint256, bytes calldata) external returns (bytes4);
}

/// Accepts tokens and does nothing else.
contract GoodReceiver is IERC721Receiver {
    function onERC721Received(address, address, uint256, bytes calldata) external pure returns (bytes4) {
        return IERC721Receiver.onERC721Received.selector;
    }
}

/// Has no receiver hook, so it cannot safely hold tokens.
contract NoReceiver {}

/// Re-enters mint() and reveal() from inside the receiver hook.
contract Reenterer is IERC721Receiver {
    Byzantine public fed;
    uint256 public depth;
    uint256 public maxDepth;

    function attack(Byzantine fed_, uint256 maxDepth_) external payable {
        fed = fed_;
        maxDepth = maxDepth_;
        depth = 0;
        fed.mint{value: fed.price()}();
    }

    function onERC721Received(address, address, uint256, bytes calldata) external returns (bytes4) {
        if (depth < maxDepth) {
            ++depth;
            fed.reveal();
            fed.mint{value: fed.price()}();
        }
        return IERC721Receiver.onERC721Received.selector;
    }

    receive() external payable {}
}

/// Tries to learn its token's seed during the mint and records what it saw.
contract Peeker is IERC721Receiver {
    bytes32 public seenSeed;
    uint256 public seenRevealed;
    uint256 public seenId;

    function go(Byzantine fed) external payable {
        fed.mint{value: fed.price()}();
    }

    function onERC721Received(address, address, uint256 id, bytes calldata) external returns (bytes4) {
        Byzantine fed = Byzantine(msg.sender);
        seenId = id;
        seenSeed = fed.seedOf(id);
        seenRevealed = fed.revealed();
        return IERC721Receiver.onERC721Received.selector;
    }
}

/// Deploys the collection from a contract that cannot receive ETH.
contract Factory {
    Byzantine public fed;

    function deploy(uint256 price, address founder, bytes calldata weights) external {
        fed = new Byzantine(price, founder, weights);
    }

    function withdrawTo(address payable to) external {
        fed.withdraw(to);
    }

    function handOver(address to) external {
        fed.transferOwnership(to);
    }
}

/// Exposes the renderer on its own, so tests can draw any client with a chosen verdict and seed.
contract ArtHarness is Byzantine {
    constructor(uint256 price_, address founder_, bytes memory weights_) Byzantine(price_, founder_, weights_) {}

    function svgOf(uint256 client, bool trusted, bytes32 seed) external view returns (bytes memory) {
        return _svg(bandsQuadrantOf(client), trusted, seed);
    }

    function svgOfBands(bytes memory bands, bool trusted, bytes32 seed) external pure returns (bytes memory) {
        return _svg(bands, trusted, seed);
    }

    function placeholderSvg() external pure returns (bytes memory) {
        return _placeholder();
    }
}

/// Measures the gas reads use, from inside a read call.
contract GasMeter {
    function bandsGas(Byzantine byz, uint256 client) external view returns (uint256 used, bytes32 hash) {
        uint256 before = gasleft();
        bytes memory bands = byz.bandsQuadrantOf(client);
        used = before - gasleft();
        hash = sha256(bands);
    }

    function verdictsGas(Byzantine byz) external view returns (uint256 used, bytes memory trusted) {
        uint256 before = gasleft();
        trusted = byz.verdicts();
        used = before - gasleft();
    }

    function tokenURIGas(Byzantine byz, uint256 id) external view returns (uint256 used, bytes32 hash, uint256 length) {
        uint256 before = gasleft();
        string memory uri = byz.tokenURI(id);
        used = before - gasleft();
        hash = sha256(bytes(uri));
        length = bytes(uri).length;
    }

    /// The two reads a token's image needs, in ONE call: the verdicts and one mosaic's bands.
    function bothGas(Byzantine byz, uint256 client) external view returns (uint256 used, bytes memory trusted, bytes32 hash) {
        uint256 before = gasleft();
        trusted = byz.verdicts();
        bytes memory bands = byz.bandsQuadrantOf(client);
        used = before - gasleft();
        hash = sha256(bands);
    }
}

/// Stands in for the EIP-2935 history contract in tests. Tests place this
/// code at the real address and load it with the hashes they want served.
contract FakeHistory {
    mapping(uint256 => bytes32) public stored;

    function put(uint256 n, bytes32 h) external {
        stored[n] = h;
    }

    fallback(bytes calldata data) external returns (bytes memory) {
        if (msg.sender == 0xffffFFFfFFffffffffffffffFfFFFfffFFFfFFfE) return "";
        require(data.length == 32, "calldata");
        uint256 n = abi.decode(data, (uint256));
        require(n < block.number && block.number - n <= 8191, "window");
        return abi.encode(stored[n]);
    }
}

/// A misbehaving stand-in for the history contract: answers every call with
/// `len` bytes, all of them 0x11.
contract OddHistory {
    uint256 public len;

    function setLen(uint256 len_) external {
        len = len_;
    }

    fallback() external {
        uint256 n = len;
        assembly {
            for { let i := 0 } lt(i, n) { i := add(i, 32) } {
                mstore(i, 0x1111111111111111111111111111111111111111111111111111111111111111)
            }
            return(0, n)
        }
    }
}
