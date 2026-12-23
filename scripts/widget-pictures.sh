#!/usr/bin/env bash
# Draw the web UI's widget pictures, web/public/roles/<role>.webp: the scenes
# of the renderer's golden test at three times the panel's size, scaled down
# to 480 px. Rerun after a role's look changes. Needs ImageMagick.
set -euo pipefail
cd "$(dirname "$0")/.."
out=web/public/roles
tmp=$(mktemp -d)
trap 'rm -r "$tmp"' EXIT
WIDGET_PICTURES=$tmp cargo test -q -p rackscreen-render --test golden -- --ignored --exact widget_pictures
mkdir -p "$out"
for png in "$tmp"/*.png; do
  magick "$png" -strip -resize 480x480 -quality 91 -define webp:method=6 "$out/$(basename "$png" .png).webp"
done
du -cb "$out"/*.webp | tail -1
