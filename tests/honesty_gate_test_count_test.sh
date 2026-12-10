#!/usr/bin/env bash
# R1's test-count rule, through the real gate: a hand-typed count still fails,
# and a number that only happens to equal the count (a map coordinate, an HTTP
# status, a byte size) no longer blocks the deploy.
# Run: tests/honesty_gate_test_count_test.sh (exit 1 on any miss).
# Why: on 2026-12-07 to 12-09 the suite stood at 366 and two SVG coordinates on
# ecorse-creek.html (y="366.0") blocked three morning deploys.
# Each case copies the working tree, sets the count or plants one line, and
# runs tools/honesty_gate.sh on the copy.
set -uo pipefail
cd "$(dirname "$0")/.."
[ -f _shared/stats.json ] || ./tools/gen_stats.sh >/dev/null 2>&1
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
fails=0
N=$(python3 -c "import json;print(json.load(open('_shared/stats.json'))['stats']['tests:total']['value'])")

fresh() {  # a copy of the working tree as deploy.sh would see it
  rm -rf "$T/tree"; mkdir -p "$T/tree"
  { git ls-files; git ls-files --others --exclude-standard; echo _shared/stats.json; } \
    | sort -u | while IFS= read -r f; do [ -f "$f" ] && rsync -R "$f" "$T/tree/"; done
}

count() {  # the suite stands at $1 (ensure_ascii off: the file's bytes otherwise stay as they are)
  python3 - "$1" <<'PYEOF'
import json, sys
p = "_shared/stats.json"
d = json.load(open(p, encoding="utf-8"))
d["stats"]["tests:total"]["value"] = int(sys.argv[1])
json.dump(d, open(p, "w", encoding="utf-8"), indent=2, ensure_ascii=False)
PYEOF
}

expect() {  # expect <name> <rc wanted> <rule tag or -> <shell that plants the case>
  local name=$1 want=$2 tag=$3 plant=$4 out rc
  fresh
  (cd "$T/tree" && eval "$plant")
  out=$(cd "$T/tree" && tools/honesty_gate.sh 2>&1); rc=$?
  if [ "$rc" != "$want" ]; then
    echo "FAIL $name: rc=$rc, want $want"; printf '%s\n' "$out" | grep '^FAIL' | cut -c1-150 | head -4
    fails=$((fails+1)); return
  fi
  if [ "$tag" != "-" ] && ! printf '%s\n' "$out" | grep -q "FAIL \[$tag"; then
    echo "FAIL $name: no $tag line"; fails=$((fails+1)); return
  fi
  echo "ok   $name"
}

expect "clean tree passes"                         0 -  ":"
# The incident, and the next numbers the pages already use (measured 2026-12-10).
expect "suite at 366: map coordinates pass"        0 -  "count 366"
expect "suite at 378: path data passes"            0 -  "count 378"
expect "suite at 404: an HTTP status passes"       0 -  "count 404"
expect "suite at 512: a byte size passes"          0 -  "count 512"
# What must still fail: the count, typed by hand where a reader takes it as the count.
expect "typed in prose"                            1 R1 "printf '<p>all $N tests pass</p>\n' >> rail.html"
expect "typed as a ratio"                          1 R1 "printf '<p>$N/$N on every push</p>\n' >> index.html"
expect "typed after the word"                      1 R1 "printf '<p>the suite is at $N now</p>\n' >> rail.html"
expect "alone in a stat tile"                      1 R1 "printf '<div class=\"v\">$N</div>\n' >> system.html"
expect "typed in an SVG label"                     1 R1 "printf '<svg><text x=\"1\" y=\"2\">$N tests</text></svg>\n' >> ecorse-creek.html"
expect "last year's count (141)"                   1 R1 "printf '<p>141 tests green</p>\n' >> rail.html"
# What must pass: the same number, meaning something else.
expect "a coordinate equal to the count"           0 -  "printf '<svg><path d=\"M1.0,$N.0 L$N.1,2.0\"/><text x=\"$N\" y=\"$N.0\">house</text></svg>\n' >> ecorse-creek.html"
expect "a bare number equal to the count"          0 -  "printf '<p>answers HTTP $N after $N frames</p>\n' >> data.html"

[ "$fails" -eq 0 ] && echo "all passed" || echo "$fails FAILED"
exit $(( fails > 0 ))
