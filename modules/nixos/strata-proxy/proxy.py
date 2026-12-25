#!/usr/bin/env python3
"""Forward /v1/* to the Strata engine's own API server, skipping the host gateway's request-body cap.

Why this exists: apps/host/server/index.mjs reads /v1/messages with readBody(req, 12*1024*1024) and
answers 500 "Request body too large" above it, so a turn carrying more than ~9 MB of base64 pictures
fails before the engine sees it. serve/server.py accepts 256 MiB (CHUNKED_BODY_MAX). The cap is not
configurable upstream: the literal is written at each call site and readBody takes the limit as a plain
argument.

Why a proxy instead of pointing clients at 18500 directly: that port is bound to 127.0.0.1 and its API
key is regenerated on every model load (native-control.mjs randomBytes(32) into a fresh instance
config), so a client's copy of it goes stale. Both are re-read here on every request.

Why it downscales large inline images: strata-nemochonk's GPU Pixtral encoder allocates its
activation buffer in one cudaMalloc(&act, off) and scales head-chunking (1 -> 16) to keep S+P up to
1 GiB, so large images can OOM VRAM on 24 GB cards (especially with long context KV cache). Capping
by total pixels (STRATA_MAX_IMAGE_PIXELS, default 320000) keeps worst-case fp32 activation scratch
under ~584 MiB across aspect ratios while keeping GPU vision enabled.

Clients authenticate with the same key they already use for Strata's share port, read from
~/.strata/data/state.json (serving.apiKey). Without that file this proxy serves nothing.
"""
from __future__ import annotations

import base64
from collections import OrderedDict
import glob
import hashlib
import http.client
import io
import json
import os
import re
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

try:
    from PIL import Image, ImageOps
except ImportError:
    Image = None
    ImageOps = None

BIND = os.environ.get("STRATA_PROXY_BIND", "127.0.0.1")
PORT = int(os.environ.get("STRATA_PROXY_PORT", "18600"))
MAX_BODY = int(os.environ.get("STRATA_MAX_BODY_MIB", "512")) << 20
# The engine legitimately thinks for minutes on a long prompt, so this is an idle window, not a
# deadline for the turn. Without it a request the engine never answers sits on an open socket
# forever: the client keeps its slot and every other thread queues behind nothing.
ENGINE_TIMEOUT = float(os.environ.get("STRATA_ENGINE_TIMEOUT", "600"))
MAX_IMAGE_PIXELS = int(os.environ.get("STRATA_MAX_IMAGE_PIXELS", "320000"))
MAX_IMAGE_SIDE = int(os.environ.get("STRATA_MAX_IMAGE_SIDE", "1540"))
IMAGE_PATHS = ("/v1/messages", "/v1/chat/completions")
IMAGE_CACHE_MAX = 64
_DATA_URL_RE = re.compile(r"^data:([^;,]+);base64,(.*)$", re.DOTALL)

DATA = os.path.expanduser(os.environ.get("STRATA_DATA_DIR", "~/.strata/data"))
INSTANCE_GLOB = os.path.join(DATA, "native-instances", "*.json")
STATE_FILE = os.path.join(DATA, "state.json")

key_cache = {"mtime": None, "value": None}
key_lock = threading.Lock()
image_cache: OrderedDict[tuple[bytes, int, int], tuple[str, str] | None] = OrderedDict()
image_cache_lock = threading.Lock()
_pil_warned = False


def host_api_key():
    """The key Strata's own share port uses, so clients keep one credential. Re-read when the file
    changes: the app rewrites it when the person regenerates it in the UI."""
    with key_lock:
        try:
            mtime = os.stat(STATE_FILE).st_mtime
        except OSError:
            return None
        if key_cache["mtime"] != mtime:
            try:
                key_cache["value"] = json.load(open(STATE_FILE)).get("serving", {}).get("apiKey")
                key_cache["mtime"] = mtime
            except (OSError, ValueError):
                return None
        return key_cache["value"]


def engine_target():
    """(host, port, api_key) of the running engine: the newest instance config, because Strata writes a
    new one with a new random key on every model load."""
    files = glob.glob(INSTANCE_GLOB)
    if not files:
        raise RuntimeError("no Strata instance config: load the model in Strata first")
    cfg = json.load(open(max(files, key=os.path.getmtime)))
    return cfg.get("host", "127.0.0.1"), int(cfg["port"]), cfg["api_key"]


def authorized(headers) -> bool:
    want = host_api_key()
    if not want:
        return False
    got = headers.get("authorization") or headers.get("x-api-key") or ""
    return got == f"Bearer {want}" or got == want


def target_image_size(w: int, h: int, max_pixels: int, max_side: int) -> tuple[int, int] | None:
    """Return proportional (nw, nh) fitting within max_side and max_pixels, or None if unchanged."""
    if w <= 0 or h <= 0:
        return None
    scale = 1.0
    if max_side > 0 and max(w, h) > max_side:
        scale = min(scale, max_side / float(max(w, h)))
    if max_pixels > 0 and (w * scale) * (h * scale) > max_pixels:
        scale = min(scale, (max_pixels / float(w * h)) ** 0.5)
    if scale >= 1.0:
        return None
    nw = max(1, int(round(w * scale)))
    nh = max(1, int(round(h * scale)))
    if max_side > 0:
        nw = min(nw, max_side)
        nh = min(nh, max_side)
    while max_pixels > 0 and nw * nh > max_pixels and (nw > 1 or nh > 1):
        if nw >= nh and nw > 1:
            nw -= 1
        elif nh > 1:
            nh -= 1
    if nw >= w and nh >= h:
        return None
    return nw, nh


def _has_alpha(im) -> bool:
    return im.mode in ("RGBA", "LA", "PA") or (im.mode == "P" and "transparency" in im.info)


def resize_base64_image(data_b64: str, media_type: str) -> tuple[str, str] | None:
    """Downscale a base64 image if it exceeds MAX_IMAGE_PIXELS or MAX_IMAGE_SIDE.

    Returns (new_media_type, new_data_b64), or None to keep the original untouched.
    """
    global _pil_warned
    if MAX_IMAGE_PIXELS <= 0 and MAX_IMAGE_SIDE <= 0:
        return None
    if Image is None or ImageOps is None:
        if not _pil_warned:
            _pil_warned = True
            sys.stderr.write("strata-proxy: Pillow not installed; image resizing disabled\n")
        return None

    try:
        raw = base64.b64decode(data_b64, validate=False)
    except Exception:
        return None

    cache_key = (hashlib.sha256(raw).digest(), MAX_IMAGE_PIXELS, MAX_IMAGE_SIDE)
    with image_cache_lock:
        if cache_key in image_cache:
            image_cache.move_to_end(cache_key)
            return image_cache[cache_key]

    result: tuple[str, str] | None = None
    try:
        with Image.open(io.BytesIO(raw)) as im:
            ow, oh = im.size
            target = target_image_size(ow, oh, MAX_IMAGE_PIXELS, MAX_IMAGE_SIDE)
            if target is not None:
                im = ImageOps.exif_transpose(im)
                # Re-check after applying EXIF orientation, which can swap width/height.
                ew, eh = im.size
                target = target_image_size(ew, eh, MAX_IMAGE_PIXELS, MAX_IMAGE_SIDE)
                if target is not None:
                    nw, nh = target
                    resized = im.resize((nw, nh), Image.Resampling.LANCZOS)
                    out_buf = io.BytesIO()
                    mt = (media_type or "").lower()
                    if mt in ("image/jpeg", "image/jpg") and not _has_alpha(resized):
                        if resized.mode != "RGB":
                            resized = resized.convert("RGB")
                        resized.save(out_buf, format="JPEG", quality=90)
                        out_mt = "image/jpeg"
                    else:
                        if resized.mode not in ("RGB", "RGBA", "L", "LA"):
                            resized = resized.convert("RGBA" if _has_alpha(resized) else "RGB")
                        resized.save(out_buf, format="PNG")
                        out_mt = "image/png"
                    out_bytes = out_buf.getvalue()
                    result = (out_mt, base64.b64encode(out_bytes).decode("ascii"))
                    sys.stderr.write(
                        f"strata-proxy: resized image {ew}x{eh} -> {nw}x{nh} "
                        f"({out_mt}, {len(raw) / 1024:.0f} KiB -> {len(out_bytes) / 1024:.0f} KiB)\n"
                    )
    except Exception as e:
        sys.stderr.write(f"strata-proxy: skipping image resize ({e})\n")
        return None

    with image_cache_lock:
        image_cache[cache_key] = result
        image_cache.move_to_end(cache_key)
        while len(image_cache) > IMAGE_CACHE_MAX:
            image_cache.popitem(last=False)
    return result


def _walk_and_shrink(node) -> bool:
    changed = False
    if isinstance(node, list):
        for item in node:
            if _walk_and_shrink(item):
                changed = True
        return changed
    if not isinstance(node, dict):
        return False

    ntype = node.get("type")
    if ntype == "image":
        src = node.get("source")
        if isinstance(src, dict) and src.get("type") == "base64" and isinstance(src.get("data"), str):
            res = resize_base64_image(src["data"], src.get("media_type", ""))
            if res is not None:
                src["media_type"], src["data"] = res
                changed = True
    elif ntype == "image_url":
        iu = node.get("image_url")
        if isinstance(iu, dict) and isinstance(iu.get("url"), str):
            m = _DATA_URL_RE.match(iu["url"])
            if m:
                mt, data_b64 = m.group(1), m.group(2)
                res = resize_base64_image(data_b64, mt)
                if res is not None:
                    out_mt, out_b64 = res
                    iu["url"] = f"data:{out_mt};base64,{out_b64}"
                    changed = True

    content = node.get("content")
    if isinstance(content, list) and _walk_and_shrink(content):
        changed = True
    return changed


def maybe_shrink_request_images(path: str, headers, body: bytes) -> bytes:
    if (MAX_IMAGE_PIXELS <= 0 and MAX_IMAGE_SIDE <= 0) or not body:
        return body
    route = path.split("?", 1)[0]
    if route not in IMAGE_PATHS:
        return body
    enc = (headers.get("content-encoding") or "").strip().lower()
    if enc and enc != "identity":
        return body
    if b"base64" not in body:
        return body
    try:
        payload = json.loads(body)
    except Exception:
        return body
    messages = payload.get("messages") if isinstance(payload, dict) else None
    if not isinstance(messages, list):
        return body
    if not _walk_and_shrink(messages):
        return body
    return json.dumps(payload, separators=(",", ":")).encode("utf-8")


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):
        sys.stderr.write("%s - %s\n" % (self.log_date_time_string(), fmt % args))

    def do_GET(self):
        self.proxy(b"")

    def do_POST(self):
        length = int(self.headers.get("content-length") or 0)
        if length > MAX_BODY:
            self.reply(413, {"error": {"type": "invalid_request_error",
                                       "message": f"body over {MAX_BODY >> 20} MiB"}})
            return
        self.proxy(self.rfile.read(length))

    def proxy(self, body: bytes):
        if not self.path.startswith("/v1"):
            self.reply(404, {"error": {"type": "not_found_error", "message": "this proxy serves /v1 only"}})
            return
        if not authorized(self.headers):
            self.reply(401, {"error": {"type": "authentication_error", "message": "missing or wrong API key"}})
            return
        try:
            host, port, key = engine_target()
        except Exception as e:
            self.reply(503, {"error": {"type": "server_error", "message": str(e)}})
            return

        if body:
            body = maybe_shrink_request_images(self.path, self.headers, body)

        conn = http.client.HTTPConnection(host, port, timeout=ENGINE_TIMEOUT)
        headers_sent = False
        try:
            headers = {k: v for k, v in self.headers.items()
                       if k.lower() not in ("host", "content-length", "connection", "authorization")}
            headers["host"] = f"{host}:{port}"
            headers["authorization"] = f"Bearer {key}"
            headers["content-length"] = str(len(body))
            conn.request(self.command, self.path, body=body, headers=headers)
            up = conn.getresponse()
            self.send_response(up.status)
            for k, v in up.getheaders():
                if k.lower() in ("transfer-encoding", "connection", "content-length"):
                    continue
                self.send_header(k, v)
            if up.length is not None and up.length >= 0:
                self.send_header("Content-Length", str(up.length))
            else:
                # The engine answers HTTP/1.0 with no length for a streamed turn. Re-framing it as
                # "body ends when the connection closes" is the only honest option: a Content-Length of
                # None fetches fine in urllib but makes node's undici fail the whole request.
                self.send_header("Connection", "close")
                self.close_connection = True
            self.end_headers()
            headers_sent = True
            # HTTP/1.0 upstream: up.length is the whole body or None for a stream. Flush per chunk
            # either way, or a streamed answer sits in this buffer and the client sees nothing.
            if up.length is not None and up.length >= 0:
                left = up.length
                while left > 0:
                    chunk = up.read(min(1 << 16, left))
                    if not chunk:
                        break
                    self.wfile.write(chunk)
                    self.wfile.flush()
                    left -= len(chunk)
            else:
                while True:
                    chunk = up.read(1 << 16)
                    if not chunk:
                        break
                    self.wfile.write(chunk)
                    self.wfile.flush()
        except (BrokenPipeError, ConnectionResetError):
            pass                        # the client hung up mid-turn; the engine cancels on its own
        except Exception as e:
            if headers_sent:
                # A status line already went out: a second reply would land in the body. Close
                # instead, so the client sees a truncated turn and retries it.
                self.close_connection = True
            else:
                status = 504 if isinstance(e, TimeoutError) else 502
                try:
                    self.reply(status, {"error": {"type": "server_error",
                                                   "message": f"proxy to {host}:{port}: {e}"}})
                except Exception:
                    pass
        finally:
            conn.close()

    def reply(self, status: int, payload: dict):
        data = json.dumps(payload).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)


if __name__ == "__main__":
    srv = ThreadingHTTPServer((BIND, PORT), Handler)
    srv.daemon_threads = True
    print(f"strata proxy http://{BIND}:{PORT}/v1 -> engine (bypasses the gateway's 12 MiB body cap; "
          f"{MAX_BODY >> 20} MiB allowed; image cap {MAX_IMAGE_PIXELS} px / {MAX_IMAGE_SIDE} side)", flush=True)
    srv.serve_forever()
