#!/usr/bin/env bash
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
output="${1:-$root/dist/hecate-decider}"
case "$output" in /*) ;; *) output="$PWD/$output" ;; esac
cd "$root/bridge"

# Match the Go module and Lucien's native pin, not the movable v0.1.0 tag.
llama_revision=8667eb6bf40a5bd76dd8d3d49d3ca245a4b94d29
llama_dir="${LUCIEN_LLAMA_BUILD_DIR:-${TMPDIR:-/tmp}/hecate-go-llama-$llama_revision}"

if [[ ! -e "$llama_dir" ]]; then
  git init --quiet --object-format=sha1 "$llama_dir"
  git -C "$llama_dir" fetch --depth 1 https://github.com/the-dreaming/go-llama.git "$llama_revision" >&2
  git -C "$llama_dir" checkout --quiet --detach FETCH_HEAD
fi

if [[ "$(git -C "$llama_dir" rev-parse --show-prefix 2>/dev/null)" != '' ]] ||
   [[ "$(git -C "$llama_dir" rev-parse --verify HEAD 2>/dev/null)" != "$llama_revision" ]]; then
  printf 'Expected go-llama commit %s in %s; use a clean build directory.\n' "$llama_revision" "$llama_dir" >&2
  exit 1
fi

llama_dir="$(cd "$llama_dir" && pwd -P)"
git -C "$llama_dir" submodule update --init --recursive --checkout >&2
cmake_flags='-DBUILD_SHARED_LIBS=OFF -DLLAMA_BUILD_TESTS=OFF -DLLAMA_BUILD_EXAMPLES=OFF -DLLAMA_BUILD_SERVER=OFF -DLLAMA_BUILD_TOOLS=OFF -DLLAMA_BUILD_COMMON=OFF -DLLAMA_BUILD_APP=OFF -DGGML_NATIVE=OFF'
make -C "$llama_dir" -o submodule -o go-tidy "BUILD_JOBS=${BUILD_JOBS:--j2}" "CMAKE_FLAGS=$cmake_flags" wrapper >&2
export PKG_CONFIG_PATH="$llama_dir/build/install/lib/pkgconfig${PKG_CONFIG_PATH:+:$PKG_CONFIG_PATH}"
go test -mod=readonly ./...
mkdir -p "$(dirname "$output")"
go build -mod=readonly -trimpath -ldflags='-s -w' -o "$output" .
