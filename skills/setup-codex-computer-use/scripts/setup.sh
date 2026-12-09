#!/bin/bash
set -euo pipefail

usage() {
  printf 'Usage: bash %s [both|antigravity|gemini]\n' "$0"
}

if [[ $# -gt 1 ]]; then usage >&2; exit 2; fi
target="${1:-both}"
case "$target" in
  both|antigravity|gemini) ;;
  -h|--help) usage; exit 0 ;;
  *) usage >&2; exit 2 ;;
esac

if [[ "$(uname -s)-$(uname -m)" != Darwin-arm64 ]]; then
  echo 'Apple Silicon macOS is required.' >&2
  exit 1
fi

app_path() {
  for app in "/Applications/$1.app" "$HOME/Applications/$1.app"; do
    if [[ -d "$app" ]]; then printf '%s\n' "$app"; return; fi
  done
  printf 'Install %s first.\n' "$1" >&2
  return 1
}

chatgpt_app="$(app_path ChatGPT)"
if [[ "$target" != gemini ]] && ! command -v agy >/dev/null; then
  app_path Antigravity >/dev/null
fi
if [[ "$target" != antigravity ]]; then
  app_path Gemini >/dev/null
  node_path="$(command -v node || true)"
  if [[ "$node_path" != /* || ! -x "$node_path" ]] ||
    ! "$node_path" -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 20 ? 0 : 1)'; then
    echo 'Node.js 20 or later must be available in the local Terminal.' >&2
    exit 1
  fi
fi

scripts_dir="$(cd -- "$(dirname -- "$0")" && pwd -P)"
lcu_prefix="$HOME/.local/share/lcu"
lcu="$lcu_prefix/current/bin/lcu"

install_lcu() (
  version=0.17.0
  archive="lcu-${version}-darwin-arm64.tar.gz"
  expected=f50269ed38a1df53ef13a5bb5d98a1590e7a78db36fec6f8c1fe969b37c33ed5
  staging="$(mktemp -d)"
  trap 'rm -rf -- "$staging"' EXIT
  cd "$staging"
  /usr/bin/curl --proto '=https' --proto-redir '=https' -fLsS \
    "https://github.com/amontlabs/lcu/releases/download/v${version}/${archive}" -o "$archive"
  printf '%s  %s\n' "$expected" "$archive" > SHA256
  /usr/bin/shasum -a 256 -c SHA256
  /usr/bin/tar -xzf "$archive"
  /bin/bash "lcu-${version}-darwin-arm64/scripts/install.sh" \
    --existing-app "$chatgpt_app" --prefix "$lcu_prefix" --runtime-only
)

if [[ ! -x "$lcu" ]]; then
  install_lcu
fi
if [[ "$target" != gemini ]]; then
  "$lcu" setup --agent antigravity --scope user --approval ask --yes
  printf 'Reopen Antigravity to load the lcu server.\n'
fi
if [[ "$target" == antigravity ]]; then exit 0; fi

relay_dir="$HOME/.local/share/codex-computer-use-relay"
/bin/mkdir -p -m 700 "$relay_dir"
relay_file="$relay_dir/relay.mjs"
if [[ "$scripts_dir/relay.mjs" != "$relay_file" ]]; then
  /usr/bin/install -m 600 "$scripts_dir/relay.mjs" "$relay_file"
fi
"$node_path" "$relay_file" init
printf '\nGemini Mac → Customize → Connectors → Custom → Local MCP\n'
printf 'Name: Codex Computer Use (LCU)\nCommand: %q %q client\n\n' "$node_path" "$relay_file"
printf 'Keep this Terminal window open while using the relay. Control-C stops it.\n'
exec "$node_path" "$relay_file" serve
