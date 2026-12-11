// Which Python this machine actually has. `python3` is right on Linux and macOS and absent on
// Windows, where the name exists only as an App Execution Alias that prints "Python was not
// found" and exits 9009 -- so the name resolving proves nothing and each candidate is run.
//
// Order: PYTHON from the environment first, so a venv or a pinned build wins; then the usual
// names; then the Windows launcher. The answer is worked out once per process.
const { execFileSync } = require("child_process");

let found;

function works(cmd, args) {
  try {
    const out = execFileSync(cmd, args.concat(["--version"]), { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    return /^Python 3\./.test(String(out).trim());
  } catch (e) {
    return false;
  }
}

// Returns { cmd, args } to put a script path after, or throws saying what was tried.
function python() {
  if (found) return found;
  const tries = [];
  if (process.env.PYTHON) tries.push([process.env.PYTHON, []]);
  tries.push(["python3", []], ["python", []], ["py", ["-3"]]);
  for (const [cmd, args] of tries) {
    if (works(cmd, args)) {
      found = { cmd: cmd, args: args };
      return found;
    }
  }
  throw new Error(
    "No Python 3 was found. Tried: " +
      tries.map(([c, a]) => [c].concat(a).join(" ")).join(", ") +
      ".\nInstall Python 3, or set PYTHON to the interpreter to use. On Windows, `python3` is often" +
      " only an App Execution Alias that installs nothing: `py -3` or `python` is the real one."
  );
}

// Run a Python script and return its stdout. `opts` goes to execFileSync.
function runPython(script, args, opts) {
  const p = python();
  return execFileSync(p.cmd, p.args.concat([script], args || []), Object.assign({ encoding: "utf8" }, opts || {}));
}

module.exports = { python, runPython };
