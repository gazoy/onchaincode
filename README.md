# Byzantine

Code and data for **Byzantine**, a collection of 100 tokens on Ethereum mainnet in which the contract
runs a Byzantine-robust federated-learning aggregation rule over the tokens, and each token's image
shows the verdict the rule reaches on it.

- Contract: [`0x0915d9d0404F3F9bA88b4E9ED32fd4B217b264db`](https://etherscan.io/address/0x0915d9d0404F3F9bA88b4E9ED32fd4B217b264db) (Ethereum mainnet, source-verified)
- Website: [byzantinefault.art](https://www.byzantinefault.art/)
- Paper: *Fully On-Chain Machine Learning as Generative Art: Federated Averaging, Byzantine-Robust
  Aggregation and Learned Swarm Policies in the EVM*, Gareth Oyston (in preparation)

## What is here

| Path | Contents |
| --- | --- |
| `fl/train_round.py` | The federated round: 100 clients, 20 of them adversarial, trained off-chain and rounded to int8 |
| `data/weights.json` | The stored weights of all 100 clients, and each client's role (published for verification only; the contract never reads the roles) |
| `fl/reference.py` | The integer aggregation rule, written to match the contract bit for bit |
| `fl/render_reference.py` | The normative renderer: the exact SVG bytes the contract must return |
| `fl/export_fixture.py` | Generates the activation tables, weights hash and test fixtures from the reference |
| `preview/` | Preview sheets of the mosaics (`onchain_look.py` draws the real on-chain images; `render.py` is a non-normative impression) |
| `fl/evaluate.py`, `fl/flips.py` | What the rule decides at full reveal, and how verdicts change during a mint |
| `contracts/` | The Solidity source (Solidity 0.8.39, `viaIR`, `cancun`) |
| `test/` | Hardhat tests, including byte-for-byte comparison of `tokenURI` with the Python reference and gas measurements |
| `scripts/` | Deploy, reveal and mint scripts, and the gas measurement used in the paper |
| `deployments/` | The mainnet deployment record and constructor arguments (all of it public on-chain) |
| `website/` | Source and tests of the website |
| `analysis/` | The paper's partial-reveal simulation, its off-chain comparison with Krum, Multi-Krum and the trimmed mean, its evaluation over 20 retrained rounds, its sweep of the MAD multiplier and adaptive-attacker tests, and its mainnet gas measurements |

## Reproducing

Python checks (standard library only, except training):

```
python fl/evaluate.py                # verdicts at full reveal
python fl/flips.py 40                # verdict changes during simulated mints
```

Training reproduces `data/weights.json` only in the pinned environment listed in
`fl/requirements.txt` (Linux x86-64 with AVX2/FMA, CPython 3.13, numpy 2.5.3). On another machine
type, CPU feature level, numpy version or OpenBLAS kernel, `fl/train_round.py` refuses to run, because
float training gives different weights; it does not check the operating system or Python version,
but its final hash comparison guards the result:

```
python -m pip install --require-hashes -r fl/requirements.txt
python fl/train_round.py
```

Contracts and tests (Node.js):

```
npm ci
npm run compile
npm test
npm run gas
```

The paper's analysis (needs numpy and pandas), run from the repository root:

```
python analysis/partial_reveal_and_comparison.py .
```

The evaluation over 20 retrained rounds, the sweep of the MAD multiplier and the adaptive attackers retrain the round with seeds 1 to 20, so they need the pinned environment above (about 15 minutes on two cores). Unlike `fl/train_round.py`, these scripts do not check the environment: elsewhere they run but give numbers that differ from the CSVs here.

```
python analysis/multi_seed.py
python analysis/adaptive_and_k_sweep.py
python analysis/alternative_realisations.py   # retrains three times with other CPU code paths (Section 7.1)
```

`analysis/measure_gas.ps1` and `analysis/measure_gas_bisect.ps1` measure `tokenURI` gas on mainnet
for this collection and for Federation and Learned Flight. They are read-only and need no key;
their results from 11 December 2026 are in the two CSV files beside them.

## Secrets

Nothing in this repository is secret. The deploy scripts read a private key and RPC URLs from a
local `.env` file, which is git-ignored and not included; `.env.example` shows its fields, all empty.

## Licence

MIT; see `LICENSE`.
