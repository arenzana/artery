#!/bin/sh
# Compares what Artery and LiveKit cost, with the same callers: `docker build -t artery-test .` first, then
#   test/compare/run.sh [<times>] [<people in a call>] [<calls, such as 5,10>] [<seconds>]
# They take turns, each alone in a container without limits, and the callers are in another. docs/comparison.md has what
# came of it. It takes Docker and Go.
set -eu
cd "$(dirname "$0")"
times=${1:-3} people=${2:-10} calls=${3:-5,10} seconds=${4:-8}
livekit=livekit/livekit-server:v1.14.1 secret=only-for-a-comparison-0123456789abcdef
# Docker's network and container for this, which are gone afterwards.
net=artery-compare at=172.31.77.10
here=$(mktemp -d)
trap 'docker rm -f $net >/dev/null 2>&1; docker network rm $net >/dev/null 2>&1; rm -r "$here"' EXIT INT TERM
CGO_ENABLED=0 GOOS=linux GOARCH=$(docker version -f '{{.Server.Arch}}') go build -o "$here/load" .
echo "{\"apps\":[{\"key\":\"demo\",\"secret\":\"$secret\",\"maxPeople\":100,\"maxCalls\":1000}]}" > "$here/apps.json"
cp livekit.yaml "$here"
chmod 755 "$here"; chmod 644 "$here"/*.json "$here"/*.yaml
docker network create --subnet 172.31.77.0/24 $net >/dev/null
for _ in $(seq "$times"); do
    for kind in artery livekit; do
        echo "$kind"
        if [ $kind = artery ]; then
            url=ws://$at:7880/v1/join
            docker run -d --name $net --network $net --ip $at -v "$here/apps.json:/apps.json:ro" -e APPS_FILE=/apps.json -e MEDIA_ADDRESSES=$at artery-test >/dev/null
        else
            url=ws://$at:7880
            docker run -d --name $net --network $net --ip $at -v "$here/livekit.yaml:/livekit.yaml:ro" $livekit --config /livekit.yaml --node-ip $at >/dev/null
        fi
        sleep 3
        docker run --rm --network $net -v "$here/load:/load:ro" -v /var/run/docker.sock:/var/run/docker.sock -e KIND=$kind -e TARGET=$net alpine:3 \
            /load -url $url -secret $secret -people "$people" -calls "$calls" -seconds "$seconds" 2>/dev/null
        docker rm -f $net >/dev/null
    done
done
