"""Repeats the federated round with other seeds and evaluates the deployed rule on each.

fl/train_round.py uses one seed (1453) for everything random in the round: the clients' local
targets, which 20 clients are adversaries, and the training noise. This script runs the same
training code unchanged except for that seed, then, for each new weight set:

  1. full reveal: what the rule rejects at 6*MAD (deployed) and 3*MAD, by attack type;
  2. separability: how many adversaries of each type lie further from the coordinate-wise lower
     median (L1) than the furthest loyal client;
  3. partial reveal: over simulated mints (20 founders together, then one client at a time), the
     share of mints in which some loyal client is rejected at some stage;
  4. off-chain comparison: L2 distance from the mean of the loyal clients, in floating point, for
     the plain mean, coordinate-wise lower median, trimmed mean, Multi-Krum and the two MAD rules.

Run from the repository root:  python analysis/multi_seed.py [first_seed] [count]   (default 1 20)
Needs the pinned numpy (fl/requirements.txt). Writes analysis/multi_seed.csv (one row per seed
and threshold) and prints a summary. The repository is not changed otherwise.
"""
import csv
import json
import os
import subprocess
import sys
import tempfile
from concurrent.futures import ThreadPoolExecutor

import numpy as np

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "fl"))
import reference as R  # noqa: E402

KINDS = ["sign-flip", "noise", "label-flip", "small-shift"]
MINTS = 300


def make_variant(tmp):
    s = open(os.path.join(ROOT, "fl", "train_round.py")).read()
    edits = [
        ("check_environment()\n\nSEED = 1453", 'SEED = int(os.environ["SEED"])'),
        ("if raw_hash != PUBLISHED_WEIGHTS_SHA256",
         'open(os.environ["OUT"], "w").write(text); sys.exit()\nif raw_hash != PUBLISHED_WEIGHTS_SHA256'),
    ]
    for old, new in edits:
        if s.count(old) != 1:
            raise SystemExit("fl/train_round.py has changed; this script needs updating (%r)" % old)
        s = s.replace(old, new)
    path = os.path.join(tmp, "train_seed.py")
    open(path, "w").write(s)
    return path


def train(script, tmp, seed):
    out = os.path.join(tmp, "w%d.json" % seed)
    env = dict(os.environ, SEED=str(seed), OUT=out, PYTHONPATH=os.path.join(ROOT, "fl"),
               OPENBLAS_NUM_THREADS="1", OMP_NUM_THREADS="1")
    subprocess.run([sys.executable, script], cwd=ROOT, env=env, check=True, stdout=subprocess.DEVNULL)
    d = json.load(open(out))
    return np.array(d["weights"], dtype=np.int64), np.array(d["roles"])


def verdicts(Wa, idx, K):
    """Vectorised copy of reference.aggregate's verdicts (checked against it below)."""
    X = Wa[idx]; n = len(idx)
    if n < R.MIN_QUORUM:
        return np.ones(n, bool), None
    med = np.sort(X, axis=0)[(n - 1) // 2]
    dist = np.abs(X - med).sum(1)
    dm = np.sort(dist)[(n - 1) // 2]; mad = np.sort(np.abs(dist - dm))[(n - 1) // 2]
    return dist <= dm + K * mad, dist


def evaluate(seed, Wa, roles):
    poison = roles != "loyal"
    rows = []
    # check the vectorised rule against the reference on this weight set
    for K in (3, 6):
        R.K_MAD = K
        ref, _ = R.aggregate(Wa.tolist())
        assert list(map(bool, ref)) == list(verdicts(Wa, np.arange(100), K)[0])
    R.K_MAD = 6
    _, dist = verdicts(Wa, np.arange(100), 6)
    loyal_max = dist[~poison].max()
    beyond = {k: int((dist[roles == k] > loyal_max).sum()) for k in KINDS}
    # off-chain comparison, all in floating point
    X = Wa.astype(float); n, f = 100, 20
    loyal_mean = X[~poison].mean(0)
    l2 = lambda g: float(np.linalg.norm(g - loyal_mean))
    srt = np.sort(X, 0)
    D2 = ((X[:, None, :] - X[None, :, :]) ** 2).sum(-1)
    score = np.array([np.sort(np.delete(D2[i], i))[:n - f - 2].sum() for i in range(n)])
    mk = np.zeros(n, bool); mk[np.argsort(score)[:n - f]] = True
    cmp = {"mean": l2(X.mean(0)), "median": l2(srt[(n - 1) // 2]),
           "trimmed_mean": l2(srt[f:n - f].mean(0)), "multi_krum": l2(X[mk].mean(0)),
           "multi_krum_loyal_excluded": int((~mk & ~poison).sum())}
    rng = np.random.default_rng(seed)
    orders = [rng.permutation(100) for _ in range(MINTS)]
    for K in (6, 3):
        v, _ = verdicts(Wa, np.arange(100), K)
        rej = ~v
        fp_mints = 0
        for o in orders:
            for m in range(20, 101):
                idx = o[:m]; vv, _ = verdicts(Wa, idx, K)
                if (~vv & ~poison[idx]).any():
                    fp_mints += 1
                    break
        row = dict(seed=seed, K=K, loyal_rejected=int((rej & ~poison).sum()),
                   poisoned_rejected=int((rej & poison).sum()),
                   **{"rejected_" + k.replace("-", "_"): int((rej & (roles == k)).sum()) for k in KINDS},
                   **{"beyond_loyal_" + k.replace("-", "_"): beyond[k] for k in KINDS},
                   mints_with_loyal_rejected_pct=round(100 * fp_mints / MINTS, 1),
                   l2_mad_rule=l2(X[v].mean(0)), **{"l2_" + k if not k.startswith("multi_krum_") else k: val for k, val in cmp.items()})
        rows.append(row)
    return rows


def main():
    first = int(sys.argv[1]) if len(sys.argv) > 1 else 1
    count = int(sys.argv[2]) if len(sys.argv) > 2 else 20
    seeds = list(range(first, first + count))
    rows = []
    with tempfile.TemporaryDirectory() as tmp:
        script = make_variant(tmp)
        with ThreadPoolExecutor(max_workers=max(1, (os.cpu_count() or 2))) as ex:
            trained = dict(zip(seeds, ex.map(lambda s: train(script, tmp, s), seeds)))
    for s in seeds:
        Wa, roles = trained[s]
        r = evaluate(s, Wa, roles)
        rows += r
        print(s, [(x["K"], x["poisoned_rejected"], x["loyal_rejected"], x["rejected_label_flip"],
                   x["rejected_small_shift"], x["mints_with_loyal_rejected_pct"]) for x in r], flush=True)
    out = os.path.join(ROOT, "analysis", "multi_seed.csv")
    with open(out, "w", newline="") as fh:
        w = csv.DictWriter(fh, fieldnames=list(rows[0])); w.writeheader()
        for r in rows:
            w.writerow({k: (round(v, 3) if isinstance(v, float) else v) for k, v in r.items()})
    print("wrote", out)


if __name__ == "__main__":
    main()
