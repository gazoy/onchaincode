#!/bin/bash
# Starts the rig: the chain on 8641, the four imitation nodes on 8642, the page on 8643.
# Usage: website/test/rig/up.sh [revealed]     (default 100 revealed; 35 leaves tokens waiting)
set -e
cd "$(dirname "$0")/../../.."
# ports, so that two rigs can run side by side
PORT_CHAIN=${PORT_CHAIN:-8641}; PORT_NODES=${PORT_NODES:-8642}; PORT_SITE=${PORT_SITE:-8643}
export PORT_CHAIN PORT_NODES PORT_SITE
RIG=website/test/rig
mkdir -p $RIG/out $RIG/www
# Every port, before anything is started or deployed: a chain port already in use meant the
# setup script deployed onto the OTHER rig's chain and rewrote state.json and the served page,
# which is how one reviewer's results came from another's rig (D-13, F-6).
for port in $PORT_CHAIN $PORT_NODES $PORT_SITE; do
  if (exec 3<>/dev/tcp/127.0.0.1/$port) 2>/dev/null; then
    echo "port $port is already in use. Stop whatever is listening there, or give PORT_CHAIN, PORT_NODES and PORT_SITE other values." >&2
    exit 1
  fi
done
npx hardhat node --config $RIG/hardhat.config.js --port $PORT_CHAIN > $RIG/out/chain.log 2>&1 &
echo $! > $RIG/out/chain.pid
for i in $(seq 1 60); do
  if curl -s -X POST http://127.0.0.1:$PORT_CHAIN -H 'content-type: application/json' \
     --data '{"jsonrpc":"2.0","id":1,"method":"eth_chainId","params":[]}' | grep -q result; then break; fi
  sleep 1
done
REVEAL=${1:-100} npx hardhat run $RIG/setup.js --config $RIG/hardhat.config.js --network rig
ADDR=$(python3 -c "import json;print(json.load(open('$RIG/state.json'))['address'])")
PRICE=$(python3 -c "import json;print(json.load(open('$RIG/state.json'))['price'])")
python3 website/source/build.py --copy $RIG/www/index.html "$ADDR" "$PRICE" \
  "http://127.0.0.1:$PORT_NODES/n0,http://127.0.0.1:$PORT_NODES/n1,http://127.0.0.1:$PORT_NODES/n2,http://127.0.0.1:$PORT_NODES/n3" \
  "http://127.0.0.1:$PORT_CHAIN"
node $RIG/serve.js > $RIG/out/serve.log 2>&1 &
echo $! > $RIG/out/serve.pid
sleep 2
if ! kill -0 "$(cat $RIG/out/serve.pid)" 2>/dev/null; then
  echo "the rig's server died at start-up. Its log:" >&2
  cat $RIG/out/serve.log >&2
  exit 1
fi
echo "rig up: http://127.0.0.1:$PORT_SITE/  (chain $PORT_CHAIN, nodes $PORT_NODES)"
