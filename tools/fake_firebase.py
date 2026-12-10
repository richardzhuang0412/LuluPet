#!/usr/bin/env python3
"""In-memory stand-in for the Firebase Realtime Database REST API (the subset LuluPet uses).

    python3 tools/fake_firebase.py [--port 8765] [--reject] [--cors]

Then set the app's database URL to http://127.0.0.1:8765.

Supported:
  GET    <path>.json                      subtree or null
  GET    <path>.json?orderBy="ts"&startAt=N   children with ts >= N
         &endAt=N                         … and ts <= N (either bound alone works too)
         &limitToFirst=K / &limitToLast=K only the K children with the smallest / largest ts (ties by key)
         + Accept: text/event-stream      SSE: initial `put` of the matching children, then one
                                          `put` per new child, `keep-alive` every 15 s
  GET    <path>.json?shallow=true         only the keys: object children read as `true`
  PUT    <path>.json                      store body, echo it
  PATCH  <path>.json                      merge the body's children into the node, echo the body (a stream on
                                          that node gets a `patch` event with path "/")
  POST   <path>.json                      append child with a time-ordered push id -> {"name": id}
  DELETE <path>.json                      remove subtree
  GET    + X-Firebase-ETag: true          the response carries `ETag: <tag of the value>`
  PUT / DELETE + if-match: <etag>         conditional write (Firebase REST "conditional requests"): done only when
                                          the tag matches the current value; `if-match: null_etag` = only if the
                                          location is empty. Otherwise 412 with the current value and its ETag.
                                          (if-match on PATCH / POST → 400.) Group slot claiming relies on this.
  Streams below /groups/ follow Firebase more closely: changes deeper than a direct child (e.g. a PUT of
  `presence/m2/room` on a `presence` stream, a PATCH of `presence/m2`) and deletions are delivered too (also of the
  streamed node or a node above it, e.g. the whole group: `put` of null at "/"). Streams
  elsewhere keep the historical subset (direct children, no deletions) so existing tests are unaffected.
  --reject                                every request gets 401 {"error": "Permission denied"}
  --cors                                  every response carries Access-Control-Allow-Origin: * and OPTIONS
                                          preflights are answered (for the web client served from another port)
  --stream-delay-ms N                     hold each live stream `put` for N ms (simulates a slow network, e.g.
                                          so two near-simultaneous sends both leave before either arrives)
"""
import argparse
import hashlib
import json
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, unquote, urlsplit

KEEPALIVE_SECONDS = 15

tree = {}
changes = []          # (seq, parent path parts, child key, value) for every POST/PUT, used by streams;
                      # a PATCH is recorded as (seq, node path parts, None, merged children)
cond = threading.Condition()
push_counter = 0
log_lock = threading.Lock()


def log(msg):
    with log_lock:
        print(time.strftime("%H:%M:%S"), msg, flush=True)


def split_path(raw):
    path = unquote(raw)
    if path.endswith(".json"):
        path = path[: -len(".json")]
    return [p for p in path.split("/") if p]


def get_node(parts):
    node = tree
    for p in parts:
        if not isinstance(node, dict) or p not in node:
            return None
        node = node[p]
    return node


def set_node(parts, value):
    if not parts:
        global tree
        tree = value if isinstance(value, dict) else {}
        return
    node = tree
    for p in parts[:-1]:
        if not isinstance(node.get(p), dict):
            node[p] = {}
        node = node[p]
    if value is None:
        node.pop(parts[-1], None)
    else:
        node[parts[-1]] = value


def etag_of(value):
    """ETag of a value. Not Firebase's algorithm (clients must treat it as opaque), but it changes with the value."""
    raw = json.dumps(value, sort_keys=True, ensure_ascii=False, separators=(",", ":")).encode()
    return hashlib.sha1(raw).hexdigest()[:20]


def etag_matches(if_match, value):
    return value is None if if_match == "null_etag" else if_match == etag_of(value)


def next_push_id():
    global push_counter
    push_counter += 1
    # Millisecond clock + counter keeps ids sortable in creation order.
    return "-%013d%06d" % (int(time.time() * 1000), push_counter)


class Query:
    """orderBy (a child key) with optional startAt / endAt (inclusive) and limitToFirst / limitToLast."""

    def __init__(self, order_by=None, start_at=None, end_at=None, first=None, last=None):
        self.order_by, self.start_at, self.end_at, self.first, self.last = order_by, start_at, end_at, first, last


def parse_query(query):
    q = {k: v[-1] for k, v in parse_qs(query).items()}
    order_by = q.get("orderBy")
    if order_by is not None:
        order_by = json.loads(order_by)
    start_at = json.loads(q["startAt"]) if "startAt" in q else None
    end_at = json.loads(q["endAt"]) if "endAt" in q else None
    first = int(q["limitToFirst"]) if "limitToFirst" in q else None
    last = int(q["limitToLast"]) if "limitToLast" in q else None
    if (first is not None and first < 1) or (last is not None and last < 1) or (first is not None and last is not None):
        raise ValueError("bad limit")
    return Query(order_by, start_at, end_at, first, last)


def matches(value, q):
    if q.order_by is None or (q.start_at is None and q.end_at is None):
        return True
    if not isinstance(value, dict):
        return False
    v = value.get(q.order_by)
    try:
        return v is not None and (q.start_at is None or v >= q.start_at) and (q.end_at is None or v <= q.end_at)
    except TypeError:
        return False


def sort_key(item, order_by):
    key, value = item
    v = value.get(order_by) if isinstance(value, dict) else None
    # Firebase order: missing first, then numbers, then strings; ties by key.
    if v is None:
        return (0, 0, "", key)
    if isinstance(v, (int, float)) and not isinstance(v, bool):
        return (1, v, "", key)
    return (2, 0, str(v), key)


def filtered(node, q):
    if q.order_by is None:
        return node
    if not isinstance(node, dict):
        return None
    items = [(k, v) for k, v in node.items() if matches(v, q)]
    if q.first is not None or q.last is not None:
        items.sort(key=lambda it: sort_key(it, q.order_by))
        items = items[: q.first] if q.first is not None else items[-q.last:]
    return dict(items) or None


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.0"
    reject = False
    cors = False
    stream_delay = 0.0

    def log_message(self, fmt, *args):
        pass  # we log request lines ourselves

    def end_headers(self):
        if self.cors:
            self.send_header("Access-Control-Allow-Origin", "*")
            self.send_header("Access-Control-Expose-Headers", "ETag")
        super().end_headers()

    def do_OPTIONS(self):
        # CORS preflight (only meaningful with --cors; answered even under --reject, like the real server).
        log("%s %s" % (self.command, self.path))
        self.send_response(204)
        if self.cors:
            self.send_header("Access-Control-Allow-Methods", "GET, PUT, PATCH, POST, DELETE, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Content-Type, Accept, If-Match, X-Firebase-ETag")
            self.send_header("Access-Control-Max-Age", "600")
        self.send_header("Content-Length", "0")
        self.end_headers()

    def send_json(self, status, obj, etag=None):
        body = json.dumps(obj, ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        if etag is not None:
            self.send_header("ETag", etag)
        self.end_headers()
        self.wfile.write(body)

    def read_body(self):
        n = int(self.headers.get("Content-Length") or 0)
        raw = self.rfile.read(n) if n else b""
        return json.loads(raw) if raw else None

    def start(self):
        log("%s %s" % (self.command, self.path))
        if self.reject:
            self.send_json(401, {"error": "Permission denied"})
            return None
        url = urlsplit(self.path)
        return split_path(url.path), url.query

    def do_GET(self):
        r = self.start()
        if r is None:
            return
        parts, query = r
        try:
            q = parse_query(query)
        except (ValueError, KeyError):
            self.send_json(400, {"error": "bad query"})
            return
        if "text/event-stream" in (self.headers.get("Accept") or ""):
            self.stream(parts, q)
            return
        with cond:
            node = filtered(get_node(parts), q)
        if "shallow=true" in query.split("&"):
            # Real Firebase: object children become `true`, primitive values are returned as they are.
            node = {k: (True if isinstance(v, dict) else v) for k, v in node.items()} if isinstance(node, dict) else node
        want_tag = (self.headers.get("X-Firebase-ETag") or "").lower() == "true"
        self.send_json(200, node, etag_of(node) if want_tag else None)

    def precondition(self, parts):
        """Under `cond`: None when the write may go ahead, else the current value (→ 412)."""
        if_match = self.headers.get("if-match")
        if if_match is None:
            return None
        current = get_node(parts)
        return None if etag_matches(if_match, current) else {"value": current}

    def refuse_if_match(self):
        if self.headers.get("if-match") is not None:
            self.send_json(400, {"error": "if-match is supported on PUT and DELETE only"})
            return True
        return False

    def do_PUT(self):
        r = self.start()
        if r is None:
            return
        parts, _ = r
        body = self.read_body()
        with cond:
            failed = self.precondition(parts)
            if failed is None:
                set_node(parts, body)
                if parts:
                    changes.append((len(changes), parts[:-1], parts[-1], body))
                cond.notify_all()
        if failed is not None:
            self.send_json(412, failed["value"], etag_of(failed["value"]))
            return
        self.send_json(200, body)

    def do_PATCH(self):
        r = self.start()
        if r is None:
            return
        parts, _ = r
        if self.refuse_if_match():
            return
        body = self.read_body()
        if not isinstance(body, dict):
            self.send_json(400, {"error": "Invalid data; couldn't parse JSON object."})
            return
        with cond:
            for key, value in body.items():
                set_node(parts + [key], value)
            changes.append((len(changes), parts, None, body))
            cond.notify_all()
        self.send_json(200, body)

    def do_POST(self):
        r = self.start()
        if r is None:
            return
        parts, _ = r
        if self.refuse_if_match():
            return
        body = self.read_body()
        with cond:
            key = next_push_id()
            set_node(parts + [key], body)
            changes.append((len(changes), parts, key, body))
            cond.notify_all()
        self.send_json(200, {"name": key})

    def do_DELETE(self):
        r = self.start()
        if r is None:
            return
        parts, _ = r
        with cond:
            failed = self.precondition(parts)
            if failed is None:
                set_node(parts, None)
                if parts:
                    changes.append((len(changes), parts[:-1], parts[-1], None))
                cond.notify_all()
        if failed is not None:
            self.send_json(412, failed["value"], etag_of(failed["value"]))
            return
        self.send_json(200, None)

    def sse(self, event, data):
        self.wfile.write(("event: %s\ndata: %s\n\n" % (event, json.dumps(data, ensure_ascii=False))).encode())
        self.wfile.flush()

    def stream(self, parts, q):
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()
        peer = "%s:%d" % self.client_address
        try:
            with cond:
                cursor = len(changes)
                snapshot = filtered(get_node(parts), q)
            self.sse("put", {"path": "/", "data": snapshot})
            deadline = time.monotonic() + KEEPALIVE_SECONDS
            while True:
                with cond:
                    while len(changes) == cursor and time.monotonic() < deadline:
                        cond.wait(deadline - time.monotonic())
                    new = changes[cursor:]
                    cursor = len(changes)
                full_firebase = bool(parts) and parts[0] == "groups"
                for _, parent, key, value in new:
                    if full_firebase:
                        ev = deep_event(parts, parent, key, value)
                        if ev is not None:
                            self.sse(ev[0], ev[1])
                            deadline = time.monotonic() + KEEPALIVE_SECONDS
                            continue
                    if key is None:   # PATCH of this very node: one `patch` event with the changed children
                        if parent == parts:
                            data = {k: v for k, v in value.items() if v is None or matches(v, q)}
                            if data:
                                self.sse("patch", {"path": "/", "data": data})
                                deadline = time.monotonic() + KEEPALIVE_SECONDS
                        continue
                    if parent == parts and value is not None and matches(value, q):
                        if self.stream_delay:
                            time.sleep(self.stream_delay)
                        self.sse("put", {"path": "/" + key, "data": value})
                        deadline = time.monotonic() + KEEPALIVE_SECONDS
                if time.monotonic() >= deadline:
                    self.sse("keep-alive", None)
                    deadline = time.monotonic() + KEEPALIVE_SECONDS
        except (BrokenPipeError, ConnectionResetError):
            log("stream closed %s" % peer)


def deep_event(parts, parent, key, value):
    """Events that real Firebase sends and the historical subset did not (used for streams below /groups/): a change
    below a direct child, a PATCH below the streamed node, a deletion of a direct child, and a deletion of the streamed
    node itself or of a node above it (DELETE /groups/<id> = 「删除我们的群数据」: `put` of null at "/")."""
    if key is None:   # PATCH of node `parent`
        if len(parent) > len(parts) and parent[: len(parts)] == parts:
            return ("patch", {"path": "/" + "/".join(parent[len(parts):]), "data": value})
        return None
    full = parent + [key]
    if value is None and len(full) <= len(parts) and parts[: len(full)] == full:
        return ("put", {"path": "/", "data": None})
    if len(full) > len(parts) + 1 and full[: len(parts)] == parts:
        return ("put", {"path": "/" + "/".join(full[len(parts):]), "data": value})
    if parent == parts and value is None:
        return ("put", {"path": "/" + key, "data": None})
    return None


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--port", type=int, default=8765)
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--reject", action="store_true", help="answer every request with 401")
    ap.add_argument("--cors", action="store_true", help="allow cross-origin requests (Access-Control-Allow-Origin: *)")
    ap.add_argument("--stream-delay-ms", type=int, default=0, help="delay each live stream event by N ms")
    args = ap.parse_args()
    Handler.reject = args.reject
    Handler.cors = args.cors
    Handler.stream_delay = args.stream_delay_ms / 1000
    ThreadingHTTPServer.request_queue_size = 128   # the default (5) resets bursts of concurrent clients
    server = ThreadingHTTPServer((args.host, args.port), Handler)
    server.daemon_threads = True
    log("fake firebase on http://%s:%d%s%s" % (args.host, args.port, " (rejecting)" if args.reject else "",
                                               " (cors)" if args.cors else ""))
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    sys.exit(main())
