#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
UPSTREAM="$TMP/skills"
DEST="$ROOT/.agents/skills"

command -v git >/dev/null 2>&1 || { echo "Git is required." >&2; exit 1; }

git clone --depth 1 https://github.com/mattpocock/skills.git "$UPSTREAM"
mkdir -p "$DEST"

selected=(
  skills/engineering/setup-matt-pocock-skills
  skills/engineering/ask-matt
  skills/engineering/wayfinder
  skills/engineering/grill-with-docs
  skills/engineering/to-spec
  skills/engineering/to-tickets
  skills/engineering/implement
  skills/engineering/retro
  skills/engineering/prototype
  skills/engineering/diagnosing-bugs
  skills/engineering/research
  skills/engineering/tdd
  skills/engineering/domain-modeling
  skills/engineering/codebase-design
  skills/engineering/code-review
  skills/productivity/grilling
  skills/productivity/handoff
  skills/productivity/writing-for-agents
  skills/productivity/wait-what
)

for relative in "${selected[@]}"; do
  name="$(basename "$relative")"
  source="$UPSTREAM/$relative"
  destination="$DEST/$name"

  test -f "$source/SKILL.md" || { echo "Missing SKILL.md: $relative" >&2; exit 1; }
  test ! -e "$destination" || { echo "Refusing to overwrite existing: $destination" >&2; exit 1; }

  cp -R "$source" "$destination"
  echo "Installed $name"
done

mkdir -p "$DEST/THIRD_PARTY_LICENSES"
cp "$UPSTREAM/LICENSE" "$DEST/THIRD_PARTY_LICENSES/Matt-Pocock-skills-MIT-LICENSE"

echo "Finished. Refresh Antigravity and verify skill discovery."
