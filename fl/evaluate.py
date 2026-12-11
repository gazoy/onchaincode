"""Byzantine — run the integer rule over the stored weights and report what it decides.

Run:  python fl/evaluate.py
Reports the full-reveal verdicts and how verdicts behave while tokens are revealed
in random order (the live rule), using only fl/reference.py's integer maths.
"""
import json, os, random, sys
sys.path.insert(0, os.path.dirname(__file__))
import reference as R

d = json.load(open("data/weights.json"))
W, roles = d["weights"], d["roles"]
N = len(W)
trusted, consensus = R.aggregate(W)
kinds = sorted(set(roles))
print("full reveal: rejected", trusted.count(False), "of", N)
for k in kinds:
    ids = [i for i in range(N) if roles[i] == k]
    print("  %-11s %2d tokens, rejected %2d" % (k, len(ids), sum(not trusted[i] for i in ids)))

# live rule: reveal in random order, record verdict flips and mid-mint mistakes
rnd = random.Random(d["seed"])
ORDERS = 40
flips_total, wrong_at = 0, {10: 0, 25: 0, 50: 0, 75: 0, 100: 0}
for _ in range(ORDERS):
    order = list(range(N)); rnd.shuffle(order)
    last = {}
    for n in range(1, N + 1):
        if n not in wrong_at and n % 5: continue
        ids = order[:n]
        t, _ = R.aggregate([W[i] for i in ids])
        for i, ok in zip(ids, t):
            if i in last and last[i] != ok: flips_total += 1
            last[i] = ok
        if n in wrong_at:
            wrong_at[n] += sum((roles[i] == "loyal") != ok for i, ok in zip(ids, t))
print("live rule over %d random reveal orders (checked every 5 reveals):" % ORDERS)
print("  mean verdict flips per collection: %.1f" % (flips_total / ORDERS))
for n, w in wrong_at.items():
    print("  mean tokens judged against their true role after %3d reveals: %.2f" % (n, w / ORDERS))
