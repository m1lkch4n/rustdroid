#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
ENGINE="$ROOT/engine"
PIN="5ad955a955f3c8ab63da3b7e0cbd26924f38e964"

if [[ ! -f "$ENGINE/FORK.md" ]]; then
	printf 'Missing vendored engine fork provenance: %s\n' "$ENGINE/FORK.md" >&2
	exit 2
fi
if ! grep -q "Commit: \`$PIN\`" "$ENGINE/FORK.md"; then
	printf 'engine/FORK.md does not record expected pin %s\n' "$PIN" >&2
	exit 1
fi
if ! grep -q '^MIT License$' "$ENGINE/LICENSE"; then
	printf 'Vendored root LICENSE no longer identifies MIT.\n' >&2
	exit 1
fi
if [[ ! -s "$ENGINE/THIRD_PARTY_NOTICES.md" ]]; then
	printf 'Vendored third-party notices are missing or empty.\n' >&2
	exit 1
fi

source_markers="$(
	cd "$ENGINE" && grep -rn -i -E 'Starling|PolyForm Shield|97dd365|Additional Terms' \
		--include='*.rs' --include='*.java' --include='*.kt' --include='*.c' --include='*.h' --include='*.wgsl' . || true
)"
if [[ -n "$source_markers" ]]; then
	printf 'Review these source-code marker matches; do not treat them as cleared:\n%s\n' "$source_markers" >&2
	exit 1
fi

(
	cd "$ENGINE"
	python3 tools/check_public_tree.py
)

printf 'MIT engine pin and source scan OK: %s\n' "$PIN"
printf 'Keyword scan is a regression guard, not a substitute for provenance or legal review.\n'
