"""Re-runs the federated round with only CPU code paths changed, and applies the rule to each result.

The published weights (data/weights.json) come from fl/train_round.py in a pinned environment
(fl/requirements.txt: Linux x86-64 with AVX2/FMA, CPython 3.13, numpy 2.5.3, OpenBLAS Haswell
kernels, one thread). Float training is not bit-for-bit portable, so this script retrains three
times with different, equally valid CPU code paths and reports what the deployed rule decides:

  sandybridge  OpenBLAS SandyBridge kernels instead of Haswell
  skylakex     OpenBLAS SkylakeX kernels instead of Haswell
  noavx2       numpy's AVX2/FMA (x86-64-v3) and newer code paths turned off

Run from the repository root:  python analysis/alternative_realisations.py
Needs the pinned numpy (fl/requirements.txt). The repository is not changed: the variant of the
training script is written to a temporary folder. Writes analysis/alternative_realisations.csv.
Each training run takes a few minutes.
"""
import csv
import json
import os
import subprocess
import sys
import tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
VARIANTS = {
    "sandybridge": {"OPENBLAS_CORETYPE": "SANDYBRIDGE"},
    "skylakex": {"OPENBLAS_CORETYPE": "SKYLAKEX"},
    "noavx2": {"NPY_DISABLE_CPU_FEATURES": "X86_V3 X86_V4 AVX512_ICL AVX512_SPR"},
}


def make_variant(tmp):
    """The training script, changed only so that it accepts another CPU path and saves its weights."""
    s = open(os.path.join(ROOT, "fl", "train_round.py")).read()
    edits = [
        ("check_environment()\n\nSEED", "SEED"),
        ('os.environ["OPENBLAS_CORETYPE"] = "HASWELL"', 'os.environ.setdefault("OPENBLAS_CORETYPE", "HASWELL")'),
        ("if raw_hash != PUBLISHED_WEIGHTS_SHA256",
         'np.save(os.environ["OUT"], W); sys.exit()\nif raw_hash != PUBLISHED_WEIGHTS_SHA256'),
    ]
    for old, new in edits:
        if s.count(old) != 1:
            raise SystemExit("fl/train_round.py has changed; this script needs updating (%r)" % old)
        s = s.replace(old, new)
    path = os.path.join(tmp, "train_variant.py")
    open(path, "w").write(s)
    return path


def main():
    import numpy as np
    sys.path.insert(0, os.path.join(ROOT, "fl"))
    import reference as R

    data = json.load(open(os.path.join(ROOT, "data", "weights.json")))
    published, roles = np.array(data["weights"]), data["roles"]
    kinds = ["loyal", "sign-flip", "noise", "label-flip", "small-shift"]
    rows = []
    with tempfile.TemporaryDirectory() as tmp:
        script = make_variant(tmp)
        for name, extra in VARIANTS.items():
            out = os.path.join(tmp, name + ".npy")
            env = dict(os.environ, OUT=out, PYTHONPATH=os.path.join(ROOT, "fl"), **extra)
            subprocess.run([sys.executable, script], cwd=ROOT, env=env, check=True,
                           stdout=subprocess.DEVNULL)
            W = np.load(out).astype(int)
            differ = float((W != published).mean())
            for K in (3, 6):
                R.K_MAD = K
                trusted, _ = R.aggregate(W.tolist())
                rejected = {k: sum(1 for c in range(100) if roles[c] == k and not trusted[c]) for k in kinds}
                rows.append(dict(variant=name, weights_differing_pct=round(100 * differ, 1), K=K,
                                 rejected_poisoned=sum(rejected[k] for k in kinds[1:]),
                                 **{"rejected_" + k.replace("-", "_"): rejected[k] for k in kinds}))
                print(rows[-1], flush=True)
    R.K_MAD = 6
    with open(os.path.join(ROOT, "analysis", "alternative_realisations.csv"), "w", newline="") as f:
        w = csv.DictWriter(f, fieldnames=list(rows[0]))
        w.writeheader()
        w.writerows(rows)


if __name__ == "__main__":
    main()
