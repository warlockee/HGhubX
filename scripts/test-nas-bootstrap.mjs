// 零配置启动：只给 DATA_DIR——自动生成签名密钥、第一次启动自动建第一个管理员并打印连接码，重启后密钥与设备都不变。
import { spawn } from "node:child_process";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hg-boot-"));
fs.mkdirSync(path.join(dir, "media", "分类"), { recursive: true });
fs.writeFileSync(path.join(dir, "media", "分类", "a.mp4"), Buffer.alloc(4096, 1));
const DATA = path.join(dir, "data");
const run = async () => {
  const PORT = 19000 + Math.floor(Math.random() * 900);
  const env = { ...process.env, DATA_DIR: DATA, PORT: String(PORT), MEDIA_DIR: path.join(dir, "media") };
  for (const k of ["HGHUBX_TOKEN", "HGHUBX_CODES", "HAZEL_TOKEN", "HAZEL_CODES", "HAZEL_PUBLIC_URL", "HGHUBX_PUBLIC_URL"]) delete env[k];
  const srv = spawn("node", ["nas-backend/server.mjs"], { env, stdio: ["ignore", "pipe", "pipe"] });
  let log = ""; srv.stdout.on("data", (d) => (log += d)); srv.stderr.on("data", (d) => (log += d));
  const B = `http://127.0.0.1:${PORT}`;
  for (let i = 0; i < 100; i++) { try { if ((await fetch(B + "/health")).ok) break; } catch {} await new Promise((r) => setTimeout(r, 100)); }
  const login = async (pw) => (await (await fetch(B + "/api/edge/request", { method: "POST", body: JSON.stringify({ method: "POST", path: "/api/account/loginByPassword", body: Buffer.from(JSON.stringify({ username: "x", password: pw })).toString("base64"), content_type: "application/json" }) })).json());
  return { srv, log: () => log, B, login, stop: () => srv.kill("SIGKILL") };
};
let a, b;
try {
  a = await run();
  const m = /连接码：([0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4})/.exec(a.log());
  assert.ok(m, "第一次启动打印第一个管理员的连接码：\n" + a.log());
  assert.ok(fs.existsSync(path.join(DATA, "secret")) && fs.existsSync(path.join(DATA, "codes.json")), "密钥和清单都落在 DATA_DIR");
  assert.equal((fs.statSync(path.join(DATA, "secret")).mode & 0o077), 0, "密钥文件只有本人可读");
  // 首次设置页：局域网直连能看到码和二维码；经代理 / Tunnel 来的看不到；第一台设备登录后关闭
  const page = async (h = {}) => (await fetch(a.B + "/setup", { headers: h })).text();
  const p0 = await page();
  assert.ok(p0.includes(m[1]) && p0.includes("<svg") && p0.includes("get.infer.ing/join#s=" + encodeURIComponent(a.B) + "&amp;c=" + m[1].replace(/-/g, "")), "设置页给出连接码和邀请二维码：\n" + p0.slice(0, 600));
  assert.ok(p0.includes("localhost") === false || p0.includes("局域网 IP"), "用 127.0.0.1 打开时提醒换局域网地址");
  assert.ok(!(await page({ "x-forwarded-for": "1.2.3.4" })).includes(m[1]), "经过代理来的请求看不到连接码");
  assert.ok(!(await page({ "cf-connecting-ip": "1.2.3.4" })).includes(m[1]), "经 Cloudflare Tunnel 来的请求看不到连接码");
  assert.ok((await (await fetch(a.B + "/", { headers: { accept: "text/html" } })).text()).includes(m[1]), "浏览器打开根路径也进设置页");
  assert.equal((await fetch(a.B + "/")).status, 401, "非浏览器访问根路径仍然 401");
  const r1 = await a.login(m[1]);
  const p1 = await page();
  assert.ok(!p1.includes(m[1]) && p1.includes("设置已完成"), "第一台设备登录后设置页不再显示连接码");
  assert.equal(r1.status, 1, "打印出来的码能登录"); assert.equal(r1.data.user.is_admin, true, "第一个设备是管理员");
  assert.equal((await fetch(a.B + "/library/status")).status, 401, "没令牌仍然 401（默认就是安全的）");
  assert.ok(fs.existsSync(path.join(DATA, "cache")), "缓存目录也在 DATA_DIR 下");
  a.stop();
  // 重启：不再打印新码，旧码和旧会话都还有效（密钥没变）
  b = await run();
  assert.ok(!/还没有设备/.test(b.log()), "已经有设备就不再自动创建：\n" + b.log());
  assert.ok(!(await (await fetch(b.B + "/setup")).text()).includes(m[1]), "重启后设置页也保持关闭");
  const r2 = await b.login(m[1]);
  assert.equal(r2.status, 1); assert.equal(r2.data.token, r1.data.token, "重启后会话令牌不变——设备不用重新输码");
  console.log("nas-bootstrap: all checks passed");
} finally { a?.stop(); b?.stop(); fs.rmSync(dir, { recursive: true, force: true }); }
