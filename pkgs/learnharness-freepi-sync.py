#!/usr/bin/env python3
"""Hand FreePi's token to LearnHarness before it boots.

The FreePi CLI keeps a JWT in ~/.free-pi/agent/credentials.json and refreshes
it on login. The app's key store is a plain auth.json keyed by env var name,
so copy the token in under FREEPI_API_KEY (the provider patch reads that) and
leave every other stored key alone.

Runs before the app starts; never fails the launch.
"""

import json
import os
import sys

KEY_NAME = "FREEPI_API_KEY"
PROVIDER = "freepi"


def load(path, default=None):
    try:
        with open(path) as f:
            return json.load(f)
    except (OSError, ValueError):
        return default


def save(path, data):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = path + ".freepi-sync.tmp"
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w") as f:
        json.dump(data, f, indent="\t")
        f.write("\n")
    os.replace(tmp, path)


def main():
    home = os.path.expanduser("~")
    xdg = os.environ.get("XDG_CONFIG_HOME") or os.path.join(home, ".config")
    app_dir = os.path.join(xdg, "LearnHarness")
    settings_path = os.path.join(app_dir, "data", "settings.json")
    auth_path = os.path.join(app_dir, "auth.json")

    creds = load(os.path.join(home, ".free-pi", "agent", "credentials.json"), {})
    token = (creds or {}).get("token")
    if not isinstance(token, str) or not token:
        return  # not logged in to freepi; leave the app alone

    catalog = load(os.path.join(home, ".pi", "agent", "models.json"), {}) or {}
    free_pi = (catalog.get("providers") or {}).get("free-pi") or {}
    ids = [
        m["id"]
        for m in free_pi.get("models") or []
        if isinstance(m, dict) and m.get("id")
    ] or [DEFAULT_MODEL]

    auth = load(auth_path, {}) or {}
    wanted = dict(auth)
    if wanted.get(KEY_NAME) != token:
        wanted[KEY_NAME] = token
        save(auth_path, wanted)

    settings = load(settings_path, None)
    if settings is None:
        return
    slots = settings.get("models")
    if not isinstance(slots, dict):
        slots = {}
    updated = None
    for slot in ("strong", "cheap"):
        current = slots.get(slot) or {}
        model = current.get("model") or {}
        # "custom" is the old hand-typed endpoint; those ids are dead here
        if model.get("provider") in (None, "", "custom") or model.get("id") not in ids:
            slots[slot] = {
                "model": {"provider": PROVIDER, "id": ids[0]},
                "thinkingLevel": current.get("thinkingLevel") or "off",
            }
            updated = True
    if updated:
        settings["models"] = slots
        save(settings_path, settings)


DEFAULT_MODEL = "deepseek-v4.1-flash"

if __name__ == "__main__":
    try:
        main()
    except Exception as exc:  # never block the app on config plumbing
        print(f"learnharness-freepi-sync: {exc}", file=sys.stderr)
