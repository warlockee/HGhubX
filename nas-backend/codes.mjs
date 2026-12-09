#!/usr/bin/env node
// 设备连接码管理：每台设备一个 12 位短码，客户端只需要输入它（服务器地址内置）。
//   node codes.mjs add "Erik 的手机"     新增并打印连接码
//   node codes.mjs list                  列出（码只显示后 4 位）
//   node codes.mjs revoke <名称或码>     吊销（立即生效，其它设备不受影响）
//   node codes.mjs show <名称>           再次显示完整的码 / 二维码内容
// 清单文件由 HGHUBX_CODES 指定（默认 ./codes.json），服务 2 秒内自动重读，不用重启。
import fs from "node:fs";
import crypto from "node:crypto";

const FILE = process.env.HGHUBX_CODES || "./codes.json";
const SERVER = process.env.HGHUBX_PUBLIC_URL || "https://media.infer.ing";
// Crockford base32：去掉 I L O U，抄写 / 听写不易混
const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const LEN = 12; // 60 位随机量；加横线显示 14 个字符，不超过 15
const norm = (c) => String(c || "").toUpperCase().replace(/[^0-9A-Z]/g, "").replace(/O/g, "0").replace(/[IL]/g, "1");
const fmt = (c) => c.replace(/(.{4})(?=.)/g, "$1-");
const gen = () => { const b = crypto.randomBytes(LEN); return [...b].map((x) => ALPHABET[x & 31]).join(""); };

const load = () => { try { return JSON.parse(fs.readFileSync(FILE, "utf8")); } catch { return { codes: [] }; } };
const save = (doc) => { fs.writeFileSync(FILE + ".tmp", JSON.stringify(doc, null, 2), { mode: 0o600 }); fs.renameSync(FILE + ".tmp", FILE); };
const [cmd, ...rest] = process.argv.slice(2);
const arg = rest.join(" ").trim();
const doc = load();

if (cmd === "add") {
  if (!arg) { console.error('用法: codes.mjs add "设备名"'); process.exit(2); }
  let code; do code = gen(); while (doc.codes.some((e) => norm(e.code) === code));
  doc.codes.push({ code, name: arg, created: new Date().toISOString() });
  save(doc);
  console.log(`设备「${arg}」的连接码：\n\n    ${fmt(code)}\n\n服务器 ${SERVER}（客户端已内置）。\n二维码内容：hghubx://connect?c=${code}`);
} else if (cmd === "list") {
  for (const e of doc.codes) console.log(`${e.revoked ? "✗ 已吊销" : "✓       "}  ····-····-${norm(e.code).slice(-4)}  ${e.name}  ${e.created?.slice(0, 10) || ""}`);
  if (!doc.codes.length) console.log("（还没有连接码）");
} else if (cmd === "show") {
  const e = doc.codes.find((x) => !x.revoked && (x.name === arg || norm(x.code) === norm(arg)));
  if (!e) { console.error("没有这个设备"); process.exit(1); }
  console.log(fmt(norm(e.code)));
} else if (cmd === "revoke") {
  const hit = doc.codes.filter((x) => !x.revoked && (x.name === arg || norm(x.code) === norm(arg)));
  if (!hit.length) { console.error("没有匹配的有效连接码"); process.exit(1); }
  for (const e of hit) { e.revoked = true; e.revoked_at = new Date().toISOString(); }
  save(doc);
  console.log(`已吊销 ${hit.length} 个：${hit.map((e) => e.name).join("、")}`);
} else {
  console.error("用法: codes.mjs add <设备名> | list | show <设备名> | revoke <设备名或码>");
  process.exit(2);
}
