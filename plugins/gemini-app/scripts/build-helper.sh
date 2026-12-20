#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PLUGIN_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
SRC_FILE="${PLUGIN_DIR}/swift/GeminiAXHelper.swift"
OUT_DIR="${PLUGIN_DIR}/bin"
OUT_BIN="${OUT_DIR}/gemini-ax-helper"

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "error: GeminiAXHelper can only be built on macOS (Darwin)." >&2
  exit 1
fi

if ! command -v swiftc >/dev/null 2>&1; then
  echo "error: swiftc not found. Install Xcode Command Line Tools (xcode-select --install)." >&2
  exit 1
fi

mkdir -p "${OUT_DIR}"

echo "Building ${OUT_BIN} from ${SRC_FILE}..."
swiftc \
  -O \
  -parse-as-library \
  -framework ApplicationServices \
  -framework AppKit \
  -framework CoreGraphics \
  -framework Foundation \
  "${SRC_FILE}" \
  -o "${OUT_BIN}"

chmod +x "${OUT_BIN}"
echo "Built: ${OUT_BIN}"
