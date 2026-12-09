// NAS 后端鉴权：设了 HGHUBX_TOKEN 后，没令牌一律 401，登录要对密码，媒体地址带 /k/<会话> 前缀
import { spawn } from "node:child_process";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hg-auth-"));
fs.mkdirSync(path.join(dir, "media", "分类"), { recursive: true });
fs.writeFileSync(path.join(dir, "media", "分类", "a.mp4"), Buffer.alloc(4096, 1));
const PORT = 18000 + Math.floor(Math.random() * 1000), SECRET = "s3cret-" + Math.random().toString(36).slice(2);
const srv = spawn("node", ["nas-backend/server.mjs", path.join(dir, "media"), "--port", String(PORT), "--cache", path.join(dir, "cache")], { env: { ...process.env, HGHUBX_TOKEN: SECRET }, stdio: ["ignore", "pipe", "pipe"] });
let log = ""; srv.stdout.on("data", (d) => (log += d)); srv.stderr.on("data", (d) => (log += d));
const done = (code) => { srv.kill("SIGKILL"); fs.rmSync(dir, { recursive: true, force: true }); process.exit(code); };
process.on("uncaughtException", (e) => { console.error(e, "\n--- server log\n" + log); done(1); });
const B = `http://127.0.0.1:${PORT}`;
const env = (p, body, h = {}, method = "GET") => fetch(B + "/api/edge/request", { method: "POST", headers: h, body: JSON.stringify({ method, path: p, body: body ? Buffer.from(JSON.stringify(body)).toString("base64") : "", content_type: "application/json" }) });
for (let i = 0; i < 100; i++) { try { if ((await fetch(B + "/health")).ok) break; } catch {} await new Promise((r) => setTimeout(r, 100)); }

assert.equal(await (await fetch(B + "/health")).text(), "ok\n", "health 公开但不泄露片库规模");
assert.equal((await fetch(B + "/library/status")).status, 401, "没令牌访问片库接口 → 401");
assert.equal((await fetch(B + "/media/cover/1.jpg")).status, 401, "没令牌访问媒体 → 401");
assert.equal((await fetch(B + "/media/cover/1.jpg", { headers: { Authorization: "Bearer nope" } })).status, 401);
let r = await (await env("/api/videos")).json();
assert.equal(r.status, 0, "未登录的信封被拒");
r = await (await env("/api/account/loginByPassword", { username: "a", password: "bad" }, {}, "POST")).json();
assert.equal(r.status, 0, "密码错误不发令牌");
r = await (await env("/api/account/loginByPassword", { username: "a", password: SECRET }, {}, "POST")).json();
assert.equal(r.status, 1); const tok = r.data.token; assert.ok(tok && tok !== SECRET, "发的是会话令牌，不是原始密钥");
r = await (await env("/api/videos", null, { Authorization: `Bearer ${tok}`, "x-forwarded-proto": "https", host: "media.example" })).json();
assert.equal(r.status, 1); assert.ok(r.data.items.length === 1);
assert.match(r.data.items[0].cover, new RegExp(`^https://127\\.0\\.0\\.1:${PORT}/k/${tok}/media/cover/\\d+\\.jpg$`), "媒体地址带令牌前缀，并跟随 X-Forwarded-Proto");
assert.ok((await fetch(r.data.items[0].cover.replace("https:", "http:"))).status !== 401, "前缀地址通过鉴权");
assert.equal((await fetch(B + "/k/" + "0".repeat(40) + "/library/status")).status, 401, "错的前缀 → 401");
assert.equal((await fetch(B + `/k/${tok}/library/status`)).status, 200, "对的前缀访问 /library");
assert.equal((await fetch(B + "/library/status", { headers: { Authorization: `Bearer ${tok}` } })).status, 200, "Bearer 也行");
// 暴力尝试被限流
let last = 0; for (let i = 0; i < 12; i++) last = (await fetch(B + "/library/ids")).status;
assert.equal(last, 429, "连续失败后限流");
console.log("nas-auth: all checks passed"); done(0);
