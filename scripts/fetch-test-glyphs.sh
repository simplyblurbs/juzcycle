#!/bin/sh
# Fetch the real OpenFreeMap glyph PBFs used by tests/verify-browser.mjs.
# The glyph files are binary, so they are NOT committed to the repo —
# run this once after cloning (needs curl + internet). Without them the
# browser check still runs: the harness serves empty PBFs instead and
# map labels simply do not render (the checks do not depend on labels).
set -eu
cd "$(dirname "$0")/.."
mkdir -p tests/vendor/glyphs
for stack in "Noto Sans Regular" "Noto Sans Bold" "Noto Sans Italic"; do
  enc=$(python3 -c "import urllib.parse,sys; print(urllib.parse.quote(sys.argv[1]))" "$stack")
  for range in 0-255 256-511 512-767; do
    out="tests/vendor/glyphs/ofm-${enc}-${range}.pbf"
    if [ ! -s "$out" ]; then
      curl -s "https://tiles.openfreemap.org/fonts/${enc}/${range}.pbf" -o "$out"
      echo "fetched $out"
    fi
  done
done
