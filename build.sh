#!/usr/bin/env bash
# build.sh SOURCE OUTPUT: compiles one program without proofs, for quick tests. Needs setup-rattle.
set -euo pipefail
source=$(realpath "$1"); output=$(realpath -m "$2")
mkdir -p "$(dirname "$output")"
cd "$RATTLE_WORKSPACE"
libs="core os access heap global alloc std"
# shellcheck disable=SC2046
bazel build --output_groups=code $(for c in $libs; do echo "//library/$c"; done)
# shellcheck disable=SC2046
rattle build -O3 --unproved --table-space 4194304 --crate-name app --output "$output" \
  --library-crates core,os,access,heap,global,alloc,std \
  $(for c in $libs; do echo "$c=bazel-bin/library/$c/$c.rti"; done) app="$source",core,std
