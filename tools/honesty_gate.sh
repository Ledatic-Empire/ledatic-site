#!/usr/bin/env bash
# honesty_gate.sh — the honesty CI gate (design spec §5.4). Blocks deploys.
#
# Rules enforced (nonzero exit on any violation):
#   R1  Managed-stat literal in HTML outside a <data> element. The registry
#       (current version, test count, module count, binary byte/MB size, tag
#       count, cadence) is built dynamically from _shared/stats.json plus
#       known drift values (141, 140, 1.1 MB...). Prose allowlist:
#       tools/honesty_allowlist.txt ("glob|ERE" per line) exempts legitimate
#       lines (years, RFC numbers, "2-pass" never matched in the first place).
#   R2  Unresolved Figure: <data class="fig"> whose data-src is missing or
#       not in the stats.json registry, or a fig element split across lines
#       (contract: one line).
#   R3  Token law: literal LIVE / "live ·" indicator copy, data-state="live",
#       --e3 or a glow-top class authored in HTML (sentinel JS only may set
#       these). CSS may DEFINE the tokens; generated `content: "live"` fails.
#   R4  Tense rot: current/this-week language within 200 chars of a closed
#       engagement name (DDA). Closed work renders past-tense only.
#   R5  Internal plumbing on a public surface: mesh-VPN vendor names, CGNAT
#       100.x.x.x / 10.42.0.x IPs, internal ports, fleet auth header names,
#       LLM model/vendor names, node hostnames, operator paths.
#   R6  Retired beacon claims (pulse format 2, staged 2026-10-18): exact
#       phrases that stopped being true when format 2 took over, matched in
#       HTML and llms.txt in every spelling (tags dropped, entities decoded,
#       line wraps collapsed, case folded), plus the cadence figure's source.
#   R7  An unfilled CUTOVER_DATE placeholder on a public surface.
#   R8  Trust the system does not have (2026-10-19 site review): the ideas,
#       not one spelling. An "independent" witness, key or node (Ledatic runs
#       every signer), "nobody controls", "no trust in us", "not ours alone",
#       "cannot be backdated" (a pulse proves not-before only), "unpredictable
#       even to us", a heartbeat "no one can rewind", a "143-line" verifier,
#       "zero C dependencies" and "no FFI" (SHIMS.md lists the C boundary),
#       "all of it Rail" and "no Python" (Python signs the pulses), and the
#       AI answer product that was parked. Matched as R6 matches.
#   R9  Em-dash ratchet: the house style forbids them. The count across every
#       public text file may only go down from tools/emdash_baseline.txt.
#   R10 Capabilities Rail cut, claimed as present (2026-11-03): a WebAssembly
#       backend, the JIT, Metal GPU kernels, the stdlib ML stack, and any
#       backend count other than the one Rail's README badge states. Matched
#       as R6 matches. A release ledger row (inside <ol class="ledger">) is
#       history and exempt. Until 2026-11-03 llms.txt, /rail and /rail/docs
#       claimed all of these for two weeks after the 2026-10-21 cut, and this
#       gate passed every morning. Also: a page calling the x402 lane unopened
#       while data/catalog.json says a dataset serves on it.
#
# Scope: R1 to R5 read *.html at repo root and in entropy/ plus _shared
# CSS/JS and shaders. R6 to R10 read every text file deploy.sh uploads: those,
# plus data/, rail/docs/, tios/, sdk/, entropy/*.py, attest/verify.sh, stats.json,
# llms.txt, robots.txt and sitemap.xml. worker/ and tools/ are server and
# operator side, not scanned.
#
# Usage: tools/honesty_gate.sh        (from anywhere; cds to repo root)
# Exit:  0 clean · 1 violations · 2 missing prerequisites

set -uo pipefail

cd "$(dirname "$0")/.."

STATS="_shared/stats.json"
ALLOWLIST="tools/honesty_allowlist.txt"
[ -f "$STATS" ] || { echo "honesty_gate: $STATS missing — run tools/gen_stats.sh first" >&2; exit 2; }
[ -f "$ALLOWLIST" ] || { echo "honesty_gate: $ALLOWLIST missing" >&2; exit 2; }

HTML_FILES=$(ls ./*.html ./entropy/*.html 2>/dev/null)
# Every text file deploy.sh uploads (keep in step with deploy_all there).
PUBLIC_TEXT=$(ls ./*.html ./entropy/*.html ./entropy/*.py ./_shared/*.css ./_shared/*.js \
  ./_shared/stats.json ./_shared/shaders/*.frag ./data/*.html ./data/*.json ./data/*.jsonl \
  ./rail/docs/*.html ./rail/docs/examples/*.html ./tios/*.html ./sdk/*.py ./attest/verify.sh \
  ./llms.txt ./robots.txt ./sitemap.xml 2>/dev/null)
ASSET_FILES=$(ls ./_shared/*.css ./_shared/*.js ./_shared/shaders/*.frag 2>/dev/null)
[ -n "$HTML_FILES" ] || { echo "honesty_gate: no HTML files found" >&2; exit 2; }

VIOLATIONS=0

SEEN=""
violate() { # rule, file:line, text — dedupes repeat hits on the same line
  case "$SEEN" in *"|$1@$2|"*) return ;; esac
  SEEN="$SEEN|$1@$2|"
  echo "FAIL [$1] $2: $3"
  VIOLATIONS=$((VIOLATIONS + 1))
}

# ── Allowlist: "glob|ERE" lines; a hit is exempt when its path matches the
#    glob AND the line content matches the ERE. '#' comments + blanks ok. ──
allowlisted() { # $1=path  $2=line-content
  local path="$1" content="$2" glob re
  while IFS='|' read -r glob re; do
    case "$glob" in ''|'#'*) continue ;; esac
    # shellcheck disable=SC2254
    case "$path" in
      $glob) if printf '%s' "$content" | grep -qE "$re"; then return 0; fi ;;
    esac
  done < "$ALLOWLIST"
  return 1
}

# ── Registry values from stats.json (dynamic — the gate tracks the
#    substrate; when the suite grows, the ban grows with it). ─────────────
eval "$(python3 - "$STATS" <<'PYEOF'
import json, sys, re
d = json.load(open(sys.argv[1]))["stats"]
ver = re.escape(d["repo:version"]["value"])
tests = d["tests:total"]["value"]
bts = str(d["repo:rail_native"]["value"])
# 1193744 -> 1,?193,?744 (matches with or without comma grouping)
parts = []
head = len(bts) % 3 or 3
parts.append(bts[:head])
for i in range(head, len(bts), 3):
    parts.append(bts[i:i+3])
bytes_re = ",?".join(parts)
print(f"REG_VERSION='{ver}'")
print(f"REG_TESTS='{tests}'")
print(f"REG_BYTES='{bytes_re}'")
print(f"REG_MODULES='{d['stdlib:modules']['value']}'")
print(f"REG_TAGS='{d['repo:tags']['value']}'")
PYEOF
)"

# Known drift values ride along with the live ones: a page hand-typing last
# year's number is exactly the lie this gate exists to catch. The trailing
# guard ([^%0-9]|$) skips SVG/CSS percentages like width="140%".
P_VERSION="${REG_VERSION}"
# A test count is a count only where the page says so: beside a test word, as
# N/N, or alone in an element (a stat tile). Until 2026-12-10 the rule banned
# the bare number anywhere, so a page blocked the deploy whenever the suite
# reached a number it already used: a colour stop 0.240, "393,264 bytes", and
# on 2026-12-07 to 12-09 two map coordinates (y="366.0") on ecorse-creek.html.
# Measured that day: the bare rule would have blocked at 65 of the counts from
# 369 to 800, this one at none (tests/honesty_gate_test_count_test.sh).
# The guards stay: a decimal fraction, a comma-grouped thousand and a
# percentage are never a test count.
T_N="(${REG_TESTS}|141|140)"
T_WORD="([Tt]ests?|[Ss]uite|[Pp]ass(ing|ed|es)?|[Cc]hecks?|[Gg]reen)"
P_TESTS="(>[[:space:]]*${T_N}[[:space:]]*<|(^|[^.,0-9])\b${T_N}/${T_N}\b|(^|[^.,0-9])\b${T_N}\b[^0-9A-Za-z%]{0,4}${T_WORD}|${T_WORD}[^0-9]{0,16}\b${T_N}\b([^%0-9]|$))"
P_BYTES="\b(${REG_BYTES})\b"
P_MB="\b1\.[0-9] ?MB\b"
P_MODULES="(>[[:space:]]*${REG_MODULES}[[:space:]]*<|\b${REG_MODULES}\b[^0-9A-Za-z]{0,4}[Ss]tdlib|\b${REG_MODULES}\b[^0-9A-Za-z]{0,4}[Mm]odule|[Ss]tdlib[^0-9]{0,16}\b${REG_MODULES}\b|[Mm]odule[s]?[^0-9]{0,16}\b${REG_MODULES}\b)"
P_TAGS="(>[[:space:]]*${REG_TAGS}[[:space:]]*<|\b${REG_TAGS} ?tag(s|ged)?\b|tag(s|ged)?[^0-9]{0,12}\b${REG_TAGS}\b|[Ff]orty[- ]five)"
P_CADENCE="(~ ?2 ?s\b|every two seconds|every ~?2 ?seconds|2 ?s cadence)"

# Self-check: the test-count pattern must still see a count and must not see
# a decimal, a coordinate or a bare number. Exit 2 (broken gate) rather than scan with a pattern that lies.
tests_selfcheck() { # $1 = 0 (must match) or 1 (must not), $2 = sample line
  local got=1
  printf '%s\n' "$2" | grep -qE "$P_TESTS" && got=0
  [ "$got" = "$1" ] || { echo "honesty_gate: test-count pattern selfcheck failed on: $2" >&2; exit 2; }
}
tests_selfcheck 0 "${REG_TESTS}/${REG_TESTS} tests"
tests_selfcheck 0 "all ${REG_TESTS} tests pass"
tests_selfcheck 1 "const c = [[0.018, 0.${REG_TESTS}, 1.${REG_TESTS}]];"
tests_selfcheck 1 "The frame you see is the first 393,${REG_TESTS} bytes"
tests_selfcheck 0 "tests pass, ${REG_TESTS} of them"
tests_selfcheck 0 "<div class=\"value\">${REG_TESTS}</div>"
tests_selfcheck 1 "<text x=\"${REG_TESTS}\" y=\"${REG_TESTS}.0\">house</text>"
tests_selfcheck 1 "<path d=\"M10.0,${REG_TESTS}.0 L${REG_TESTS}.1,610.2 Z\"/>"
tests_selfcheck 1 "answers HTTP ${REG_TESTS}, and the status is ${REG_TESTS}"

R1_PATTERNS=("$P_VERSION" "$P_TESTS" "$P_BYTES" "$P_MB" "$P_MODULES" "$P_TAGS" "$P_CADENCE")

# ── R1: managed literals outside <data> ──────────────────────────────────
for f in $HTML_FILES; do
  rel="${f#./}"
  # Strip complete single-line <data>…</data> spans, then scan what's left.
  stripped=$(sed -E 's|<data[^>]*>[^<]*</data>||g' "$f")
  for pat in "${R1_PATTERNS[@]}"; do
    while IFS= read -r hit; do
      [ -n "$hit" ] || continue
      lineno="${hit%%:*}"
      content="${hit#*:}"
      if ! allowlisted "$rel" "$content"; then
        violate "R1 managed-stat outside <data>" "$rel:$lineno" "$(printf '%s' "$content" | sed -E 's/^[[:space:]]+//' | cut -c1-110)"
      fi
    done < <(printf '%s\n' "$stripped" | grep -nE "$pat" || true)
  done
done

# ── R2: unresolved / malformed Figures ───────────────────────────────────
KNOWN_KEYS=$(python3 -c "import json;print(' '.join(json.load(open('$STATS'))['stats'].keys()))")
for f in $HTML_FILES; do
  rel="${f#./}"
  while IFS= read -r hit; do
    [ -n "$hit" ] || continue
    lineno="${hit%%:*}"
    content="${hit#*:}"
    # fig element must close on its own line (injector + gate are line-wise)
    if ! printf '%s' "$content" | grep -q '</data>'; then
      violate "R2 fig <data> not closed on one line" "$rel:$lineno" "$(printf '%.110s' "$content")"
      continue
    fi
    src=$(printf '%s' "$content" | grep -oE 'data-src="[^"]*"' | head -1 | sed -E 's/data-src="([^"]*)"/\1/')
    if [ -z "$src" ]; then
      violate "R2 fig <data> missing data-src" "$rel:$lineno" "$(printf '%.110s' "$content")"
    else
      case " $KNOWN_KEYS " in
        *" $src "*) : ;;
        *) violate "R2 unresolved Figure data-src=\"$src\"" "$rel:$lineno" "$(printf '%.110s' "$content")" ;;
      esac
    fi
  done < <(grep -nE '<data[^>]*class="[^"]*\bfig\b' "$f" || true)
done

# ── R3: token law — earned glow / LIVE are JS-set only ───────────────────
R3_HTML='(>[[:space:]]*LIVE[[:space:]]*<|\blive (·|&middot;)|data-state="live"|--e3\b|class="[^"]*\bglow-top\b)'
for f in $HTML_FILES; do
  rel="${f#./}"
  while IFS= read -r hit; do
    [ -n "$hit" ] || continue
    lineno="${hit%%:*}"; content="${hit#*:}"
    if ! allowlisted "$rel" "$content"; then
      violate "R3 authored liveness (JS-set only)" "$rel:$lineno" "$(printf '%s' "$content" | sed -E 's/^[[:space:]]+//' | cut -c1-110)"
    fi
  done < <(grep -nE "$R3_HTML" "$f" || true)
done
for f in ./_shared/*.css; do
  [ -f "$f" ] || continue
  rel="${f#./}"
  while IFS= read -r hit; do
    [ -n "$hit" ] || continue
    lineno="${hit%%:*}"; content="${hit#*:}"
    violate "R3 CSS generated liveness" "$rel:$lineno" "$(printf '%.110s' "$content")"
  done < <(grep -nE '(content:[[:space:]]*["'"'"'][[:space:]]*live|\bglow-top\b)' "$f" || true)
done

# ── R4: tense rot near closed engagements (200-char window, cross-line) ──
R4_OUT=$(python3 - $HTML_FILES <<'PYEOF'
import re, sys
closed = re.compile(r'\bDDA\b|Drive Digital', re.I)
tense = re.compile(r'\bcurrent(ly)?\b|\bthis week\b', re.I)
for path in sys.argv[1:]:
    text = open(path).read()
    for m in closed.finditer(text):
        lo, hi = max(0, m.start() - 200), m.end() + 200
        window = text[lo:hi]
        t = tense.search(window)
        if t:
            line = text.count("\n", 0, m.start()) + 1
            snip = " ".join(window[max(0, t.start()-40):t.end()+40].split())
            print(f"{path.lstrip('./')}:{line}: '{t.group(0)}' within 200 chars of '{m.group(0)}' … {snip[:90]}")
PYEOF
)
if [ -n "$R4_OUT" ]; then
  while IFS= read -r line; do
    violate "R4 tense rot near closed engagement" "${line%%:*}:${line#*:}" ""
  done <<< "$R4_OUT"
fi

# ── R5: internal plumbing strings on public surfaces ─────────────────────
R5_PATTERNS=(
  '[Tt]ail[s]cale'
  '\b100\.[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}\b'
  '\b10\.42\.0\.[0-9]{1,3}\b'
  ':(9101|8443|8444|8445|5590|8081|8080)\b'
  '[Xx]-[Ff]leet-[Tt]oken|[Xx]-[Bb]eacon-[Tt]oken|[Xx]-[Ll]akes-[Tt]oken'
  # Internal-stack model names are plumbing. Vendor names in comparative or
  # capability copy ("No OpenAI API", "TLS client live against Anthropic's
  # public API") are legitimate claims and stay allowed.
  '\b([Qq]wen|[Gg]emma|[Jj]osiefied|[Ll]lama-?[0-9]|[Mm]istral|[Cc]laude|GPT-[0-9])\b'
  'studio\.local|mini\.local|\bfleet_agent\b|launchctl|LaunchAgent|LaunchDaemon'
  'localhost:[0-9]+|127\.0\.0\.1'
  '~/\.(fleet|ledatic)\b'
)
for f in $HTML_FILES $ASSET_FILES; do
  rel="${f#./}"
  for pat in "${R5_PATTERNS[@]}"; do
    while IFS= read -r hit; do
      [ -n "$hit" ] || continue
      lineno="${hit%%:*}"; content="${hit#*:}"
      if ! allowlisted "$rel" "$content"; then
        violate "R5 internal plumbing" "$rel:$lineno" "$(printf '%s' "$content" | sed -E 's/^[[:space:]]+//' | cut -c1-110)"
      fi
    done < <(grep -nE "$pat" "$f" || true)
  done
done

# ── R6: retired beacon claims (pulse format 2) ───────────────────────────
#    Each phrase below was on /entropy or /llms.txt and stopped being true
#    when pulse format 2 took over the chain (spec: entropy/spec.html). A
#    phrase is matched as a reader sees it: tags dropped, entities decoded,
#    curly quotes, tildes and hyphens folded, line wraps collapsed, case
#    ignored, so it cannot come back in a spelling the gate never checked.
R6_OUT=$(python3 - "$STATS" $PUBLIC_TEXT <<'PYEOF'
import html, json, os, re, sys
PHRASES = [
    "SHA-256 of the plasma state",                 # format 2 hashes a canonical message
    "prev_hash || state_hash",                     # ditto
    "same frame that gets SHA-256",                # /entropy/frame/current is not the hashed bytes
    "bytes that just got SHA-256",                 # llms.txt's form of the same claim
    "every ~2 s",                                  # the cadence is exactly 2 s
    "cosigned by an independent witness",          # the witness is a machine Ledatic runs
    "independently observed and Ed25519-cosigned", # ditto
    "checks each link it sees",                    # the witness does not check links yet
    "public store at the edge",                    # the store is the Ledatic origin behind a tunnel
    "does not control alone",                      # Ledatic runs every signer
    "no Ledatic trust required",                   # ditto
]
# R8: the ideas, as patterns over the folded text (lowercase, one space).
TRUST = [
    (r"\bindependent(ly)?[ -](physical |edge )?(witness|witnesses|key|keys|node|machine|hardware|signer)\b",
     "the witness is a Pi that Ledatic runs"),
    (r"\bindependent fleet0\b", "fleet0 is a Pi that Ledatic runs"),
    (r"\bindependently (observed|witnessed|co-?signed)\b", "Ledatic runs every signer"),
    (r"\bseparately controlled\b", "Ledatic controls the witness"),
    (r"\b(nobody|no one|no-one) controls\b", "Ledatic runs every signer"),
    (r"\bno trust in us\b", "anchored receipts trust our Worker key"),
    (r"\bnot ours alone\b", "only Ledatic holds the witness key"),
    (r"\bshares? no infrastructure\b", "same operator, same tailnet"),
    (r"\b(cannot|can't|can ?not) be backdated\b", "a pulse proves not-before only"),
    (r"\bunpredictable even to us\b", "the solver is deterministic"),
    (r"\b(nobody|no one) can (rewind|fabricate|retro-?fabricate)\b|\bretro-?fabricat", "the operator holds every key"),
    (r"\b143[- ]line|\b143 lines of rail\b", "verify.rail is 204 lines; the button runs proof-tray.js"),
    (r"\b(zero|no) c (dependenc|deps\b|extension)|\bno ffi\b", "SHIMS.md lists the C boundary"),
    (r"\ball of it rail\b|\bno python\b", "Python signs the pulses; a Worker serves the site"),
    (r"\bper-release attestations are not published\b", "47 of 48 tags serve an attestation"),
    (r"\bevery answer ships a proof\b|\bai you can check\b", "no AI answer product is live (parked 2026-09-05)"),
]
TRUST = [(re.compile(p), why) for p, why in TRUST]
# R10: what Rail cut on 2026-10-19 and 2026-10-21 (Rail CHANGELOG.md, v5.6.0, Removed).
CUT = [
    (r"\b(wasm|webassembly) backend\b|\brail_native wasm\b|\b(compiles?|compiled|compiling) (rail )?to (wasm|webassembly)\b|\bbackends?\b[^.]{0,80}\b(wasm|webassembly)\b",
     "the WebAssembly backend was cut on 2026-10-21"),
    (r"\bjit[- ]emit|\b(self-hosted|pure-rail|in-process) jit\b|\bjit[- ]first repl\b",
     "the JIT was cut on 2026-10-21"),
    (r"\bmetal gpu (kernels?|matmul)\b|\b(emits|emitted|writes) (its own )?(metal |gpu )+kernels\b",
     "Metal was cut on 2026-10-21"),
    (r"\breverse-mode autodiff\b|\bautograd\b|\b(llm|attested)[- ]training substrate\b|\btrains an? (small )?transformer\b",
     "the stdlib ML stack was cut on 2026-10-21"),
]
# The x402 lane, as data/catalog.json states it: a page may not call a serving lane unopened
# (2026-11-03: /data said "not serving yet" five days after Verified-Pairs went live on Base).
try:
    _cat = json.load(open("data/catalog.json", encoding="utf-8"))
    SERVING = [d["name"] for d in _cat.get("datasets", [])
               if str((d.get("x402") or {}).get("status", "")).startswith("serving")]
except (OSError, ValueError, KeyError):
    SERVING = []
    print("R10\tdata/catalog.json\tunreadable: the x402 claims cannot be compared with it")
UNOPENED = re.compile(r"\bnot serving yet\b|\bpublished intent, not a live lane\b|\bpaid endpoints are not (live|serving)\b")
CUT = [(re.compile(p), why) for p, why in CUT]
NUMS = {"one": 1, "two": 2, "three": 3, "four": 4, "five": 5, "six": 6, "seven": 7, "eight": 8}
BACKENDS = re.compile(r"\b(one|two|three|four|five|six|seven|eight|\d+) backends\b")
README = os.path.expanduser("~/projects/rail-https/README.md")
try:
    m = re.search(r"badge/backends-(\d+)-", open(README, encoding="utf-8").read())
except OSError:
    m = None
if not m:
    print(f"R10\t{README}\tno backends badge to compare the site's counts with")
N_BACKENDS = int(m.group(1)) if m else -1
LEDGER = re.compile(r'<ol class="ledger[^"]*">.*?</ol>', re.S)
CUT_SAID = re.compile(r"\b(was|were|been) (cut|removed)\b|\bcut on 20\d\d-|\bleft on 20\d\d-")

FOLD = {"‘": "'", "’": "'", "ʼ": "'", "“": '"', "”": '"',
        "∼": "~", "˜": "~", "～": "~", "‐": "-", "‑": "-"}
TOKEN = re.compile(r"<[^>]*>|&#?\w+;|\s+|.", re.S)
ATTR = re.compile(r'\s[\w:-]+="([^"]*)"')      # every quoted attribute value

def fold(text):
    """Reader's-eye text, plus the source line of every character in it."""
    out, lines, line = [], [], 1
    for m in TOKEN.finditer(text):
        t = m.group(0)
        if t.startswith("<") and len(t) > 1:
            piece = ""
        elif t.startswith("&") and t.endswith(";"):
            piece = html.unescape(t)
        else:
            piece = t
        piece = re.sub(r"\s+", " ", "".join(FOLD.get(c, c) for c in piece))
        if piece == " " and out and out[-1] == " ":
            piece = ""
        for c in piece.casefold():
            out.append(c)
            lines.append(line)
        line += t.count("\n")
    return "".join(out), lines

stats_path, files = sys.argv[1], sys.argv[2:]
for path in files:
    try:
        raw = open(path, encoding="utf-8").read()
    except OSError:
        continue
    src = raw.splitlines()
    # Body text as one stream, and every quoted attribute value on its own
    # (meta descriptions and og cards are public copy too).
    streams = [fold(raw)]
    history = set()                         # source lines inside release ledger rows
    for m in LEDGER.finditer(raw):
        a = raw.count("\n", 0, m.start()) + 1
        history.update(range(a, a + m.group(0).count("\n") + 1))
    for m in ATTR.finditer(raw):
        t, ls = fold(m.group(1))
        base = raw.count("\n", 0, m.start(1))
        streams.append((t, [base + n for n in ls]))
    for text, lines in streams:
        for phrase in PHRASES:
            want = fold(phrase)[0]
            at = text.find(want)
            while at >= 0:
                snip = " ".join(src[lines[at] - 1].split())[:90]
                print(f"R6\t{path.lstrip('./')}:{lines[at]}\t'{phrase}' in: {snip}")
                at = text.find(want, at + 1)
        for rx, why in TRUST:
            for m in rx.finditer(text):
                snip = " ".join(src[lines[m.start()] - 1].split())[:90]
                print(f"R8\t{path.lstrip('./')}:{lines[m.start()]}\t'{m.group(0)}' ({why}) in: {snip}")
        hits = [(m, why) for rx, why in CUT for m in rx.finditer(text)]
        if SERVING:
            hits += [(m, f"data/catalog.json says {SERVING[0]} serves over x402") for m in UNOPENED.finditer(text)]
        hits += [(m, f"Rail's README counts {N_BACKENDS} backends") for m in BACKENDS.finditer(text)
                 if int(NUMS.get(m.group(1), m.group(1) if m.group(1).isdigit() else -1)) != N_BACKENDS]
        for m, why in hits:
            if lines[m.start()] in history:
                continue
            # A sentence that says the thing was cut is the truth, not the claim.
            lo = text.rfind(". ", 0, m.start()) + 1
            hi = text.find(". ", m.end())
            if CUT_SAID.search(text[lo:hi if hi >= 0 else len(text)]):
                continue
            snip = " ".join(src[lines[m.start()] - 1].split())[:90]
            print(f"R10\t{path.lstrip('./')}:{lines[m.start()]}\t'{m.group(0)}' ({why}) in: {snip}")
cad = json.load(open(stats_path))["stats"].get("beacon:cadence", {})
for name, val in [("display", cad.get("display", ""))] + sorted((cad.get("formats") or {}).items()):
    if "~" in str(val):
        print(f"R6\t{stats_path}:beacon:cadence.{name}\trenders '{val}'; the cadence is exactly 2 s (tools/gen_stats.sh)")
PYEOF
)
if [ -n "$R6_OUT" ]; then
  while IFS=$'\t' read -r rule loc what; do
    case "$rule" in
      R6) violate "R6 retired beacon claim" "$loc" "$what" ;;
      R10) violate "R10 contradicted by what Rail or the catalog says today" "$loc" "$what" ;;
      *)  violate "R8 trust the system does not have" "$loc" "$what" ;;
    esac
  done <<< "$R6_OUT"
fi

# ── R7: placeholders that must be filled before a deploy ─────────────────
#    entropy.html names format 2's cutover as the literal token CUTOVER_DATE
#    until the day it happens; the deploy that ships it fills in the date.
for f in $HTML_FILES llms.txt; do
  [ -f "$f" ] || continue
  rel="${f#./}"
  while IFS= read -r hit; do
    [ -n "$hit" ] || continue
    violate "R7 unfilled CUTOVER_DATE placeholder" "$rel:${hit%%:*}" "$(printf '%s' "${hit#*:}" | sed -E 's/^[[:space:]]+//' | cut -c1-110)"
  done < <(grep -n 'CUTOVER_DATE' "$f" || true)
done

# ── R9: em-dash ratchet ──────────────────────────────────────────────────
#    Every spelling a reader sees as an em-dash. The count may fall; it may
#    never rise above the committed baseline. When it falls, lower the
#    baseline in the same commit so the ratchet holds the gain.
EMDASH_BASELINE_FILE="tools/emdash_baseline.txt"
[ -f "$EMDASH_BASELINE_FILE" ] || { echo "honesty_gate: $EMDASH_BASELINE_FILE missing" >&2; exit 2; }
EMDASH_BASELINE=$(tr -dc '0-9' < "$EMDASH_BASELINE_FILE")
EMDASH_NOW=$(python3 - $PUBLIC_TEXT <<'PYEOF'
import re, sys
rx = re.compile("\u2014|&mdash;|&#8212;|&#x0*2014;", re.I)
print(sum(len(rx.findall(open(p, encoding="utf-8", errors="replace").read())) for p in sys.argv[1:]))
PYEOF
)
if [ "$EMDASH_NOW" -gt "$EMDASH_BASELINE" ]; then
  violate "R9 em-dash ratchet" "public text" "$EMDASH_NOW em-dashes, baseline $EMDASH_BASELINE: new ones were added (use a colon, comma, period or parentheses)"
elif [ "$EMDASH_NOW" -lt "$EMDASH_BASELINE" ]; then
  echo "honesty_gate: em-dashes down to $EMDASH_NOW from $EMDASH_BASELINE; lower $EMDASH_BASELINE_FILE to $EMDASH_NOW" >&2
fi

# ── Verdict ──────────────────────────────────────────────────────────────
if [ "$VIOLATIONS" -gt 0 ]; then
  echo "honesty_gate: $VIOLATIONS violation(s) — deploy blocked." >&2
  exit 1
fi
echo "honesty_gate: clean ($(echo "$HTML_FILES" | wc -w | tr -d ' ') pages, $(echo "$ASSET_FILES" | wc -w | tr -d ' ') assets)."
