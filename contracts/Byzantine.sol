// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {ERC721} from "@openzeppelin/contracts/token/ERC721/ERC721.sol";
import {Ownable, Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {Base64} from "@openzeppelin/contracts/utils/Base64.sol";
import {Strings} from "@openzeppelin/contracts/utils/Strings.sol";
import {ByzantineModel} from "./ByzantineModel.sol";
import {ByzantineArt} from "./ByzantineArt.sol";

/// @title Byzantine
/// @notice 100 mosaics, each drawn by the weights one client submitted in a
/// federated-learning round. 20 of the 100 clients were Byzantine and
/// submitted poisoned weights. The contract is not told which. It runs a
/// robust aggregation rule over the revealed tokens and decides which to trust.
/// Tokens 1 to 20 are minted to the founder at deployment. Tokens 21 to 100
/// are minted by the public.
///
/// CARRIED OVER FROM Federation.sol. The mint, reveal, re-anchoring, held-hash,
/// withdrawal and ownership code comes from that contract. Every difference:
///   - The base model, its seed and its event are removed, including the
///     token-1 step in `reveal` that fixed it.
///   - Federation's weight generation, network and drawing are removed, with
///     its reads `sharedGlyph` and `glyphOf`. The model is inherited from
///     ByzantineModel instead.
///   - The constructor also takes the weights, which must match the published
///     hash, and fills the list of unassigned clients.
///   - `_fix` checks the token's turn first, then draws the token's client
///     from the unassigned clients, without replacement.
///   - `reveal` notes how many tokens were revealed before the call and emits
///     `BatchMetadataUpdate(1, that many)`, a new event, when it reveals more.
///   - `clientOf`, `trustedOf` and `verdicts` replace Federation's
///     `weightsOf` and `sharedWeights`.
///   - `tokenURI` keeps Federation's shape (a placeholder until the token is
///     revealed, then metadata with the image embedded) but the image is drawn
///     by ByzantineArt from the token's client, its verdict and its seed.
///
/// THE IMAGE. A revealed token's image depends on three things: the client it
/// holds, which never changes; its seed, which never changes; and the rule's
/// verdict on it, which can change each time another token is revealed and is
/// final once all 100 are (limit 5). A trusted token is drawn in full colour.
/// A rejected token is drawn tarnished with tiles missing. Which tiles are
/// missing is fixed by the token's seed. No rejected token loses more than 275
/// of the 676 tiles of its quarter. So an image can switch between the two
/// looks until the collection is fully revealed. The metadata carries two
/// attributes for a revealed token: the client it holds, which never changes,
/// and the rule's current verdict, which changes when the image does.
///
/// REVEAL. A token's client is not fixed when it is minted. Its seed comes
/// from the hash of the block after its anchor block, so a minter cannot see
/// or choose the seed while minting. The clients not yet assigned are public,
/// though, so the odds are known to everyone, and the last token's client is
/// certain before it is minted (limit 6). A token's anchor block is the block
/// it was minted in, or the block it was last re-anchored in. Anyone may call
/// `reveal`, which fixes the seed of every waiting token whose block hash can
/// be read, or holds that hash if a token ahead of it is still waiting. A
/// fixed seed never changes, short of a chain reorganisation deep enough to
/// undo the reveal itself.
///
/// ASSIGNMENT. Tokens are revealed in order of id. When a token is revealed,
/// its seed picks one client from those not yet assigned, so every client is
/// held by exactly one token once all 100 are revealed. The pick is
/// seed mod (clients left); the bias from the modulo is below 2^-248.
///
/// Public minting stays closed until all 20 founder tokens are revealed. This
/// gate is kept from Federation, where it protected the base model. Nothing
/// here depends on it.
///
/// A block hash can be read for 256 blocks directly and, on chains with the
/// EIP-2935 history contract, for 8191 blocks (about 27 hours on Ethereum).
/// A token nobody reveals in that time is re-anchored to the current block
/// and gets a different seed. Every re-anchoring emits `Reanchored`, so a
/// re-rolled token is visible on-chain.
///
/// LIMITS OF THIS FAIRNESS, stated plainly:
///   1. Whoever builds the block after an anchor block can try different
///      block contents until the hash suits them, and so can choose the
///      clients of the tokens anchored to the block before it. For the block
///      after deployment that includes all 20 founder tokens. The stored
///      weights and the published roles are public, so such a builder knows
///      which clients are loyal and which are traitors.
///   2. A waiting token's seed is public before it is revealed. One block
///      after its anchor, anyone can compute its client off-chain, provided
///      every token ahead of it is revealed or computable too. Someone who
///      does can buy or sell "unrevealed" tokens knowing what they are. That
///      computation holds unless a token ahead of it is re-anchored (limit 3).
///   3. If nobody at all calls `reveal` for the whole window, a holder can
///      let a seed they dislike expire and get another. It leaves a trace:
///      a `Reanchored` event for that token. A held hash fixes a waiting
///      token's seed, not its client: when a token ahead of it is
///      re-anchored and draws a different client, the clients left for the
///      tokens behind it change, so some of them can end up with a different
///      client too (about 1 in 40 of them per re-roll, in simulation).
///      Anyone, including any holder, can call `reveal` in time to prevent
///      all of this.
///   4. The deployer can deploy more than once and keep the deployment whose
///      founder tokens they prefer. Nothing on-chain links the discarded
///      deployments to the kept one.
///   5. A token's verdict is not fixed until all 100 tokens are revealed.
///      The rule runs over the revealed tokens only, so a verdict can change
///      each time another token is revealed. Nothing obliges anyone to mint
///      the rest, and there is no end date, so a verdict, and the `Verdict`
///      attribute, can stay open for ever.
///   6. The clients not yet assigned are public, and so is the verdict each
///      client will have once all 100 are revealed, because that depends only
///      on the stored weights. The odds of each mint are therefore public and
///      move during the mint. Someone who mints only when the odds suit them
///      does better than someone who does not look. The last token's client
///      is certain before it is minted, and the last few are nearly so. If
///      nobody wants what is left, the last tokens may never be minted, and
///      then no verdict ever becomes final (limit 5). The owner receives the
///      mint payments, so the owner can mint at no net cost beyond gas.
/// After deployment nobody can change the price, the supply, the weights or
/// the rule. The owner can only withdraw proceeds and hand over ownership.
/// The owner can also mint, like anyone else, and gets that payment back.
///
/// TRUST IN THE HISTORY CONTRACT. For blocks older than 256, the hash is
/// whatever the code at the EIP-2935 address returns. On Ethereum mainnet and
/// Sepolia that is a system contract nobody controls. On another chain,
/// whoever controls that address could choose seeds. Deploy only where it is
/// the real system contract or has no code.
contract Byzantine is ERC721, Ownable2Step, ByzantineModel, ByzantineArt {
    using Strings for uint256;

    /// The EIP-2935 contract that serves older block hashes. Given a block
    /// number as 32 bytes it returns that block's hash, or reverts if the
    /// block is outside its window.
    address private constant HISTORY = 0x0000F90827F1C53a10cb7A02335B175320002935;
    uint256 private constant HISTORY_GAS = 50_000;

    uint256 public constant MAX_SUPPLY = 100;
    /// @notice Tokens 1 to 20, minted to the founder when the contract is deployed.
    uint256 public constant FOUNDER_SUPPLY = 20;

    /// @notice Price of one public mint, in wei. Set at deployment.
    uint256 public immutable price;

    uint256 public totalSupply;
    /// @notice Tokens 1..revealed have their seeds. Tokens are revealed in order.
    uint256 public revealed;
    /// @notice Seed of each revealed token.
    mapping(uint256 => bytes32) public seedOf;
    /// @notice The block a token is anchored to. Its seed uses the hash of the next block.
    mapping(uint256 => uint256) public anchorOf;
    /// @notice The block hash kept for a waiting token that was ready while a
    /// token ahead of it was not, so its seed cannot expire while it waits its
    /// turn. This fixes the token's seed, not its client: see limit 3.
    mapping(uint256 => bytes32) public heldHashOf;

    /// Clients not yet assigned are `_pool[0 .. MAX_SUPPLY - revealed - 1]`.
    uint8[100] private _pool;
    /// Client held by token `id` is `_client[id - 1]`, valid for id <= revealed.
    uint8[100] private _client;

    event Revealed(uint256 indexed id, bytes32 seed);
    /// ERC-4906: tells marketplaces to refresh a token's metadata.
    event MetadataUpdate(uint256 _tokenId);
    /// ERC-4906: a verdict can change for any revealed token when another is revealed.
    event BatchMetadataUpdate(uint256 _fromTokenId, uint256 _toTokenId);
    event Reanchored(uint256 indexed id, uint256 blockNumber);
    event Withdrawn(address indexed to, uint256 amount);

    error SoldOut();
    error WrongPrice();
    error NotRevealed();
    error ZeroAddress();
    error WithdrawFailed();
    error RenounceDisabled();
    error FounderIsThisContract();
    error FoundersNotRevealed();

    /// @param price_ Price of one public mint, in wei.
    /// @param founder_ Receives tokens 1 to 20. A contract founder must accept ERC-721 tokens.
    /// @param weights_ The 100 clients' weights, 129 int8 each. Must hash to WEIGHTS_SHA256.
    constructor(
        uint256 price_,
        address founder_,
        bytes memory weights_
    ) ERC721("Byzantine", "BYZ") Ownable(msg.sender) ByzantineModel(weights_) {
        // This contract has no code yet, so it would pass the receiver check
        // below and then hold tokens it can never move.
        if (founder_ == address(this)) revert FounderIsThisContract();
        price = price_;

        for (uint256 i; i < MAX_SUPPLY; ++i) _pool[i] = uint8(i);

        for (uint256 i; i < FOUNDER_SUPPLY; ++i) {
            uint256 id = ++totalSupply;
            anchorOf[id] = block.number;
            _safeMint(founder_, id);
        }
        assert(totalSupply == FOUNDER_SUPPLY);
    }

    // ------------------------------------------------------------------ mint

    /// @notice Mint one of the 80 public tokens to the caller. Its client is revealed later.
    /// Minting is closed until the 20 founder tokens are revealed; this gate is kept
    /// from Federation and nothing here depends on it. The clients still unassigned
    /// are public at the time of the mint: see limit 6.
    function mint() external payable returns (uint256 id) {
        if (totalSupply >= MAX_SUPPLY) revert SoldOut();
        if (revealed < FOUNDER_SUPPLY) revert FoundersNotRevealed();
        if (msg.value != price) revert WrongPrice();

        id = ++totalSupply;
        anchorOf[id] = block.number;
        assert(totalSupply <= MAX_SUPPLY);
        _safeMint(msg.sender, id);
    }

    /// @notice Fix the seed of every waiting token that is ready. Anyone may call this.
    ///
    /// Tokens are revealed in order of id. Each waiting token is handled once:
    ///   - its block hash can be read: reveal it, or, if a token ahead of it
    ///     is still waiting, hold the hash so it cannot expire;
    ///   - its block has not been mined yet: leave it;
    ///   - its block hash can no longer be read: re-anchor it to this block.
    /// @return done How many tokens were revealed.
    function reveal() external returns (uint256 done) {
        uint256 last = totalSupply;
        uint256 before = revealed;
        bool blocked;
        for (uint256 id = revealed + 1; id <= last; ++id) {
            bytes32 h = heldHashOf[id];
            if (h == bytes32(0)) {
                uint256 target = anchorOf[id] + 1;
                if (block.number > target) {
                    h = _hashOf(target);
                    if (h == bytes32(0)) {
                        anchorOf[id] = block.number;
                        emit Reanchored(id, block.number);
                    }
                }
            }
            if (h == bytes32(0)) {
                blocked = true;
            } else if (blocked) {
                heldHashOf[id] = h;
            } else {
                if (heldHashOf[id] != bytes32(0)) delete heldHashOf[id];
                _fix(id, keccak256(abi.encodePacked(h, id, address(this))));
                ++done;
            }
        }
        assert(revealed <= totalSupply);
        // Every earlier token's verdict may have changed with the new reveals.
        if (done != 0 && before != 0) emit BatchMetadataUpdate(1, before);
    }

    /// The hash of block `n`, or zero if it cannot be read. `n` is below the current block.
    ///
    /// The history call is bounded on both sides: it gets at most HISTORY_GAS,
    /// and only its first 32 bytes are read, into scratch memory. An answer
    /// that is not exactly 32 bytes long counts as unreadable.
    function _hashOf(uint256 n) private view returns (bytes32 h) {
        h = blockhash(n);
        if (h != bytes32(0)) return h;
        address history = HISTORY;
        uint256 gasForCall = HISTORY_GAS;
        assembly ("memory-safe") {
            mstore(0x00, n)
            if staticcall(gasForCall, history, 0x00, 0x20, 0x00, 0x20) {
                if eq(returndatasize(), 0x20) {
                    h := mload(0x00)
                }
            }
        }
    }

    /// Gives a token its seed and its client. The client is drawn, without
    /// replacement, from those no earlier token holds.
    function _fix(uint256 id, bytes32 seed) private {
        assert(id == revealed + 1);
        seedOf[id] = seed;
        uint256 left = MAX_SUPPLY - revealed; // at least 1, because id <= MAX_SUPPLY
        uint256 pick = uint256(seed) % left;
        _client[id - 1] = _pool[pick];
        _pool[pick] = _pool[left - 1];
        revealed = id;
        emit Revealed(id, seed);
        emit MetadataUpdate(id);
    }

    /// ERC-4906 is supported so that marketplaces refresh tokens when verdicts change.
    function supportsInterface(bytes4 interfaceId) public view override returns (bool) {
        return interfaceId == bytes4(0x49064906) || super.supportsInterface(interfaceId);
    }

    // ----------------------------------------------------------------- owner

    /// @notice Send the contract balance to `to`. Owner only.
    function withdraw(address payable to) external onlyOwner {
        if (to == address(0)) revert ZeroAddress();
        uint256 amount = address(this).balance;
        emit Withdrawn(to, amount);
        (bool ok, ) = to.call{value: amount}("");
        if (!ok) revert WithdrawFailed();
    }

    /// Ownership can be handed over in two steps but never given up, because
    /// an ownerless contract could not release its proceeds.
    function renounceOwnership() public view override onlyOwner {
        revert RenounceDisabled();
    }

    // ---------------------------------------------------------------- reads

    /// @notice The client (0..99) a revealed token holds.
    function clientOf(uint256 id) public view returns (uint256) {
        _requireOwned(id);
        if (id > revealed) revert NotRevealed();
        return _client[id - 1];
    }

    /// @notice Whether the robust rule, run over every revealed token, trusts this one.
    /// Not final until all 100 tokens are revealed.
    function trustedOf(uint256 id) external view returns (bool) {
        _requireOwned(id);
        if (id > revealed) revert NotRevealed();
        (bytes memory trusted, ) = _verdicts(_revealedClients());
        return trusted[id - 1] != 0;
    }

    /// @notice The verdict for every revealed token: byte id-1 is 1 if token id is trusted.
    function verdicts() external view returns (bytes memory trusted) {
        if (revealed == 0) revert NotRevealed();
        (trusted, ) = _verdicts(_revealedClients());
    }

    /// @notice Metadata with the image embedded, all generated here. A token that is
    /// minted but not yet revealed returns a plain placeholder, without running the
    /// rule or the network, and carries no attributes. A revealed token carries two:
    /// `Client`, the client it holds, which never changes, and `Verdict`, the rule's
    /// current verdict on it, which is the same boolean the image is drawn with and
    /// is not final until all 100 tokens are revealed.
    function tokenURI(uint256 id) public view override returns (string memory) {
        _requireOwned(id);
        bool shown = id <= revealed;
        bytes memory image;
        bytes memory traits;
        if (shown) {
            (bytes memory trusted, bytes memory all) = _verdicts(_revealedClients());
            uint256 client = _client[id - 1];
            bool ok = trusted[id - 1] != 0;
            image = _svg(_bandsQuadrant(_clientWeights(all, client)), ok, seedOf[id]);
            traits = abi.encodePacked(
                '{"trait_type":"Client","value":"',
                client.toString(),
                '"},{"trait_type":"Verdict","value":"',
                ok ? "Trusted" : "Rejected",
                '"}'
            );
        } else {
            image = _placeholder();
        }
        bytes memory json = abi.encodePacked(
            '{"name":"Byzantine #',
            id.toString(),
            shown ? "" : " (unrevealed)",
            '","description":"',
            DESCRIPTION,
            '","image":"data:image/svg+xml;base64,',
            Base64.encode(image),
            '","attributes":[',
            traits,
            "]}"
        );
        return string(abi.encodePacked("data:application/json;base64,", Base64.encode(json)));
    }

    /// The clients of tokens 1..revealed, in token order.
    function _revealedClients() internal view returns (uint256[] memory clients) {
        uint256 n = revealed;
        clients = new uint256[](n);
        for (uint256 i; i < n; ++i) clients[i] = _client[i];
    }
}
