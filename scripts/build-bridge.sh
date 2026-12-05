#!/usr/bin/env bash
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
output="${1:-$root/dist/hecate-decider}"
case "$output" in /*) ;; *) output="$PWD/$output" ;; esac
cd "$root/bridge"

go mod download github.com/the-dreaming/lucien
lucien_dir="$(go list -m -f '{{.Dir}}' github.com/the-dreaming/lucien)"
export LUCIEN_LLAMA_BUILD_DIR="${LUCIEN_LLAMA_BUILD_DIR:-${TMPDIR:-/tmp}/hecate-go-llama-v0.1.0}"
LUCIEN_PORTABLE=1 BUILD_JOBS="${BUILD_JOBS:--j2}" bash "$lucien_dir/scripts/build-native.sh" >&2
export PKG_CONFIG_PATH="$LUCIEN_LLAMA_BUILD_DIR/build/install/lib/pkgconfig${PKG_CONFIG_PATH:+:$PKG_CONFIG_PATH}"
go test -mod=readonly ./...
mkdir -p "$(dirname "$output")"
go build -mod=readonly -trimpath -ldflags='-s -w' -o "$output" .
