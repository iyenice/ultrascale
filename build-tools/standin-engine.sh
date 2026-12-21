#!/bin/bash
while [ $# -gt 0 ]; do case "$1" in -i) IN="$2"; shift;; -o) OUT="$2"; shift;; esac; shift; done
for p in 25.00 50.00 75.00; do echo "$p%" >&2; sleep 0.3; done
convert "$IN" -filter Triangle -resize 400% "$OUT"
