// v0.27: the WebSocket endpoint of the Node server (`GET /pairs/<id>/ws`, core/socket.js), mirroring the Worker.
// A minimal RFC 6455 server (text / close / ping / pong, fragmented messages), no npm dependencies.

import { createHash } from "node:crypto";
import { socketRoute, admitSocket, refusal, newSocketState, onFrame, onSocketGone, SOCKET_LIMITS } from "../core/socket.js";

const GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

function frame(opcode, payload) {
  const len = payload.length;
  let head;
  if (len < 126) head = Buffer.from([0x80 | opcode, len]);
  else if (len < 65536) { head = Buffer.alloc(4); head[0] = 0x80 | opcode; head[1] = 126; head.writeUInt16BE(len, 2); }
  else { head = Buffer.alloc(10); head[0] = 0x80 | opcode; head[1] = 127; head.writeBigUInt64BE(BigInt(len), 2); }
  return Buffer.concat([head, payload]);
}
const closePayload = (code, reason = "") => {
  const r = Buffer.from(String(reason).slice(0, 120));
  const b = Buffer.alloc(2 + r.length);
  b.writeUInt16BE(code, 0);
  r.copy(b, 2);
  return b;
};

/**
 * Handles an `upgrade` event. Returns false when the path is not a socket path (the caller answers 404).
 * `counters` (optional) counts upgrades and frames for the measurements in docs/upgrade-compat.md §30.
 */
export function handleUpgrade(relay, req, sock, head, { ip = "?", counters = null, log = () => {}, client = null, onOpen = null } = {}) {
  const url = new URL(req.url, "http://relay");
  const route = socketRoute(url.pathname);
  const key = req.headers["sec-websocket-key"];
  if (!route || req.method !== "GET" || (req.headers.upgrade ?? "").toLowerCase() !== "websocket" || !key) {
    onOpen?.(404);
    sock.end("HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
    return;
  }
  if (counters) counters.upgrades++;
  const accept = createHash("sha1").update(key + GUID).digest("base64");
  sock.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
    + `Sec-WebSocket-Accept: ${accept}\r\n\r\n`);
  sock.setNoDelay(true);
  let closed = false;
  const send = (opcode, payload) => { if (!closed && !sock.destroyed) sock.write(frame(opcode, payload)); };
  const close = (code, reason) => {
    if (closed) return;
    send(0x8, closePayload(code, reason));
    closed = true;
    sock.end();
    setTimeout(() => sock.destroy(), 1000).unref();
  };

  const admitted = admitSocket(relay, route);
  onOpen?.(admitted.rid ? 101 : admitted.status);   // §38 statistics (server.mjs)
  if (!admitted.rid) {
    const r = refusal(admitted);
    close(r.code, r.reason);
    return;
  }
  const rid = admitted.rid;
  const handle = {
    state: newSocketState({ ...route, ip, now: relay.now(), client: relay.statsSink ? client : null }),
    send: (text) => send(0x1, Buffer.from(text)),
    close: (code, reason) => close(code, reason),
    save() {},
  };
  relay.addSocket(rid, handle);
  let gone = false;
  const finish = () => {
    if (gone) return;
    gone = true;
    relay.removeSocket(rid, handle);
    onSocketGone(relay, rid, handle);
  };

  let buf = head?.length ? Buffer.from(head) : Buffer.alloc(0);
  let parts = [];   // fragments of the current message
  let partsLen = 0;
  let chain = Promise.resolve();   // frames are answered in order
  const onText = (text) => {
    if (counters) counters.frames++;
    chain = chain.then(async () => {
      if (closed) return;
      try {
        const r = await onFrame(relay, rid, handle, text);
        if (r?.close) close(r.close.code, r.close.reason);
      } catch (e) {
        log(`socket frame: ${e?.message ?? e}`);
        close(1011, "internal");
      }
    });
  };
  const parse = () => {
    for (;;) {
      if (buf.length < 2) return;
      const fin = (buf[0] & 0x80) !== 0, opcode = buf[0] & 0x0f, masked = (buf[1] & 0x80) !== 0;
      let len = buf[1] & 0x7f, off = 2;
      if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); off = 4; }
      else if (len === 127) { if (buf.length < 10) return; len = Number(buf.readBigUInt64BE(2)); off = 10; }
      if (!masked) { close(1002, "unmasked"); return; }
      if (len > SOCKET_LIMITS.maxFrameBytes || partsLen + len > SOCKET_LIMITS.maxFrameBytes) { close(1009, "frame too big"); return; }
      if (buf.length < off + 4 + len) return;
      const mask = buf.subarray(off, off + 4);
      const data = Buffer.from(buf.subarray(off + 4, off + 4 + len));
      for (let i = 0; i < data.length; i++) data[i] ^= mask[i & 3];
      buf = buf.subarray(off + 4 + len);
      if (opcode === 0x8) { close(data.length >= 2 ? (data.readUInt16BE(0) === 1005 ? 1000 : data.readUInt16BE(0)) : 1000, ""); finish(); return; }
      if (opcode === 0x9) { send(0xA, data); continue; }   // ping → pong (never reaches the relay, like Cloudflare)
      if (opcode === 0xA) continue;
      if (opcode === 0x1 || opcode === 0x2 || opcode === 0x0) {
        parts.push(data);
        partsLen += data.length;
        if (!fin) continue;
        const msg = Buffer.concat(parts);
        parts = [];
        partsLen = 0;
        onText(msg.toString("utf8"));
        continue;
      }
      close(1002, "bad opcode");
      return;
    }
  };
  sock.on("data", (d) => { buf = Buffer.concat([buf, d]); parse(); });
  sock.on("close", finish);
  sock.on("error", finish);
  if (buf.length) parse();
}
