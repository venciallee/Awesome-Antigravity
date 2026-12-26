#!/bin/sh
# Renders cards.html to the PNG files that the README shows. Needs Google Chrome on macOS.
set -eu
cd "$(dirname "$0")"
chrome=${CHROME:-"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"}
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

render() {   # card, language, file
  "$chrome" --headless=new --user-data-dir="$tmp/profile-$3" --hide-scrollbars --allow-file-access-from-files \
    --force-device-scale-factor=1.5 --window-size=800,500 --screenshot="$tmp/$3" \
    "file://$PWD/cards.html?card=$1&lang=$2" >/dev/null 2>&1 || true
}

for card in gemini-app xcode codex-computer-use antigravity-design; do
  render "$card" en "$card.en.png" &
  render "$card" zh "$card.zh.png" &
  wait
done
render writing zh writing.png   # the sample article is in Chinese

for file in gemini-app.en.png gemini-app.zh.png xcode.en.png xcode.zh.png \
  codex-computer-use.en.png codex-computer-use.zh.png \
  antigravity-design.en.png antigravity-design.zh.png writing.png; do
  [ -s "$tmp/$file" ] || { echo "render failed: $file" >&2; exit 1; }
  mv "$tmp/$file" "$file"
done
