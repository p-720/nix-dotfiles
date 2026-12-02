#!/usr/bin/env bash
# Pin that the bar can *decode* an svg theme icon, not merely find one.
#
# The empty stremio workspace slot was not a name miss: com.stremio.Stremio
# resolves in hicolor by exact app_id, and gdk-pixbuf then refused to decode it.
# The loaders.cache the bar is handed has no svg loader -- svg decoding lives in
# librsvg's separate module, and nothing on this box merges the two, so every
# svg-only theme icon drew empty while png apps were fine.
# modules.taffybar.pixbufLoaders merges them, and modules.taffybar.barEnv hands
# the result to both bar launches (and gtk-sni-tray directly).
#
# This grades the cache the config produces against an svg-only icon and a png
# one taken from the installed theme. No session, no display, no bar restart.
#
#   ./run.sh        grade the cache the config produces
#   ./run.sh PATH   grade the loaders.cache you name instead
set -euo pipefail
HERE=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
REPO=$(cd -- "$HERE/../.." && pwd)
# mysystem does not evaluate (it defines services.earlyoom.freeMemThreshold twice),
# so the attribute is pinned to a host that does, like tests/taffybar-workspace-filter.
HOST=${HOST:-oldpc}
ICONS=/run/current-system/sw/share/icons/hicolor
STREMIO=$ICONS/scalable/apps/com.stremio.Stremio.svg

out() { nix build --impure --no-link --print-out-paths "$REPO/.?submodules=1#$1" 2>/dev/null; }
GHCENV=$(out "nixosConfigurations.$HOST.config.modules.taffybar.ghcEnv")
CACHE=${1:-$(out "nixosConfigurations.$HOST.config.modules.taffybar.pixbufLoaders")}

# gdk-pixbuf's own cache, i.e. the one without the merge: the merge's reason for
# existing. `nix build` and not `nix eval` because the path has to be in the local
# store to grade against -- an eval-only path silently turns the check off.
# This is the unoverlaid input's gdk-pixbuf, so an overlay that patches
# gdk-pixbuf itself shows up here as this check changing behaviour.
PLAIN_BASE=$(nix build --impure --no-link --print-out-paths \
  --expr "let p = (builtins.getFlake (toString $REPO)).inputs.nixpkgs.legacyPackages.x86_64-linux; in p.gdk-pixbuf.out" \
  2>/dev/null | head -1)
PLAIN=$(echo "$PLAIN_BASE"/lib/gdk-pixbuf-2.0/*/loaders.cache)

# the icon whose empty slot started this, else any svg-only one in the theme
SVG=$STREMIO
[[ -f $SVG ]] || SVG=$(fd -L -t f -e svg . "$ICONS/scalable/apps" | head -1)
PNG=$(fd -L -t f -e png . "$ICONS/24x24/apps" | head -1)
[[ -n $SVG ]] || { echo "no svg theme icon under $ICONS/scalable/apps"; exit 1; }
[[ -n $PNG ]] || { echo "no png theme icon under $ICONS/24x24/apps"; exit 1; }
[[ -f $CACHE ]] || { echo "no such loaders.cache: $CACHE"; exit 1; }

fails=0
check() { # <name> <cmd...> -- passes when the command succeeds; prints its output on FAIL
  local name=$1 out rc
  shift
  out=$("$@" 2>&1) && rc=0 || rc=$?
  if ((rc == 0)); then
    printf 'PASS %s\n' "$name"
  else
    printf 'FAIL %s\n%s\n' "$name" "$out"
    fails=$((fails + 1))
  fi
}
check_fails() { # <name> <cmd...> -- passes when the command fails, same reporting
  local name=$1 out rc
  shift
  out=$("$@" 2>&1) && rc=0 || rc=$?
  if ((rc != 0)); then
    printf 'PASS %s\n' "$name"
  else
    printf 'FAIL %s\nunexpected success: %s\n' "$name" "$out"
    fails=$((fails + 1))
  fi
}

cd "$HERE"
mkdir -p out
PATH=$GHCENV/bin:$PATH ghc -outputdir out -o out/decode decode.hs

echo "svg: $SVG"
echo "png: $PNG"
check "cache-lists-svg-loader" rg -q '^"svg" ' "$CACHE"
check "svg-decodes" env GDK_PIXBUF_MODULE_FILE="$CACHE" ./out/decode "$SVG"
check "png-decodes" env GDK_PIXBUF_MODULE_FILE="$CACHE" ./out/decode "$PNG"
# The merge's reason for existing. If this starts failing, nixpkgs built
# gdk-pixbuf with glycin enabled (2.44 registers a built-in svg module under
# INCLUDE_glycin) and both this check and modules.taffybar.pixbufLoaders should
# go away. A missing cache file is a FAIL, not a skip: this is the check that
# justifies the derivation, so it must not be able to quietly stop existing.
if [[ -f $PLAIN ]]; then
  check_fails "unmerged-cache-refuses-svg" env GDK_PIXBUF_MODULE_FILE="$PLAIN" ./out/decode "$SVG"
else
  printf 'FAIL unmerged-cache-refuses-svg\nno loaders.cache under %s (glob: %s)\n' "$PLAIN_BASE" "$PLAIN"
  fails=$((fails + 1))
fi

exit $fails
