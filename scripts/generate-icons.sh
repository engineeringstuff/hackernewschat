#!/usr/bin/env bash
set -euo pipefail

if ! command -v rsvg-convert >/dev/null 2>&1; then
  echo "rsvg-convert is required to regenerate the PNG icons and social preview." >&2
  echo "Install librsvg (for example: brew install librsvg), or keep the committed PNGs." >&2
  exit 1
fi

rsvg-convert -w 192 -h 192 public/icon.svg -o public/icon-192.png
rsvg-convert -w 512 -h 512 public/icon.svg -o public/icon-512.png
rsvg-convert -w 180 -h 180 public/icon.svg -o public/apple-touch-icon.png
rsvg-convert -w 32 -h 32 public/icon.svg -o public/favicon-32.png
rsvg-convert -w 1200 -h 630 docs/og-image.svg -o public/og-image-v3.png

echo "Wrote public/icon-192.png, public/icon-512.png, public/apple-touch-icon.png, public/favicon-32.png, public/og-image-v3.png"
