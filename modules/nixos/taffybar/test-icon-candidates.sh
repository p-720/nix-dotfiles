#!/usr/bin/env bash
# Check the pure app_id -> icon-name candidates in taffybar.hs without a
# graphical session or a bar to restart.
#
# taffybar.hs has to stay a single file (dyre copies only the config file into
# its compile dir, so a second module would never be found), which is why this
# extracts the marked block instead of importing it.
#
# $1: ghc env path; defaults to modules.taffybar.ghcEnv, like build.sh.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
ghc="${1:-$(cd /etc/nixos && nix build --impure --no-link --print-out-paths \
  .#nixosConfigurations.mysystem.config.modules.taffybar.ghcEnv)}"
out="$(mktemp -d)/icon-candidates.hs"

{
  echo '{-# LANGUAGE OverloadedStrings #-}'
  echo 'module Main where'
  echo 'import Control.Monad (forM, when)'
  echo 'import Data.List (nub, tails)'
  echo 'import qualified Data.Text as T'
  echo 'import System.Exit (exitFailure)'
  sed -n '/^-- BEGIN ICON CANDIDATES/,/^-- END ICON CANDIDATES$/p' "$here/taffybar.hs"
  cat <<'HS'

main :: IO ()
main = do
  failed <-
    forM cases $ \(input, required, forbidden) -> do
      let got = iconNameCandidates (T.pack input)
          missing = [n | n <- required, not (T.pack n `elem` got)]
          unwanted = [n | n <- forbidden, T.pack n `elem` got]
          ok = null missing && null unwanted
      putStrLn $
        if ok
          then "ok   " ++ show input ++ " -> " ++ show got
          else "FAIL " ++ show input ++ " missing " ++ show missing ++ " unwanted " ++ show unwanted
      pure (not ok)
  when (or failed) exitFailure
  where
    -- app_id -> names that must be tried, names that must never be: the
    -- required ones are the desktop-file and icon-theme spellings of the same
    -- app, the forbidden ones are the generic components an id ends with
    cases :: [(String, [String], [String])]
    cases =
      [ ("com.stremio.service", ["com.stremio.service", "stremio", "stremio-service"], ["service", "com"]),
        ("stremio-service", ["stremio-service", "stremio"], ["service"]),
        ("com.spotify.client", ["com.spotify.client", "spotify", "spotify-client"], ["client", "com"]),
        ("com.slack.Slack", ["Slack", "slack"], ["com"]),
        ("org.wezfurlong.wezterm", ["org.wezfurlong.wezterm", "wezterm"], ["org"]),
        ("org.vim.Vim", ["Vim", "vim"], []),
        ("firefox-default", ["firefox-default", "firefox"], ["default"]),
        ("chromium-browser", ["chromium-browser", "chromium"], ["browser"]),
        -- the entry is indexed by Name ("UltiMaker Cura", prose) and its Icon
        -- ("cura-icon") is unrelated to the app_id, so only the space spelling of
        -- the id reaches the entry -- and from it the Icon key
        ("UltiMaker-Cura", ["UltiMaker-Cura", "UltiMaker Cura", "cura"], []),
        ("Steam", ["Steam", "steam"], []),
        ("service", [], ["service"]),
        ("", [], [])
      ]
HS
} >"$out"

"$ghc/bin/runghc" "$out"
