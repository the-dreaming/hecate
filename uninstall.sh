#!/bin/sh
set -eu

package_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd -P)
exec pi remove "$@" "$package_dir"
