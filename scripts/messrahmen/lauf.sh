#!/bin/sh
# Messrahmen: bündelt einen Einstieg (messen, auswerten, attrappe) mit esbuild und führt ihn aus. Aus dem Repo-Wurzelordner aufrufen:
#   scripts/messrahmen/lauf.sh messen --endpunkt http://localhost:1234/v1 --modell <id> --aus <ordner> [--crew alle] [--arm basis] [--n 10]
#   scripts/messrahmen/lauf.sh auswerten --aus <ordner> [--datei <tabelle.md>]
#   scripts/messrahmen/lauf.sh attrappe [--port 0]
set -eu
was="${1:?Einstieg fehlt: messen, auswerten oder attrappe}"
shift
case "$was" in messen|auswerten|attrappe) ;; *) echo "unbekannter Einstieg: $was" >&2; exit 2 ;; esac
out="node_modules/.cache/messrahmen/$was.mjs"
mkdir -p "$(dirname "$out")"
npx esbuild "scripts/messrahmen/cli-$was.ts" --bundle --platform=node --format=esm --packages=external --outfile="$out" --log-level=warning
exec node "$out" "$@"
