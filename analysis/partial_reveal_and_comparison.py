"""Partial-reveal sensitivity of the Byzantine rule and an off-chain comparison with Krum,
Multi-Krum, the trimmed mean and the median. Run from the root of this repository:
    python analysis/partial_reveal_and_comparison.py .
Writes partial_reveal_sensitivity.csv and robust_rule_comparison.csv next to this script."""
import sys, os, json, random
import numpy as np, pandas as pd
BYZ = sys.argv[1]; OUT = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(BYZ, 'fl')); import reference as R
d = json.load(open(os.path.join(BYZ, 'data/weights.json'))); W = d['weights']; roles = d['roles']
Wa = np.array(W, dtype=np.int64); ROLES = np.array(roles); poison = ROLES != 'loyal'

def verdicts(idx, K):
    """Vectorised copy of reference.aggregate's verdicts."""
    X = Wa[idx]; n = len(idx)
    if n < R.MIN_QUORUM: return np.ones(n, bool)
    med = np.sort(X, axis=0)[(n - 1) // 2]
    dist = np.abs(X - med).sum(1)
    dm = np.sort(dist)[(n - 1) // 2]; mad = np.sort(np.abs(dist - dm))[(n - 1) // 2]
    return dist <= dm + K * mad

# 1. check against the reference implementation
rnd = random.Random(1); bad = 0
for K in [2, 3, 6, 8]:
    R.K_MAD = K
    for _ in range(40):
        n = rnd.randint(1, 100); idx = rnd.sample(range(100), n)
        ref, _ = R.aggregate([W[i] for i in idx]); bad += list(map(bool, ref)) != list(verdicts(np.array(idx), K))
R.K_MAD = 6
assert bad == 0, bad

# 2. partial reveal: 20 founders together, then one client per reveal; same orders for every K
rng = np.random.default_rng(2026); orders = [rng.permutation(100) for _ in range(1000)]
rows = []
for K in [2, 3, 4, 5, 6, 7, 8]:
    ch = []; toks = []; anyfp = []; maxfp = []; recall_avg = []; rec50 = []; settle = []
    for o in orders:
        seen = np.full(100, -1); nchg = np.zeros(100, int); fpmax = 0; recs = []; last = 20
        for n in range(20, 101):
            idx = o[:n]; v = verdicts(idx, K)
            prev = seen[idx]; changed = (prev != -1) & (prev != v)
            if changed.any(): last = n
            nchg[idx[changed]] += 1; seen[idx] = v
            rej = ~v; fpmax = max(fpmax, (rej & ~poison[idx]).sum())
            npois = poison[idx].sum(); recs.append((rej & poison[idx]).sum() / npois if npois else np.nan)
            if n == 50: rec50.append((rej & poison[idx]).sum())
        ch.append(nchg.sum()); toks.append((nchg > 0).sum()); anyfp.append(fpmax > 0); maxfp.append(fpmax)
        recall_avg.append(np.nanmean(recs)); settle.append(last)
    rows.append(dict(K=K, changes_mean=np.mean(ch), tokens_changed_mean=np.mean(toks),
        runs_with_loyal_rejected_pct=100 * np.mean(anyfp), max_loyal_rejected_mean=np.mean(maxfp),
        recall_over_mint_pct=100 * np.mean(recall_avg), poisoned_rejected_at_50_mean=np.mean(rec50),
        last_change_median=np.median(settle), last_change_p90=np.percentile(settle, 90)))
pd.DataFrame(rows).round(2).to_csv(os.path.join(OUT, 'partial_reveal_sensitivity.csv'), index=False)

# 3. off-chain comparison at full reveal
X = Wa.astype(float); n = 100; f = 20; loyal_mean = X[~poison].mean(0)
def tdiv_mean(sel):
    s = Wa[sel].sum(0); c = sel.sum(); return np.sign(s) * (np.abs(s) // c)
D2 = ((X[:, None, :] - X[None, :, :]) ** 2).sum(-1)
score = np.array([np.sort(np.delete(D2[i], i))[:n - f - 2].sum() for i in range(n)])
krum = np.argmin(score); mk = np.zeros(n, bool); mk[np.argsort(score)[:n - f]] = True
srt = np.sort(X, 0)
res = {'Mean (no defence)': (X.mean(0), None), 'Coordinate-wise lower median': (srt[(n - 1) // 2], None),
       'Trimmed mean (20 per side)': (srt[f:n - f].mean(0), None), 'Krum (f = 20)': (X[krum], np.arange(n) != krum),
       'Multi-Krum (f = 20, m = 80)': (X[mk].mean(0), ~mk)}
for K in [6, 3]:
    v = verdicts(np.arange(100), K); res['Deployed rule, %d MAD' % K] = (X[v].mean(0), ~v)
for K in [6, 3]:
    v = verdicts(np.arange(100), K); res['Deployed rule, %d MAD, integer as on-chain (mean rounded toward zero)' % K] = (tdiv_mean(v).astype(float), ~v)
res['Oracle: the 80 loyal clients, integer (mean rounded toward zero)'] = (tdiv_mean(~poison).astype(float), poison)
rows = []
for name, (g, excl) in res.items():
    r = dict(method=name, L2_to_loyal_mean=np.linalg.norm(g - loyal_mean), mean_abs_diff=np.abs(g - loyal_mean).mean())
    if excl is not None:
        r['loyal_excluded'] = int((excl & ~poison).sum())
        for t in ['sign-flip', 'noise', 'label-flip', 'small-shift']: r[t] = int((excl & (ROLES == t)).sum())
        r['poisoned_excluded'] = int((excl & poison).sum())
    rows.append(r)
pd.DataFrame(rows).round(6).to_csv(os.path.join(OUT, 'robust_rule_comparison.csv'), index=False)
