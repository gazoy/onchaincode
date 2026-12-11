#!/bin/bash
# Stops what THIS copy's up.sh started, by the pids it recorded, and nothing else.
# It deliberately does not pkill by pattern: those patterns match every copy of this repository
# on the machine, so a reviewer running down.sh would stop another reviewer's rig (A-14).
cd "$(dirname "$0")/../../.."
RIG=website/test/rig
stopped=0
for p in chain serve; do
  if [ -f $RIG/out/$p.pid ]; then
    pid="$(cat $RIG/out/$p.pid)"
    # The whole tree below the recorded pid, deepest first, then the pid itself: up.sh records
    # the `npm exec` wrapper, and the node that actually holds the chain port is two levels down,
    # so killing one level left it listening (F-7).
    tree() { local p=$1 c; for c in $(pgrep -P "$p" 2>/dev/null); do tree "$c"; done; echo "$p"; }
    for q in $(tree "$pid"); do
      if kill "$q" 2>/dev/null; then stopped=$((stopped + 1)); fi
    done
    rm -f $RIG/out/$p.pid
  fi
done
sleep 1
echo "rig down ($stopped process(es) stopped from this copy; any other copy's rig is untouched)"
