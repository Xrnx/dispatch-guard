#!/usr/bin/env bash
# Build the dispatch-guard-sh zip: the companion plugin for chats where the hooks module does not load.
# A hooks.json that lists "modules" is skipped whole in those chats, so the command hooks ship as a
# separate plugin with no hooks module. Its code is hooks/sh/ (shared with this repo); only the two
# manifests in sh-plugin/ are its own.
# Usage: tools/build-sh-zip.sh <out.zip>
set -euo pipefail
here="$(cd "$(dirname "$0")/.." && pwd)"
out="$(realpath -m "${1:?usage: build-sh-zip.sh out.zip}")"
tmp="$(mktemp -d)"
trap 'rc=$?; rm -rf "$tmp"; [ "$rc" = 0 ] && echo "RESULT: OK" || echo "RESULT: FAILED (exit $rc)"' EXIT
ver() { python3 -c 'import json,sys;print(json.load(open(sys.argv[1]))["version"])' "$1"; }
# The companion is versioned on its own (it can ship without a main-plugin release); CHANGELOG.md must carry its line.
sj="$(ver "$here/sh-plugin/plugin.json")"
# The claude.ai upload form rejects a plugin description over 500 characters.
python3 -c 'import json,sys;n=len(json.load(open(sys.argv[1]))["description"]);sys.exit(0 if n<=500 else "description is "+str(n)+" chars; the upload limit is 500")' "$here/sh-plugin/plugin.json"
grep -q -- "^- $sj companion: " "$here/CHANGELOG.md" || { echo "CHANGELOG.md has no line '- $sj companion: ...'" >&2; exit 1; }
grep -q '"modules"' "$here/sh-plugin/hooks.json" && { echo "sh-plugin/hooks.json must not list modules" >&2; exit 1; }
d="$tmp/dispatch-guard-sh"
mkdir -p "$d/.claude-plugin" "$d/hooks/sh"
cp "$here/sh-plugin/plugin.json" "$d/.claude-plugin/plugin.json"
cp "$here/sh-plugin/hooks.json" "$d/hooks/hooks.json"
for f in dg-hook.mjs checks.mjs checks-worker.mjs patterns.json card-fallback.txt; do cp "$here/hooks/sh/$f" "$d/hooks/sh/$f"; done
DG_NO_RESULT=1 "$here/tools/confidentiality-scan.sh" "$d"
rm -f "$out"
(cd "$tmp" && zip -qr "$out" dispatch-guard-sh)
echo "built $out"
