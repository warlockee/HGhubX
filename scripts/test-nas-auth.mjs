// NAS 后端鉴权：没令牌一律 401；只有设备连接码能登录（HGHUBX_TOKEN 只是内部签名密钥，不能当密码）；媒体地址带 /k/<会话> 前缀
import { spawn, execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hg-auth-"));
fs.mkdirSync(path.join(dir, "media", "分类"), { recursive: true });
fs.writeFileSync(path.join(dir, "media", "分类", "a.mp4"), Buffer.alloc(4096, 1));
const CODES = path.join(dir, "codes.json");
const cli = (...a) => execFileSync("node", ["nas-backend/codes.mjs", ...a], { env: { ...process.env, HGHUBX_CODES: CODES }, encoding: "utf8" });
const out1 = cli("add", "手机"), out2 = cli("add", "平板"), outA = cli("add", "管理员", "--admin");
const code1 = /([0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4})/.exec(out1)[1], code2 = /([0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4})/.exec(out2)[1];
const codeA = /([0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4})/.exec(outA)[1];
const PORT = 18000 + Math.floor(Math.random() * 1000), SECRET = "s3cret-" + Math.random().toString(36).slice(2);
const srv = spawn("node", ["nas-backend/server.mjs", path.join(dir, "media"), "--port", String(PORT), "--cache", path.join(dir, "cache")], { env: { ...process.env, HGHUBX_TOKEN: SECRET, HGHUBX_CODES: CODES }, stdio: ["ignore", "pipe", "pipe"] });
let log = ""; srv.stdout.on("data", (d) => (log += d)); srv.stderr.on("data", (d) => (log += d));
const done = (code) => { srv.kill("SIGKILL"); fs.rmSync(dir, { recursive: true, force: true }); process.exit(code); };
process.on("uncaughtException", (e) => { console.error(e, "\n--- server log\n" + log); done(1); });
const B = `http://127.0.0.1:${PORT}`;
const env = (p, body, h = {}, method = "GET") => fetch(B + "/api/edge/request", { method: "POST", headers: h, body: JSON.stringify({ method, path: p, body: body ? Buffer.from(JSON.stringify(body)).toString("base64") : "", content_type: "application/json" }) });
const login = async (pw) => (await (await env("/api/account/loginByPassword", { username: "x", password: pw }, {}, "POST")).json());
for (let i = 0; i < 100; i++) { try { if ((await fetch(B + "/health")).ok) break; } catch {} await new Promise((r) => setTimeout(r, 100)); }

assert.equal(await (await fetch(B + "/health")).text(), "ok\n", "health 公开但不泄露片库规模");
assert.equal((await fetch(B + "/library/status")).status, 401, "没令牌访问片库接口 → 401");
assert.equal((await fetch(B + "/media/cover/1.jpg")).status, 401, "没令牌访问媒体 → 401");
assert.equal((await fetch(B + "/media/cover/1.jpg", { headers: { Authorization: "Bearer nope" } })).status, 401);
let r = await (await env("/api/videos")).json();
assert.equal(r.status, 0, "未登录的信封被拒");
r = await (await env("/api/account/loginByPassword", { username: "a", password: "bad" }, {}, "POST")).json();
assert.equal(r.status, 0, "密码错误不发令牌");
assert.equal((await login(SECRET)).status, 0, "管理员密钥（HGHUBX_TOKEN）不能当密码登录");
assert.equal((await fetch(B + "/library/status", { headers: { Authorization: `Bearer ${SECRET}` } })).status, 401, "管理员密钥也不能直接当令牌用");
r = await login(code1);
assert.equal(r.status, 1); const tok = r.data.token; assert.ok(tok && tok !== SECRET && tok !== code1.replace(/-/g, ""), "发的是会话令牌，不是密钥也不是连接码");
r = await (await env("/api/videos", null, { Authorization: `Bearer ${tok}`, "x-forwarded-proto": "https", host: "media.example" })).json();
assert.equal(r.status, 1); assert.ok(r.data.items.length === 1);
assert.match(r.data.items[0].cover, new RegExp(`^https://127\\.0\\.0\\.1:${PORT}/k/${tok}/media/cover/\\d+\\.jpg$`), "媒体地址带令牌前缀，并跟随 X-Forwarded-Proto");
assert.ok((await fetch(r.data.items[0].cover.replace("https:", "http:"))).status !== 401, "前缀地址通过鉴权");
assert.equal((await fetch(B + "/k/" + "0".repeat(40) + "/library/status")).status, 401, "错的前缀 → 401");
assert.equal((await fetch(B + `/k/${tok}/library/status`)).status, 200, "对的前缀访问 /library");
assert.equal((await fetch(B + "/library/status", { headers: { Authorization: `Bearer ${tok}` } })).status, 200, "Bearer 也行");
// 设备连接码：12 位，每台设备一个，能单独吊销
assert.ok(code1.length <= 15 && code1 !== code2, "连接码不超过 15 位且互不相同");
const l1 = await login(code1), l2 = await login(code2);
assert.equal(l1.status, 1); assert.equal(l2.status, 1);
assert.notEqual(l1.data.token, l2.data.token, "不同设备的会话令牌不同");
assert.equal(l1.data.user.nickname, "手机", "昵称取设备名");
assert.equal(l1.data.user.media_key, l1.data.token, "用户信息带 media_key，客户端拼 /sub、/library 前缀用");
assert.equal((await fetch(B + `/k/${l1.data.user.media_key}/sub/capabilities`)).status, 200, "用 media_key 前缀访问字幕接口");
const me = await (await env("/api/account/me", null, { Authorization: `Bearer ${l1.data.token}` })).json();
assert.equal(me.data.media_key, l1.data.token, "/me 也返回 media_key（重启后恢复）");
const variants = [code1.toLowerCase(), code1.replace(/-/g, " "), code1.replace(/-/g, "").replace(/0/g, "o").replace(/1/g, "l")];
for (const v of variants) assert.equal((await login(v)).status, 1, `宽松输入也能登录：${v}`);
assert.equal((await fetch(B + `/k/${l1.data.token}/library/status`)).status, 200, "设备会话可访问");
cli("revoke", "手机");
await new Promise((r) => setTimeout(r, 2200));
assert.equal((await fetch(B + `/k/${l1.data.token}/library/status`)).status, 401, "吊销后该设备的会话立即失效");
assert.equal((await login(code1)).status, 0, "吊销后该码不能再登录");
assert.equal((await fetch(B + `/k/${l2.data.token}/library/status`)).status, 200, "其它设备不受影响");
// 管理员设备：能在界面里创建 / 撤销设备号；普通设备不行
const jget = async (p, tok) => { const r = await fetch(B + `/k/${tok}${p}`); return { code: r.status, body: await r.json().catch(() => null) }; };
const lA = await login(codeA);
assert.equal(lA.data.user.is_admin, true, "管理员设备登录后用户信息带 is_admin");
assert.equal(l2.data.user.is_admin, undefined, "普通设备没有 is_admin");
const meA = await (await env("/api/account/me", null, { Authorization: `Bearer ${lA.data.token}` })).json();
assert.equal(meA.data.is_admin, true, "/me 也带 is_admin（重启后恢复）");
assert.equal((await jget("/admin/devices", l2.data.token)).code, 403, "普通设备访问管理接口 → 403");
assert.equal((await fetch(B + "/admin/devices")).status, 401, "没令牌 → 401");
let ls = await jget("/admin/devices", lA.data.token);
assert.equal(ls.code, 200);
assert.ok(ls.body.data.devices.some((d) => d.name === "平板") && ls.body.data.devices.some((d) => d.admin && d.name === "管理员"), "列表含设备与管理员标记");
assert.ok(!JSON.stringify(ls.body).includes(code2.replace(/-/g, "")), "列表不含完整的连接码");
assert.ok(ls.body.data.devices.every((d) => /^[0-9a-f]{8}$/.test(d.id) && d.last4.length === 4), "只给编号和后 4 位");
const selfId = ls.body.data.self;
// 创建：返回一次完整的码；新码立即可用
const cr = await jget("/admin/devices/create?name=" + encodeURIComponent("客厅电视"), lA.data.token);
assert.equal(cr.code, 200); assert.match(cr.body.data.code, /^[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}$/); assert.ok(cr.body.data.link.startsWith("https://get.infer.ing/join#s=") && cr.body.data.link.endsWith("&c=" + cr.body.data.code.replace(/-/g, "")), "设备的邀请链接：" + cr.body.data.link);
const lTv = await login(cr.body.data.code);
assert.equal(lTv.status, 1, "新建的设备号立即可用"); assert.equal(lTv.data.user.nickname, "客厅电视"); assert.equal(lTv.data.user.is_admin, undefined, "默认是普通设备");
const emptyName = await jget("/admin/devices/create?name=", lA.data.token);
assert.equal(emptyName.code, 200); assert.equal(emptyName.body.status, 0, "设备名不能为空（业务错误回 200 + status 0，客户端才读得到提示）");
const cr2 = await jget("/admin/devices/create?admin=1&name=" + encodeURIComponent("运维 2"), lA.data.token);
assert.equal((await login(cr2.body.data.code)).data.user.is_admin, true, "可以创建管理员设备");
// 新生成的码不含 0 / 1（和 O / I / L 肉眼难分）；管理员可以重新查看某台设备的完整连接码
assert.ok(!/[01]/.test(cr.body.data.code.replace(/-/g, "")), "新码里没有 0 和 1：" + cr.body.data.code);
const again = await jget("/admin/devices/code?id=" + cr.body.data.id, lA.data.token);
assert.equal(again.body.data.code, cr.body.data.code, "「显示连接码」返回同一个码");
assert.equal((await jget("/admin/devices/code?id=" + cr.body.data.id, l2.data.token)).code, 403, "普通设备看不了别人的码");
assert.equal((await jget("/admin/devices/code?id=00000000", lA.data.token)).body.status, 0, "不存在的设备");
// 撤销：立即失效；不能撤销自己；坏编号被拒
assert.equal((await jget("/admin/devices/revoke?id=" + cr.body.data.id, lA.data.token)).code, 200);
assert.equal((await jget("/library/status", lTv.data.token)).code, 401, "被撤销的设备会话立即失效");
assert.equal((await login(cr.body.data.code)).status, 0, "被撤销的码不能再登录");
const selfRev = await jget("/admin/devices/revoke?id=" + selfId, lA.data.token);
assert.equal(selfRev.body.status, 0); assert.match(selfRev.body.msg, /不能撤销当前/, "不能撤销自己这台");
assert.equal((await jget("/admin/devices/revoke?id=zzzz", lA.data.token)).body.status, 0, "坏编号被拒");
assert.equal((await jget("/admin/devices/revoke?id=" + ls.body.data.devices.find((d) => d.name === "平板").id, l2.data.token)).code, 403, "普通设备撤销不了别人");
// 最后一个管理员不能被撤销（命令行也一样）；有第二个管理员时可以
const lB = await login(cr2.body.data.code);
assert.equal((await jget("/admin/devices/revoke?id=" + selfId, lB.data.token)).code, 200, "有另一个管理员时，可以撤销管理员");
assert.throws(() => cli("revoke", "运维 2"), /最后一个管理员/, "最后一个管理员撤销不了");
assert.equal((await jget("/admin/devices", lB.data.token)).code, 200, "最后一个管理员仍然有效");
// 限流只针对「登录输错连接码」：没带令牌的普通请求只是 401，不会把客户端锁在门外
let last = 0; for (let i = 0; i < 25; i++) last = (await fetch(B + "/library/ids")).status;
assert.equal(last, 401, "大量未登录请求仍是 401，而不是 429");
assert.equal((await login(code2)).status, 1, "这些未登录请求之后，正确的连接码照样能登录");
// 连续输错 10 次：该来源登录被锁一阵，提示说明原因；已登录的设备不受影响
for (let i = 0; i < 10; i++) assert.equal((await login("WRONGWRONG12")).status, 0);
const locked = await login("WRONGWRONG12");
assert.match(locked.msg, /尝试次数过多/, "连续输错后锁定登录");
assert.match((await login(code2)).msg, /尝试次数过多/, "锁定期间连正确的码也先不受理");
assert.equal((await fetch(B + `/k/${l2.data.token}/library/status`)).status, 200, "已登录的设备不受登录限流影响");
assert.equal((await fetch(B + "/library/status", { headers: { Authorization: `Bearer ${l2.data.token}` } })).status, 200);
// 崩溃报告：登录设备可以交，写进缓存目录旁的 diag/；没令牌 401；不是 JSON 400
const post = (p, body, h = {}) => fetch(B + p, { method: "POST", headers: { "Content-Type": "application/json", ...h }, body });
assert.equal((await post("/diag/report", JSON.stringify({ x: 1 }))).status, 401, "没令牌不能交崩溃报告");
assert.equal((await post("/diag/report", "not json", { Authorization: `Bearer ${l2.data.token}` })).status, 400);
const dr = await post(`/k/${l2.data.token}/diag/report`, JSON.stringify({ app: "1.3.4", exits: [{ reason: 6, reasonName: "ANR" }] }));
assert.equal(dr.status, 200); assert.equal((await dr.json()).status, 1, "登录设备可以交崩溃报告（路径前缀令牌）");
const diagFiles = fs.readdirSync(path.join(dir, "cache", "diag"));
assert.equal(diagFiles.length, 1, "报告落盘在 diag/ 下：" + diagFiles.join(","));
const saved = JSON.parse(fs.readFileSync(path.join(dir, "cache", "diag", diagFiles[0]), "utf8"));
assert.equal(saved.report.exits[0].reasonName, "ANR"); assert.equal(saved.device.name, "平板", "记下是哪台设备交的");
assert.equal((await post("/diag/report", "x".repeat(1100 * 1024), { Authorization: `Bearer ${l2.data.token}` })).status, 413, "超大报告拒收");
console.log("nas-auth: all checks passed"); done(0);
