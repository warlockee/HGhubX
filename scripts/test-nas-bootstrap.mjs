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
  delete env.HGHUBX_TOKEN; delete env.HGHUBX_CODES;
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
  const r1 = await a.login(m[1]);
  assert.equal(r1.status, 1, "打印出来的码能登录"); assert.equal(r1.data.user.is_admin, true, "第一个设备是管理员");
  assert.equal((await fetch(a.B + "/library/status")).status, 401, "没令牌仍然 401（默认就是安全的）");
  assert.ok(fs.existsSync(path.join(DATA, "cache")), "缓存目录也在 DATA_DIR 下");
  a.stop();
  // 重启：不再打印新码，旧码和旧会话都还有效（密钥没变）
  b = await run();
  assert.ok(!/还没有设备/.test(b.log()), "已经有设备就不再自动创建：\n" + b.log());
  const r2 = await b.login(m[1]);
  assert.equal(r2.status, 1); assert.equal(r2.data.token, r1.data.token, "重启后会话令牌不变——设备不用重新输码");
  console.log("nas-bootstrap: all checks passed");
} finally { a?.stop(); b?.stop(); fs.rmSync(dir, { recursive: true, force: true }); }
