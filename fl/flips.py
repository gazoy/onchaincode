"""Byzantine — how often a token's look changes during the mint.

Run:  python fl/flips.py [runs]
Simulates mints: the 20 founder tokens are revealed together, then one token per reveal, with
the clients drawn in a random order. After each reveal the rule is run over the revealed
tokens (fl/reference.py) and every change of verdict on an already revealed token is counted.
Prints the number of CHANGES, the number of distinct IMAGES that changed at least once, and
the most changes one token saw. Needs only the Python standard library. Minutes per 10 runs.
"""
import json
import os
import random
import sys

sys.path.insert(0, os.path.dirname(__file__))
import reference as R


def one_run(weights, rnd):
    order = list(range(len(weights)))
    rnd.shuffle(order)
    seen, changes, per = {}, 0, {}
    for n in range(20, len(order) + 1):
        trusted, _ = R.aggregate([weights[c] for c in order[:n]])
        for k in range(n):
            client, verdict = order[k], bool(trusted[k])
            if client in seen and seen[client] != verdict:
                changes += 1
                per[client] = per.get(client, 0) + 1
            seen[client] = verdict
    return changes, per


def main():
    runs = int(sys.argv[1]) if len(sys.argv) > 1 else 40
    weights = json.load(open("data/weights.json"))["weights"]
    rnd = random.Random(7)
    changes, images, most, by_client = [], [], [], {}
    for _ in range(runs):
        c, per = one_run(weights, rnd)
        changes.append(c)
        images.append(len(per))
        most.append(max(per.values()) if per else 0)
        for client, n in per.items():
            by_client[client] = by_client.get(client, 0) + n
    mean = lambda xs: sum(xs) / len(xs)
    med = lambda xs: sorted(xs)[len(xs) // 2]
    print("%d runs" % runs)
    print("changes of look in a whole mint:      mean %.1f  median %d  max %d" % (mean(changes), med(changes), max(changes)))
    print("images that changed at least once:    mean %.1f  median %d  max %d" % (mean(images), med(images), max(images)))
    print("changes of the most-changing token:   mean %.1f  max %d" % (mean(most), max(most)))
    top = sorted(by_client, key=lambda c: -by_client[c])[:5]
    share = 100 * sum(by_client[c] for c in top) / sum(by_client.values())
    print("clients with the most changes: %s  (%.0f%% of all changes)" % (", ".join(str(c) for c in top), share))


if __name__ == "__main__":
    main()
