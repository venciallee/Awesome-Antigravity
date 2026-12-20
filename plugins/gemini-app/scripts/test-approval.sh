#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
dir=$(mktemp -d)
trap 'rm -f "$dir/check"; rmdir "$dir"' EXIT
swiftc -parse-as-library -D TEST_APPROVAL swift/GeminiAXHelper.swift test/Approval.swift -o "$dir/check"
"$dir/check"
