import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PUBLIC_SITE } from "../js/site.js";

const root = new URL("../../", import.meta.url);
const read = (p) => readFileSync(new URL(p, root), "utf8");

test("site: the source is a pair's own copy (push offered); only the public deploy flips it", () => {
  assert.equal(PUBLIC_SITE, false);
  assert.match(read("scripts/deploy_web_public.sh"), /export const PUBLIC_SITE = true;" > "\$STAGE\/public\/js\/site\.js"/);
  assert.doesNotMatch(read("scripts/deploy_web.sh"), /site\.js/);
});

test("site: both deploys share one staging step and one CSP header (= index.html's <meta> minus local dev hosts, plus frame-ancestors)", () => {
  const lib = read("scripts/lib/web_build.sh");
  const csp = lib.match(/^WEB_CSP="([^"]+)"/m)[1];
  const meta = read("web/index.html").match(/http-equiv="Content-Security-Policy" content="([^"]+)"/)[1];
  // v0.27: local dev hosts include their WebSocket (relay socket) form.
  assert.equal(meta.replace(" http://127.0.0.1:* http://localhost:* ws://127.0.0.1:* ws://localhost:*", "") + "; frame-ancestors 'none'", csp);
  assert.match(lib, /--exclude tests\//);
  assert.match(lib, /--exclude 'js\/ui\/dev\/'/);
  for (const s of ["scripts/deploy_web.sh", "scripts/deploy_web_public.sh"]) {
    assert.match(read(s), /source scripts\/lib\/web_build\.sh/);
    assert.match(read(s), /web_stage "\$STAGE\/public"/);
  }
  // No account ids / tokens in the public deploy: wrangler's login (or CLOUDFLARE_ACCOUNT_ID in the environment).
  assert.doesNotMatch(read("scripts/deploy_web_public.sh"), /account_id|[0-9a-f]{32}/);
});
