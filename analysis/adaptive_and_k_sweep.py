"""Adaptive attackers and a sweep of the cut-off K, over the 20 retrained rounds of multi_seed.py.

For each seed (the same training code as analysis/multi_seed.py, only the seed changed):

  1. K sweep. For K in KS, the deployed rule (coordinate-wise lower median, L1 distance,
     cut-off median + K*MAD) at full reveal: poisoned and loyal clients rejected, the share of
     simulated mints (20 founders together, then one client at a time; the same 300 orders as
     multi_seed.py) in which some loyal client is rejected at some stage, and the L2 distance of
     the accepted clients' mean from the loyal clients' mean (floating point).

  2. Adaptive attack. The 20 adversaries are replaced by colluding clients that know the rule,
     K, the round's global model g and every loyal submission (an omniscient attacker, the worst
     case for this rule), and all submit one int8 vector. Two standard forms, both in update space
     (a submission is g plus an update):
       ALIE  ("a little is enough", Baruch et al. 2019): loyal mean - z * loyal std, per weight
             (the same in weight and update space, since g is common to all clients);
       IPM   (inner-product manipulation, Xie et al. 2020): g - eps * (loyal mean - g), the loyal
             clients' mean update reversed and scaled by eps.
     For each K the attackers take, on a grid, the strength that does the most damage (L2 of the
     rule's output from the loyal mean) while all 20 are still accepted at full reveal; if no
     strength above zero keeps all 20 accepted, the damage is that of the best strength at which
     the rule rejects them. The same 20 vectors are also given to the plain mean, the lower median,
     the trimmed mean and Multi-Krum, for context (the attack is tuned to the MAD rule, not to them).
     For K = 3 and 6 the attack is also replayed over the same 300 simulated mints as the sweep:
     the share of mints in which some attacker is rejected at some stage.

  3. Each rule's own worst case. For each form, the largest damage over the whole strength grid
     for every rule (no acceptance condition): the attack tuned to each rule in turn, with the
     strength at which it occurs and, for Multi-Krum, how many attackers it selects there. Also,
     for scale, the median L2 distance of a single loyal client from the loyal mean.

The vectorised rule is checked against fl/reference.py on attacked weight sets of every seed.

Run from the repository root:  python analysis/adaptive_and_k_sweep.py [first_seed] [count]
Writes analysis/k_sweep.csv, analysis/adaptive_attack.csv and analysis/adaptive_worst_case.csv. Needs the pinned numpy.
"""
import csv
import os
import sys
import tempfile
from concurrent.futures import ThreadPoolExecutor

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import multi_seed as M  # noqa: E402  (training and the vectorised rule)
import reference as R  # noqa: E402  (multi_seed put fl/ on the path)


def make_variant(tmp):
    """multi_seed.py's training variant, also writing the final global model g (int8 scale)."""
    path = M.make_variant(tmp)
    s = open(path).read()
    old = 'text = json.dumps({"seed": SEED,'
    if s.count(old) != 1:
        raise SystemExit("fl/train_round.py has changed; this script needs updating")
    s = s.replace(old, 'text = json.dumps({"g": (g * SW).tolist(), "seed": SEED,')
    open(path, "w").write(s)
    return path


def train(script, tmp, seed):
    W, roles = M.train(script, tmp, seed)
    import json
    g = np.array(json.load(open(os.path.join(tmp, "w%d.json" % seed)))["g"])
    return W, roles, g

KS = [2, 3, 4, 5, 6, 7, 8, 10, 12]
Z_GRID = np.round(np.arange(0.0, 30.01, 0.05), 2)
EPS_GRID = np.round(np.arange(0.0, 30.01, 0.05), 2)


def rule(Wa, idx, K):
    return M.verdicts(Wa, idx, K)[0]


def mints_with_loyal_rejected(Wa, poison, K, orders):
    bad = 0
    for o in orders:
        for m in range(20, 101):
            idx = o[:m]
            if (~rule(Wa, idx, K) & ~poison[idx]).any():
                bad += 1
                break
    return 100 * bad / len(orders)


def attack_vector(form, s, mu, sd, g):
    a = mu - s * sd if form == "ALIE" else g - s * (mu - g)
    return np.clip(np.rint(a), -127, 127).astype(np.int64)


def others(X, poison_mask, f=20):
    n = len(X)
    srt = np.sort(X, 0)
    D2 = ((X[:, None, :] - X[None, :, :]) ** 2).sum(-1)
    score = np.array([np.sort(np.delete(D2[i], i))[:n - f - 2].sum() for i in range(n)])
    mk = np.zeros(n, bool); mk[np.argsort(score)[:n - f]] = True
    return {"mean": X.mean(0), "median": srt[(n - 1) // 2], "trimmed_mean": srt[f:n - f].mean(0),
            "multi_krum": X[mk].mean(0)}, int((mk & poison_mask).sum())


def adaptive(Wa, poison, K, form, g, orders):
    loyal = Wa[~poison].astype(float)
    mu, sd = loyal.mean(0), loyal.std(0)
    grid = Z_GRID if form == "ALIE" else EPS_GRID
    best_in, best_out = None, None
    for s in grid:
        a = attack_vector(form, s, mu, sd, g)
        W2 = Wa.copy(); W2[poison] = a
        v = rule(W2, np.arange(100), K)
        dmg = float(np.linalg.norm(W2[v].astype(float).mean(0) - mu))
        rec = (dmg, float(s), int((~v & poison).sum()), int((~v & ~poison).sum()), W2)
        if (~v & poison).sum() == 0:
            if best_in is None or dmg > best_in[0]:
                best_in = rec
        elif best_out is None or dmg > best_out[0]:
            best_out = rec
    accepted = best_in is not None and best_in[1] > 0
    dmg, s, prej, lrej, W2 = best_in if accepted else best_out
    outs, _ = others(W2.astype(float), poison)
    ctx = {k: float(np.linalg.norm(o - mu)) for k, o in outs.items()}
    # the reference implementation must agree on this attacked weight set
    R.K_MAD = K
    ref, _ = R.aggregate(W2.tolist())
    R.K_MAD = 6
    assert list(map(bool, ref)) == list(rule(W2, np.arange(100), K)), "reference mismatch"
    mint_pct = None
    if K in (3, 6):
        bad = 0
        for o in orders:
            for m in range(20, 101):
                idx = o[:m]
                if (~rule(W2, idx, K) & poison[idx]).any():
                    bad += 1
                    break
        mint_pct = 100 * bad / len(orders)
    return dict(form=form, strength=s, all_accepted=accepted, poisoned_rejected=prej,
                loyal_rejected=lrej, l2_mad_rule=dmg, mints_with_attacker_rejected_pct=mint_pct,
                **{"l2_" + k: v for k, v in ctx.items()})


def worst_case(Wa, poison, form, g):
    loyal = Wa[~poison].astype(float)
    mu, sd = loyal.mean(0), loyal.std(0)
    grid = Z_GRID if form == "ALIE" else EPS_GRID
    best = {}
    for s in grid:
        a = attack_vector(form, s, mu, sd, g)
        W2 = Wa.copy(); W2[poison] = a
        X = W2.astype(float)
        outs, mk_sel = others(X, poison)
        res = {k: float(np.linalg.norm(o - mu)) for k, o in outs.items()}
        for K in (3, 6):
            v = rule(W2, np.arange(100), K)
            res["mad%d" % K] = float(np.linalg.norm(X[v].mean(0) - mu))
        for k, d in res.items():
            if d > best.get(k, (-1, 0, 0))[0]:
                best[k] = (d, float(s), mk_sel)
    row = dict(form=form, loyal_client_l2_median=float(np.median(np.linalg.norm(loyal - mu, axis=1))))
    for k, (d, s, sel) in best.items():
        row["worst_l2_" + k] = d; row["at_strength_" + k] = s
        if k == "multi_krum":
            row["multi_krum_attackers_selected_at_worst"] = sel
    return row


def main():
    first = int(sys.argv[1]) if len(sys.argv) > 1 else 1
    count = int(sys.argv[2]) if len(sys.argv) > 2 else 20
    seeds = list(range(first, first + count))
    cache = os.environ.get("WEIGHTS_CACHE")
    trained = {}
    if cache and os.path.exists(cache):
        z = np.load(cache, allow_pickle=False)
        trained = {s: (z["W%d" % s], z["R%d" % s], z["G%d" % s]) for s in seeds if "G%d" % s in z}
    todo = [s for s in seeds if s not in trained]
    if todo:
        with tempfile.TemporaryDirectory() as tmp:
            script = make_variant(tmp)
            with ThreadPoolExecutor(max_workers=max(1, os.cpu_count() or 2)) as ex:
                trained.update(zip(todo, ex.map(lambda s: train(script, tmp, s), todo)))
        if cache:
            np.savez(cache, **{"W%d" % s: trained[s][0] for s in trained},
                     **{"R%d" % s: trained[s][1].astype(str) for s in trained},
                     **{"G%d" % s: trained[s][2] for s in trained})
    ksweep, adapt, worst = [], [], []
    for s in seeds:
        Wa, roles, g = trained[s]
        poison = roles != "loyal"
        rng = np.random.default_rng(s)
        orders = [rng.permutation(100) for _ in range(M.MINTS)]
        mu = Wa[~poison].astype(float).mean(0)
        for K in KS:
            v = rule(Wa, np.arange(100), K)
            ksweep.append(dict(seed=s, K=K, poisoned_rejected=int((~v & poison).sum()),
                               loyal_rejected=int((~v & ~poison).sum()),
                               mints_with_loyal_rejected_pct=mints_with_loyal_rejected(Wa, poison, K, orders),
                               l2_mad_rule=float(np.linalg.norm(Wa[v].astype(float).mean(0) - mu))))
            for form in ("ALIE", "IPM"):
                adapt.append(dict(seed=s, K=K, **adaptive(Wa, poison, K, form, g, orders)))
        for form in ("ALIE", "IPM"):
            worst.append(dict(seed=s, **worst_case(Wa, poison, form, g)))
        print(s, "done", flush=True)
    for name, rows in (("k_sweep.csv", ksweep), ("adaptive_attack.csv", adapt),
                       ("adaptive_worst_case.csv", worst)):
        with open(os.path.join(HERE, name), "w", newline="") as fh:
            w = csv.DictWriter(fh, fieldnames=list(rows[0])); w.writeheader()
            for r in rows:
                w.writerow({k: (round(v, 3) if isinstance(v, float) else v) for k, v in r.items()})
        print("wrote", name)


if __name__ == "__main__":
    main()
