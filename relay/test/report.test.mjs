// §38 scripts/relay_daily_report.mjs: Mac build → version, the report's sections and rule-based suggestions, and the
// command line against a local Node relay (token from a 0600 file, never printed; feedback reported once).
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtempSync, writeFileSync, readFileSync, rmSync, existsSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startRelay } from "../node/server.mjs";
import { displayClient, buildReport, category, macVersionsFromGit } from "../../scripts/relay_daily_report.mjs";
import { dayHour, addDays } from "../core/stats.js";

const SCRIPT = new URL("../../scripts/relay_daily_report.mjs", import.meta.url).pathname;
const SAMPLE = new URL("../scripts/make-stats-sample.mjs", import.meta.url).pathname;
const run = promisify(execFile);

test("displayClient maps Mac builds to versions; categories", () => {
  const mv = [{ version: "0.27.0", build: 900 }, { version: "0.28.0", build: 1000 }, { version: "0.28.1", build: 1010 }];
  assert.equal(displayClient("mac b1005", mv), "mac 0.28.0");
  assert.equal(displayClient("mac b1010", mv), "mac 0.28.1");
  assert.equal(displayClient("mac b10", mv), "mac b10", "older than every release we know");
  assert.equal(displayClient("windows 0.25.0", mv), "windows 0.25.0");
  assert.match(category("ws.w.messages"), /^消息/);
  assert.equal(category("rest.w.presence"), "在线心跳");
  assert.equal(category("sse.messages"), "订阅（SSE / 长连接）");
  assert.ok(macVersionsFromGit().length >= 0);
});

test("buildReport: overview, versions, old-version and 429 suggestions, feedback", () => {
  const x = {
    "pairs|windows 0.25.0|rest.w.presence|2xx": 5000, "pairs|windows 0.25.0|rest.w.presence|429memo": 2000,
    "pairs|windows 0.28.1|ws.w.presence|2xx": 3000, "pairs|web|rest.w.presence|2xx": 500, "pairs|web|ws.w.messages|2xx": 40,
  };
  const distinct = { rooms: { pairs: 5, groups: 1 }, devices: 6, devicesByClient: { "windows 0.25.0": 1, "windows 0.28.1": 4, web: 1 }, final: false };
  const day = "2026-12-10";
  const { markdown, summary } = buildReport({
    day,
    dayData: { day, hours: { 20: { x, cc: { CN: 10530 } } }, distinct },
    daysData: { days: [{ day: addDays(day, -1), hours: 24, x: { "pairs|windows 0.28.1|ws.w.presence|2xx": 2000 }, distinct: { ...distinct, devices: 5 } }, { day, hours: 1, x, distinct }] },
    feedback: [{ id: "0123456789abcdef", ts: Date.parse("2026-12-10T12:00:00Z"), category: "bug", text: "第一行\n第二行", contact: "me@example.com", platform: "mac", version: "0.28.1", country: "CN" }],
  });
  for (const h of ["## 概览", "## 平台与版本", "## 行为分布", "## 长连接 vs 老方式", "## 高峰时段", "## 错误与限速", "## 优化建议", "## 新收到的反馈"]) assert.ok(markdown.includes(h), h);
  assert.match(markdown, /\| 日活设备 \| 6 \| \+1（\+20\.0%） \|/);
  assert.match(markdown, /windows 0\.25\.0 ⚠️旧版/);
  assert.match(markdown, /\*\*旧版占请求 66\.4%\*\*/);
  assert.match(markdown, /\*\*限速 429 占 19\.0%\*\*/);
  assert.match(markdown, /最忙：20:00/);
  assert.match(markdown, /联系方式：me@example.com/);
  assert.match(markdown, /  > 第二行/);
  assert.match(summary[0], /日活设备 6/);
});

test("the sample generator runs end to end (synthetic traffic → store → report)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "lulu-sample-"));
  try {
    const out = join(dir, "SAMPLE.md");
    await run(process.execPath, ["--disable-warning=ExperimentalWarning", SAMPLE, out]);
    const md = readFileSync(out, "utf8");
    assert.match(md, /噜噜中转日报 · 2026-12-10/);
    assert.match(md, /## 优化建议/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("command line: token from a file (never printed), report written, each feedback reported once", async () => {
  const TOKEN = "cli-token-" + "z".repeat(30);
  const srv = await startRelay({ port: 0, log: () => {}, statsToken: TOKEN });
  const dir = mkdtempSync(join(tmpdir(), "lulu-report-"));
  try {
    const tokenFile = join(dir, "token");
    writeFileSync(tokenFile, TOKEN + "\n");
    chmodSync(tokenFile, 0o600);
    const fb = { v: 1, category: "idea", text: "多一点表情", contact: null, app: { platform: "web", version: "0.28.1" }, lang: "zh" };
    assert.equal((await fetch(`${srv.url}/_relay/feedback`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(fb) })).status, 201);
    await fetch(`${srv.url}/pairs/${"a".repeat(32)}/presence.json`, { headers: { "user-agent": "LuluPet/1234 CFNetwork/1 Darwin/1" } });
    const day = dayHour(Date.now()).day;
    const args = [SCRIPT, "--url", srv.url, "--token-file", tokenFile, "--out-dir", dir, "--day", day];
    const first = await run(process.execPath, args);
    assert.ok(!first.stdout.includes(TOKEN) && !first.stderr.includes(TOKEN), "the token is never printed");
    assert.match(first.stdout, /新反馈 1 条/);
    const md = readFileSync(join(dir, `${day}.md`), "utf8");
    assert.match(md, /多一点表情/);
    assert.ok(existsSync(join(dir, ".feedback-cursor.json")));
    const second = await run(process.execPath, args);
    assert.match(second.stdout, /新反馈 0 条/, "reported once");
    writeFileSync(tokenFile, "wrong");
    await assert.rejects(run(process.execPath, args), /404/);
  } finally {
    await srv.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
