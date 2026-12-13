"""Knobs for the dostavista widget. Edit freely: nothing here is compiled, the
poller re-reads it on restart and the taffybar side reads no config at all."""
import os
import shutil

# The actual home point is a home address and this repo is public, so it lives
# outside it, in ~/Dropbox/dostavista_config.py. The fallback is a city-centre
# point tests can import from a fresh clone; the poller refuses to poll on it
# (HOME_IS_REAL) rather than print distances measured from a lie.
LOCAL_PATH = os.environ.get("DV_LOCAL_CONFIG") or os.path.expanduser(
    "~/Dropbox/dostavista_config.py")

try:
    import importlib.util as _ilu
    _spec = _ilu.spec_from_file_location("dv_local", LOCAL_PATH)
    _local = _ilu.module_from_spec(_spec)
    _spec.loader.exec_module(_local)
    HOME_LAT, HOME_LON = _local.HOME_LAT, _local.HOME_LON
# Exception, not ImportError: a missing file here raises FileNotFoundError
except Exception:
    HOME_LAT, HOME_LON = 55.7558, 37.6173
    HOME_IS_REAL = False
else:
    HOME_IS_REAL = True

# applied to first AND last point server-side, then to every point locally.
# It is a query parameter, not a constant baked into the app: the handover
# measured 2000 m working server-side, so 1500 m needs no LSPosed-side change.
RADIUS_M = 1500

POLL_WORKING_S = 30
POLL_IDLE_S = 300
POLL_ERROR_S = 300
NEW_HIGHLIGHT_S = 300
MAX_CONSECUTIVE_FAILURES = 3
SEEN_TTL_S = 12 * 3600

# Maximum orders exported into state.json and rendered for the bar tooltip.
# taffybar.hs dynamically lays cards across up to the monitor width and caps rows
# to the monitor height, then pages through the rest on mouse-wheel scroll.
TOP_N = 24
# The card image sizes itself to these. At this size a card holds a horizontal
# spread to 1120 m and a vertical one to 824 m before it drops from z15 to z14.
# At a 1.5 km radius the two ends can be 3 km apart, so more cards now start at
# z14, which is also where the whole ring fits and reads as a scale reference.
# Home never gets cut off at any size; that is what fit_zoom guarantees.
PREVIEW_W = 440
PREVIEW_H = 308
PREVIEW_ZOOM_MAX = 17

# osm.de is a licensed mirror (FOSSGIS) that keeps Cyrillic names, so the chain
# is honest all the way down. Rejected, so it isn't re-litigated:
#   yandex core-renderer-tiles - richest labels, but its grid is not the XYZ
#     grid: measured ~29 tiles north of the same tile number at z15, and that is
#     not a whole number of tiles, so no constant offset fixes it. It also starts
#     answering 200 with blank 2-colour tiles once you probe it a few dozen times.
#   openstreetmap.org - one fixed block tile for every coordinate without a Referer
#   osmfr - romanises every label ("Leninginskii prospekt")
BASEMAP_SOURCES = ["osm.de", "osmfr", "opentopomap"]
TILE_CACHE_MAX_MB = 200

SESSION_FILE = os.path.expanduser("~/.dv_session")

_cache_root = os.path.join(
    os.environ.get("XDG_CACHE_HOME") or os.path.expanduser("~/.cache"),
    "dostavista")
CACHE_DIR = _cache_root
PREVIEW_DIR = os.path.join(_cache_root, "previews")
TILE_CACHE_DIR = os.path.join(_cache_root, "tiles")
STATE_PATH = os.path.join(_cache_root, "state.json")
SEEN_PATH = os.path.join(_cache_root, "seen.json")
# written by the live poller so a left-click on the bar can SIGUSR1 it for an
# immediate poll (the idle sleep is 300 s - far too long after going online)
PID_PATH = os.path.join(_cache_root, "poller.pid")

# A --user unit gets systemd's minimal PATH (coreutils/findutils/grep/sed/systemd)
# and never sees /run/current-system/sw/bin, so "magick" and "notify-send" are
# simply not found there. The service unit also exports a real PATH; this is the
# belt-and-braces fallback for hand-run polls and for before that unit is rebuilt.
MAGICK_BIN = shutil.which("magick") or "/run/current-system/sw/bin/magick"
NOTIFY_BIN = shutil.which("notify-send") or "/run/current-system/sw/bin/notify-send"

# deny_reason is a 7-valued enum, not a boolean: matching "any non-null" reads
# "you are banned" as "you are offline" and the widget goes quiet on a block.
IDLE_DENY = "courier_is_not_working"
DENY_WORDS = {
    "courier_is_temporarily_banned": "бан",
    "courier_temporarily_banned": "бан",
    "courier_balance_is_below_minimum": "баланс",
    "courier_on_demand_enabled": "он-деманд",
    "disabled_in_region": "регион",
    "disabled_by_outdated_location": "локация",
    "courier_disabled_by_outdated_location": "локация",
    "courier_is_foreign_not_from_eaes": "EAES",
}
