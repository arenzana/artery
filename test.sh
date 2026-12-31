#!/bin/sh
# The tests. `./test.sh` runs the fast ones, in about a minute. `./test.sh all` adds real browsers, bad networks, hostile
# input, load and, if Docker is running, the container: about eight minutes. `./test.sh soak` has people come and go for 12.
# It needs Blood 0.0.28, Node 24 or later, Go, and Playwright's browsers: `npx playwright-core install chromium firefox webkit` in test/.
set -eu
cd "$(dirname "$0")"
export ARTERY="$PWD/server/build/artery"
logs=$(mktemp -d)
what=${1:-fast}
case $what in fast | all | soak) ;; *) echo "usage: ./test.sh [all|soak]" >&2; exit 2 ;; esac

# Runs something beside the rest, and keeps what it says until it ends.
beside() {
    name=$1; shift
    ( if "$@" >"$logs/$name" 2>&1 </dev/null; then echo ok; else echo failed; fi >"$logs/$name.end" ) &
}
# Waits for all of them, and says how each went. Stops if any failed.
together() {
    wait
    bad=0
    for end in "$logs"/*.end; do
        name=$(basename "$end" .end)
        if [ "$(cat "$end")" = ok ]; then echo "ok      $name"; else echo "FAILED  $name"; cat "$logs/$name"; bad=1; fi
        # Numbers that the tests found are worth seeing when all's well, too.
        [ "$(cat "$end")" = ok ] && grep -E '^    |^\||^after' "$logs/$name" || true
        rm "$end"
    done
    [ $bad = 0 ] || exit 1
}
node_test() { node --test --test-timeout=120000 "$@"; }

[ -d client/node_modules ] || ( cd client && npm ci --ignore-scripts --no-audit --no-fund )
[ -d test/node_modules ] || ( cd test && npm ci --ignore-scripts --no-audit --no-fund )
mkdir -p server/build
beside client sh -c 'cd client && node build.mjs'
beside server sh -c 'cd server && blood check && blood lint && blood test && blood build artery.main -o build/artery'
together
if [ "$what" = soak ]; then exec node test/load.mjs -churn 12m; fi
beside api node_test test/api.test.mjs
beside docs node_test test/docs.test.mjs
beside encryption node_test test/encryption.test.mjs test/browsers.test.mjs
together
[ "$what" = all ] || exit 0
beside calls node_test test/calls.test.mjs
beside shaky-chromium-webkit env PAIR=chromium-webkit node --test --test-timeout=120000 test/shaky.test.mjs
beside shaky-firefox-chromium env PAIR=firefox-chromium node --test --test-timeout=120000 test/shaky.test.mjs
together
beside sealed node_test test/sealed.test.mjs
beside ways node_test test/ways.test.mjs
beside hostile node_test test/hostile.test.mjs
together
# By itself: on a busy machine Firefox leaves the large picture out, and a viewer rightly keeps the small one.
beside pictures node_test test/pictures.test.mjs
together
beside load node test/load.mjs -calls 1,3,6,20 -people 10 -seconds 6
together
if docker info >/dev/null 2>&1; then
    beside image docker build -q -t artery-test .
    together
    beside container node_test test/docker.test.mjs test/compose.test.mjs
    together
else echo "skipped container: Docker isn't running"; fi
