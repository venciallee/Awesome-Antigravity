#!/bin/bash
set -euo pipefail

usage() {
  printf 'Usage: bash %s [both|antigravity|gemini] [--stop-hook-only]\n' "$0"
}

target=''
stop_hook_only=0
for arg in "$@"; do
  case "$arg" in
    both|antigravity|gemini)
      if [[ -n "$target" ]]; then usage >&2; exit 2; fi
      target="$arg"
      ;;
    --stop-hook-only)
      stop_hook_only=1
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      usage >&2
      exit 2
      ;;
  esac
done
target="${target:-both}"
if [[ "$stop_hook_only" -eq 1 && "$target" == gemini ]]; then
  echo '--stop-hook-only applies only to Antigravity.' >&2
  exit 2
fi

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
skill_source="$scripts_dir/../../codex-computer-use/SKILL.md"
antigravity_skill="$HOME/.gemini/config/skills/codex-computer-use/SKILL.md"
relay_dir="$HOME/.local/share/codex-computer-use-relay"
gemini_skill="$relay_dir/skills/codex-computer-use/SKILL.md"

# A standalone copy of the setup skill may have no sibling skill directory.
skill_staging=''
if [[ ! -r "$skill_source" ]]; then
  skill_staging="$(mktemp -d)"
  trap 'rm -rf -- "$skill_staging"' EXIT
  skill_source="$skill_staging/SKILL.md"
  revision=fc68caf6fd439b4eb74c15bc9432d6c5c64223d7
  expected_skill=487a3e765548a5a782716e655f23a578aba5452a62534ce503015f757c8ca4f3
  /usr/bin/curl --proto '=https' --proto-redir '=https' -fLsS \
    "https://raw.githubusercontent.com/venciallee/Awesome-Antigravity/$revision/skills/codex-computer-use/SKILL.md" \
    -o "$skill_source"
  (cd "$skill_staging" && printf '%s  SKILL.md\n' "$expected_skill" | /usr/bin/shasum -a 256 -c -)
fi

install_skill() {
  local destination="$1"
  /bin/mkdir -p -- "$(dirname -- "$destination")"
  if ! /usr/bin/cmp -s "$skill_source" "$destination"; then
    /usr/bin/install -m 644 "$skill_source" "$destination"
  fi
}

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

printf '\nmacOS app approval: When authorizing a new app, lcu-owner-auth may ask to allow Computer Use to control it.\n'
printf 'Check the app name and approve in the macOS dialog with Touch ID or your Mac login password.\n'
printf 'An “always allow” approval lasts until it is revoked.\n\n'

prune_antigravity_hooks() {
  local hooks_file="$HOME/.gemini/config/hooks.json"
  local lcu_node="$lcu_prefix/current/agent-tools/node/bin/node"
  if [[ ! -f "$hooks_file" ]]; then return; fi
  "$lcu_node" -e '
    const fs = require("node:fs");
    const path = process.argv[1];
    const data = JSON.parse(fs.readFileSync(path, "utf8"));
    const lcuHooks = data && typeof data === "object" ? data.lcu : null;
    if (!lcuHooks || typeof lcuHooks !== "object") process.exit(0);
    for (const event of ["SessionStart", "PreInvocation"]) {
      if (!Array.isArray(lcuHooks[event])) continue;
      const kept = lcuHooks[event].filter(
        (entry) => !(entry && typeof entry.command === "string" && entry.command.endsWith("adapters/antigravity.mjs --hook"))
      );
      if (kept.length > 0) lcuHooks[event] = kept;
      else delete lcuHooks[event];
    }
    const tmp = `${path}.tmp.${process.pid}`;
    const mode = fs.statSync(path).mode & 0o777;
    fs.writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, { mode });
    fs.renameSync(tmp, path);
  ' "$hooks_file"
}

if [[ "$target" != gemini ]]; then
  "$lcu" setup --agent antigravity --scope user --approval ask --yes
  if [[ "$stop_hook_only" -eq 1 ]]; then
    prune_antigravity_hooks
    printf 'Antigravity hooks: kept Stop only in %s (removed SessionStart and PreInvocation).\n' "$HOME/.gemini/config/hooks.json"
  else
    printf 'Antigravity hooks registered in %s: Stop (required for turn/cursor cleanup), plus SessionStart and PreInvocation (run on every conversation to inject LCU instructions and guard missed Stop events).\n' "$HOME/.gemini/config/hooks.json"
    printf 'If you do not want SessionStart/PreInvocation running in normal chats, rerun with --stop-hook-only to keep Stop only.\n'
  fi
  if [[ -e "$antigravity_skill" || -L "$antigravity_skill" ]] &&
    ! /usr/bin/cmp -s "$skill_source" "$antigravity_skill"; then
    printf 'Kept the existing Antigravity skill at %s.\n' "$antigravity_skill"
  else
    install_skill "$antigravity_skill"
    printf 'Antigravity skill ready: %s\n' "$antigravity_skill"
  fi
  printf 'Reopen Antigravity to load the lcu server.\n'
fi
if [[ "$target" == antigravity ]]; then exit 0; fi

/bin/mkdir -p -m 700 "$relay_dir"
install_skill "$gemini_skill"
relay_file="$relay_dir/relay.mjs"
if [[ "$scripts_dir/relay.mjs" != "$relay_file" ]]; then
  /usr/bin/install -m 600 "$scripts_dir/relay.mjs" "$relay_file"
fi
"$node_path" "$relay_file" init
printf '\nGemini Mac → Customize → Connectors → Custom → Local MCP\n'
printf 'Name: Codex Computer Use (LCU)\nCommand: %q %q client\n\n' "$node_path" "$relay_file"
printf 'Gemini Mac → Customize → Skills → Create → Upload skill\n'
printf 'Import file: %s\nSave as codex-computer-use if it is missing from Skills.\n\n' "$gemini_skill"
printf 'Keep this Terminal window open while using the relay. Control-C stops it.\n'
if [[ -n "$skill_staging" ]]; then
  rm -rf -- "$skill_staging"
  trap - EXIT
fi
exec "$node_path" "$relay_file" serve
