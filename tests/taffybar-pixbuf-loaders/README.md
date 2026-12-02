# tests/taffybar-pixbuf-loaders

Pins that the bar can **decode** an svg theme icon, which is the half that was
broken: `com.stremio.Stremio` resolved in hicolor all along and gdk-pixbuf
refused to decode it, so the workspace slot drew empty. gdk-pixbuf reads exactly
one `loaders.cache`, the one gdk-pixbuf ships has no svg loader (that lives in
librsvg's separate module), so `modules.taffybar.pixbufLoaders` merges the two
and `modules.taffybar.barEnv` hands the result to both bar launches
(`GDK_PIXBUF_MODULE_FILE`).

    ./run.sh        build the cache the config produces and grade it
    ./run.sh PATH   grade the loaders.cache you name instead

Four checks: the merged cache lists an svg loader, the merged cache decodes an
svg-only theme icon and a png one, and gdk-pixbuf's own cache still refuses that
svg. The last one is the merge's reason for existing — if nixpkgs ever ships the
svg loader in the default cache it starts failing, and then both it and
`modules.taffybar.pixbufLoaders` should go away.

Needs no display and no bar: `decode.hs` calls
`pixbufNewFromFileAtScale path 18 18 True` (the bar's own icon call) straight at
a file, so no icon-theme lookup is involved. GHC comes from the deployed
`modules.taffybar.ghcEnv`, like `tests/taffybar-workspace-filter/run.sh`.

The fixtures are live theme paths (`/run/current-system/sw/share/icons/hicolor`),
not copies: this asserts about the machine the bar runs on. A theme change can
therefore move the picked file, not the verdict.

What this does **not** cover: whether an icon name resolves through the theme,
through a desktop entry, or through the candidates in `taffybar.hs`. That chain
shows up in the bar's own stderr as `taffybar: no window icon for class ...`
(once per class per bar run).
