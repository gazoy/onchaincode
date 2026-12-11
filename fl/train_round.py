"""Byzantine — the federated round that produced the 100 stored weight sets.

Run:  python fl/train_round.py
Regenerates data/weights.json (100 x 129 int8, plus the seed and each client's true role)
and checks it against the published hashes below. Roles are published for verification
only; the contract never stores or reads them.

100 clients learn one shared mosaic design. Each loyal client only sees its own
local variant of the design (non-IID data). 20 clients are Byzantine and submit
poisoned weights. Training is ordinary float SGD; the final submissions are
rounded to int8 and from then on only fl/reference.py's integer maths applies.

REPRODUCIBILITY. The training is floating-point, and its result depends on the
maths library's CPU kernels and on numpy's own vectorised code. On a different
CPU family, a machine without AVX2, or another numpy version, about 95% of the
weights come out different. So this script pins the environment and refuses to
run anywhere else, instead of quietly producing a different collection:
  an x86-64 system running Linux, AVX2 and FMA available and enabled,
  numpy 2.5.3 with its bundled OpenBLAS forced to the Haswell kernels, one thread.
See fl/requirements.txt. The checks below cover the machine type, numpy's version, its
AVX2 and FMA code paths and the OpenBLAS kernel and thread count; they do not cover the
operating system or the Python version. The comparison with the published hashes at the
end is what guards the result. The weights are frozen: the contract's constructor accepts
only weights with the SHA-256 below.

Reproduction was tested on one type of machine only. No test on a second machine has been
made and none is planned.
"""
import hashlib, json, os, platform, sys

# Must be set before numpy is imported: the BLAS kernel is chosen at load time.
os.environ["OPENBLAS_CORETYPE"] = "HASWELL"
os.environ["OPENBLAS_NUM_THREADS"] = "1"

import numpy as np
sys.path.insert(0, os.path.dirname(__file__))
import reference as R

NUMPY_VERSION = "2.5.3"
# SHA-256 of the 12,900 raw weight bytes, and of data/weights.json itself.
PUBLISHED_WEIGHTS_SHA256 = "5bd2e17cdecaa0dd823ecc110d891d41746f8d8f49b1f61909e2c4606c3592fb"
PUBLISHED_FILE_SHA256 = "379a938ad2d8b6d737b1ca213defad285da022c49e9c86742d3bd47c782916cc"


def check_environment():
    """Stop unless this is the environment the published weights came from."""
    problems = []
    if np.__version__ != NUMPY_VERSION:
        problems.append("numpy is %s, need exactly %s" % (np.__version__, NUMPY_VERSION))
    if platform.machine().lower() not in ("x86_64", "amd64"):
        problems.append("machine is %s, need x86-64" % platform.machine())
    try:
        from numpy._core._multiarray_umath import __cpu_features__ as feats
        for name in ("AVX2", "FMA3"):
            if not feats.get(name):
                problems.append("numpy is not using %s (missing on this CPU, or disabled)" % name)
    except ImportError:
        problems.append("cannot read numpy's CPU features")
    if os.environ.get("NPY_DISABLE_CPU_FEATURES"):
        problems.append("NPY_DISABLE_CPU_FEATURES is set, which turns off numpy code paths the weights depend on")
    try:
        from threadpoolctl import threadpool_info
        blas = [lib for lib in threadpool_info() if lib.get("internal_api") == "openblas"]
        if len(blas) != 1:
            problems.append("expected exactly one OpenBLAS library loaded, found %d" % len(blas))
        else:
            if blas[0].get("architecture") != "Haswell":
                problems.append("OpenBLAS is using the %s kernels, need Haswell" % blas[0].get("architecture"))
            if blas[0].get("num_threads") != 1:
                problems.append("OpenBLAS is using %s threads, need 1" % blas[0].get("num_threads"))
    except ImportError:
        problems.append("threadpoolctl is not installed (see fl/requirements.txt)")
    if problems:
        sys.exit("fl/train_round.py refuses to run here, because the weights would differ from the published ones:\n  - "
                 + "\n  - ".join(problems) + "\nSee fl/requirements.txt and the README section on reproducing the weights.")


check_environment()

SEED = 1453
N, F = 100, 20
ROUNDS, LOCAL_STEPS, LR = 60, 12, 0.08
FINAL_STEPS = 60                # longer local training in the submitted round
SW = 32.0                       # float weight = int8 / 32
ATTACKS = ["sign-flip", "noise", "label-flip", "small-shift"]

rng = np.random.default_rng(SEED)
X = np.array([R.features(i, j) for i in range(R.T) for j in range(R.T)], float) / 127.0
rr, c4 = X[:, 2], X[:, 3]

def basis():
    return np.stack([np.cos(np.pi * k * rr) for k in (1, 2, 3, 4)] +
                    [c4 * np.sin(np.pi * k * rr) for k in (1, 2, 3)] +
                    [np.abs(X[:, 0] - X[:, 1]) * np.cos(np.pi * k * rr) for k in (1, 2)], 1)
B = basis()
master = np.tanh(B @ np.array([.2, .9, .3, .25, .8, -.5, .3, .6, -.4]))
def local_target():
    return np.clip(master + 0.45 * np.tanh(B @ rng.normal(0, .6, B.shape[1])), -1, 1)

shapes = [(R.IN, R.H), (R.H,), (R.H, R.H), (R.H,), (R.H,), (1,)]
def unpack(w):
    out, k = [], 0
    for s in shapes:
        n = int(np.prod(s)); out.append(w[k:k + n].reshape(s)); k += n
    return out
def grad(w, x, y):
    W1, b1, W2, b2, W3, b3 = unpack(w)
    h1 = np.tanh(x @ W1 + b1); z2 = h1 @ W2 + b2; h2 = np.sin(z2); a = h2 @ W3 + b3
    d = 2 * (a - y) / len(y)
    gW3 = h2.T @ d; d2 = np.outer(d, W3) * np.cos(z2); gW2 = h1.T @ d2
    d1 = (d2 @ W2.T) * (1 - h1 ** 2); gW1 = x.T @ d1
    return np.concatenate([gW1.ravel(), d1.sum(0), gW2.ravel(), d2.sum(0), gW3, [d.sum()]]), float(((a - y) ** 2).mean())
def local_train(w, y, steps):
    w = w.copy(); m = np.zeros_like(w); v = np.zeros_like(w)
    for t in range(1, steps + 1):
        idx = rng.choice(len(y), len(y) * 6 // 10, replace=False)
        g, _ = grad(w, X[idx], y[idx])
        m = .9 * m + .1 * g; v = .999 * v + .001 * g * g
        w -= LR * (m / (1 - .9 ** t)) / (np.sqrt(v / (1 - .999 ** t)) + 1e-8)
    return np.clip(w, -127 / SW, 127 / SW)

targets = [local_target() for _ in range(N)]
traitors = sorted(rng.choice(N, F, replace=False).tolist())
role = {k: "loyal" for k in range(N)}
for n, k in enumerate(traitors): role[k] = ATTACKS[n % len(ATTACKS)]

def submit(k, g, steps):
    kind = role[k]
    if kind == "noise": return np.clip(g + rng.normal(0, 1.0, len(g)), -127 / SW, 127 / SW)
    w = local_train(g, -targets[k] if kind == "label-flip" else targets[k], steps)
    if kind == "sign-flip": w = np.clip(g - 3 * (w - g), -127 / SW, 127 / SW)
    if kind == "small-shift": w = np.clip(w + 0.12 * np.sign(w - g), -127 / SW, 127 / SW)
    return w

g = rng.normal(0, .5, R.P)
for r in range(ROUNDS):
    subs = np.array([submit(k, g, LOCAL_STEPS) for k in range(N)])
    g = np.median(subs, 0)                       # robust aggregation during training
final = np.array([submit(k, g, FINAL_STEPS) for k in range(N)])
W = np.clip(np.rint(final * SW), -127, 127).astype(int)

raw = bytes((int(v) + 256) % 256 for row in W for v in row)
text = json.dumps({"seed": SEED, "tiles": R.T, "weights_per_token": R.P,
                   "roles": [role[k] for k in range(N)], "weights": W.tolist()})
raw_hash = hashlib.sha256(raw).hexdigest()
file_hash = hashlib.sha256(text.encode()).hexdigest()
print("global model fit to master design (float MSE): %.4f" % grad(g, X, master)[1])
print("weights SHA-256      ", raw_hash)
print("weights.json SHA-256 ", file_hash)
if raw_hash != PUBLISHED_WEIGHTS_SHA256 or file_hash != PUBLISHED_FILE_SHA256:
    sys.exit("NOT the published weights (expected %s and %s). data/weights.json was left untouched."
             % (PUBLISHED_WEIGHTS_SHA256, PUBLISHED_FILE_SHA256))
os.makedirs("data", exist_ok=True)
open("data/weights.json", "w").write(text)
print("matches the published hashes; wrote data/weights.json:", W.shape, "traitors:", F)
