#!/usr/bin/env bash
# deploy.sh's post-deploy byte-diff, with curl and upload replaced: nothing reaches Cloudflare.
# Run: tests/deploy_bytediff_wait_test.sh [deploy.sh]   (exit 1 on any miss)
# The edge can serve the previous deploy's bytes for up to a minute after a KV write. Deploys
# #165 and #167 (2026-12-04, 12-05) failed on exactly that after one 3 s look. A fake curl
# serves stale bytes for the first STALE fetches, then the signed ones; sleep is a no-op.
# The live path (a morning deploy that meets a slow edge) is the proof this cannot give.
set -uo pipefail
cd "$(dirname "$0")/.."
DEPLOY=${1:-deploy.sh}
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
fails=0

sed -n '/^key_to_url() {$/,/^}$/p; /^strip_cf_injection() {$/,/^}$/p; /^served_sha() {/,/^}$/p; /^verify_manifest_bytes() {$/,/^}$/p' "$DEPLOY" > "$T/fn.sh"
grep -q '^verify_manifest_bytes() {' "$T/fn.sh" || { echo "FAIL: no verify_manifest_bytes in $DEPLOY"; exit 1; }

mkdir -p "$T/bin" "$T/stage"
printf 'signed bytes\n' > "$T/stage/a.txt"
SHA=$(shasum -a 256 "$T/stage/a.txt" | cut -d' ' -f1)
printf 'a.txt\t%s\t13\n' "$SHA" > "$T/manifest.tsv"
cat > "$T/bin/curl" <<'SH'
#!/bin/sh
n=$(cat "$FAKE_COUNT" 2>/dev/null || echo 0); n=$((n + 1)); echo "$n" > "$FAKE_COUNT"
if [ "$n" -le "$STALE" ]; then printf 'previous deploy\n'; else cat "$FRESH"; fi
SH
chmod +x "$T/bin/curl"

# case <name> <stale fetches> <want exit> <want uploads> [env]
case_() {
  local name=$1 stale=$2 want=$3 wantup=$4 env=${5:-}
  rm -f "$T/count"; : > "$T/uploads"
  out=$(env $env PATH="$T/bin:$PATH" FAKE_COUNT="$T/count" STALE="$stale" FRESH="$T/stage/a.txt" \
        SITE_ORIGIN=https://example.invalid STAGE_DIR="$T/stage" MANIFEST_TSV="$T/manifest.tsv" MANIFEST_N=7 UPLOADS="$T/uploads" \
        bash -c "sleep() { :; }; upload() { echo \"\$2\" >> \"\$UPLOADS\"; }; . '$T/fn.sh'; verify_manifest_bytes" 2>&1)
  rc=$?
  up=$(wc -l < "$T/uploads" 2>/dev/null | tr -d ' '); up=${up:-0}
  if [ "$rc" != "$want" ] || [ "$up" != "$wantup" ]; then
    echo "FAIL $name: exit $rc (want $want), uploads $up (want $wantup)"
    printf '%s\n' "$out" | sed 's/^/     /'
    fails=$((fails + 1))
  else
    echo "ok   $name"
  fi
}

case_ "fresh at once: no re-upload"                         0   0 0
case_ "stale for 2 fetches: one re-upload, settles"         2   0 1
case_ "stale for 10 fetches (about 30 s): still settles"    10  0 1
case_ "stale for good: fails with exit 6 after the wait"    999 6 1 BYTE_DIFF_WAIT=9

[ "$fails" -eq 0 ] && echo "deploy byte-diff wait: 4/4" || { echo "deploy byte-diff wait: $fails failed"; exit 1; }
