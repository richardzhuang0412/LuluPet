// A tiny local stand-in for the relay's POST /_relay/feedback (the contract in web/js/core/feedback.js), for tests and
// local end-to-end runs. Never the live relay. Checks the body strictly and answers like the relay:
// 201 {"ok":true}; 400 bad request; 413 too large; 429 {"error":"too many"} + Retry-After; CORS for any origin.
// `mode` forces an answer ("ok" | "429" | "500" | "400"). Run by hand: node web/tests/feedback-stub.mjs [port] [mode]
// (port 0 = any; prints the address; every accepted body is printed as one JSON line).
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";

const CATS = new Set(["bug", "idea", "praise", "other"]);
const PLATFORMS = new Set(["mac", "windows", "linux", "web", "android", "ios"]);

/** The contract's body check → null when valid, else why. */
export function checkBody(b) {
  if (!b || typeof b !== "object" || Array.isArray(b)) return "not an object";
  const keys = Object.keys(b).sort().join(",");
  if (keys !== "app,category,contact,lang,text,v") return `keys ${keys}`;
  if (b.v !== 1) return "v";
  if (!CATS.has(b.category)) return "category";
  if (typeof b.text !== "string" || b.text.trim().length < 1 || b.text.length > 2000) return "text";
  if (b.contact !== null && (typeof b.contact !== "string" || b.contact.length > 100 || b.contact.length === 0)) return "contact";
  if (!b.app || typeof b.app !== "object" || Object.keys(b.app).sort().join(",") !== "platform,version") return "app";
  if (!PLATFORMS.has(b.app.platform)) return "platform";
  if (typeof b.app.version !== "string" || !/^\d+\.\d+\.\d+$/.test(b.app.version)) return "version";
  if (b.lang !== "zh") return "lang";
  return null;
}

export function startFeedbackStub({ port = 0, mode = "ok", log = () => {} } = {}) {
  const received = [];
  const state = { mode };
  const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "POST, OPTIONS", "Access-Control-Allow-Headers": "Content-Type", "Access-Control-Max-Age": "600" };
  const reply = (res, status, body, extra = {}) => {
    res.writeHead(status, { "Content-Type": "application/json", ...cors, ...extra });
    res.end(JSON.stringify(body));
  };
  const server = createServer((req, res) => {
    if (req.method === "OPTIONS") { res.writeHead(204, cors); res.end(); return; }
    if (req.method !== "POST" || req.url !== "/_relay/feedback") return reply(res, 404, { error: "not found" });
    let size = 0;
    const chunks = [];
    req.on("data", (c) => { size += c.length; if (size <= 16_384) chunks.push(c); });
    req.on("end", () => {
      if (size > 16_384) return reply(res, 413, { error: "too large" });
      if (state.mode === "429") return reply(res, 429, { error: "too many" }, { "Retry-After": "60" });
      if (state.mode === "500") return reply(res, 500, { error: "oops" });
      let body;
      try { body = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { return reply(res, 400, { error: "bad json" }); }
      if (!/^application\/json/.test(req.headers["content-type"] ?? "")) return reply(res, 400, { error: "content-type" });
      const bad = state.mode === "400" ? "forced" : checkBody(body);
      if (bad) return reply(res, 400, { error: bad });
      received.push(body);
      log(JSON.stringify(body));
      reply(res, 201, { ok: true });
    });
  });
  return new Promise((resolve) => server.listen(port, "127.0.0.1", () => {
    const { port: p } = server.address();
    resolve({ url: `http://127.0.0.1:${p}`, received, setMode: (m) => { state.mode = m; }, close: () => new Promise((r) => server.close(r)) });
  }));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const s = await startFeedbackStub({ port: Number(process.argv[2] ?? 0), mode: process.argv[3] ?? "ok", log: (l) => console.log(l) });
  console.log(`feedback stub on ${s.url}`);
}
