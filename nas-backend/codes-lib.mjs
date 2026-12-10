// 设备连接码的存取：服务（管理员接口）和命令行（codes.mjs）共用。
// 清单文件 codes.json：{ codes: [{ code, name, admin?, created, revoked?, revoked_at? }] }
import fs from "node:fs";
import crypto from "node:crypto";

// Crockford base32：去掉 I L O U，抄写 / 听写不易混
export const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";   // 识别输入时按这个归一（O→0，I/L→1）
// 新生成的码不再用 0 和 1：和 O、I、L 肉眼难分；旧码里有也照常有效
const GEN_ALPHABET = "23456789ABCDEFGHJKMNPQRSTVWXYZ";
export const CODE_LEN = 12; // 60 位随机量；加横线显示 14 个字符，不超过 15
export const MAX_DEVICES = 200;

/** 规范化：忽略大小写、横线空格，O→0，I/L→1 */
export const normCode = (c) => String(c || "").toUpperCase().replace(/[^0-9A-Z]/g, "").replace(/O/g, "0").replace(/[IL]/g, "1");
export const formatCode = (c) => normCode(c).replace(/(.{4})(?=.)/g, "$1-");
export const genCode = () => Array.from({ length: CODE_LEN }, () => GEN_ALPHABET[crypto.randomInt(GEN_ALPHABET.length)]).join("");   // 30^12 ≈ 59 位
/** 设备的稳定编号（界面里用它指代设备，不暴露完整的码） */
export const idOf = (code) => crypto.createHash("sha1").update(normCode(code)).digest("hex").slice(0, 8);

export function loadDoc(file) {
  try { const d = JSON.parse(fs.readFileSync(file, "utf8")); return { codes: Array.isArray(d.codes) ? d.codes : [] }; } catch { return { codes: [] }; }
}
export function saveDoc(file, doc) {
  fs.writeFileSync(file + ".tmp", JSON.stringify(doc, null, 2), { mode: 0o600 });
  fs.renameSync(file + ".tmp", file);
}

const active = (doc) => doc.codes.filter((e) => !e.revoked);
const findBy = (doc, key) => active(doc).filter((e) => idOf(e.code) === key || e.name === key || normCode(e.code) === normCode(key));

/** 新增设备；返回完整的码（只有这一次能完整看到——之后列表只给后 4 位） */
export function addDevice(file, name, { admin = false } = {}) {
  name = String(name || "").trim();
  if (!name) throw new Error("请填写设备名");
  if (name.length > 30 || /[\u0000-\u001f]/.test(name)) throw new Error("设备名最长 30 个字，且不能含控制字符");
  const doc = loadDoc(file);
  if (active(doc).length >= MAX_DEVICES) throw new Error(`设备数量已达上限（${MAX_DEVICES}）`);
  let code; do code = genCode(); while (doc.codes.some((e) => normCode(e.code) === code));
  const entry = { code, name, ...(admin ? { admin: true } : {}), created: new Date().toISOString() };
  doc.codes.push(entry);
  saveDoc(file, doc);
  return { code, entry };
}

/** 吊销设备。保护：不能吊销最后一个管理员；selfId 是当前操作的设备，不能吊销自己（防止把自己锁在门外）。 */
export function revokeDevice(file, key, { selfId = "" } = {}) {
  const doc = loadDoc(file);
  const hit = findBy(doc, key);
  if (!hit.length) throw new Error("没有匹配的有效设备");
  for (const e of hit) {
    if (selfId && idOf(e.code) === selfId) throw new Error("不能撤销当前正在使用的这台设备");
    if (e.admin && active(doc).filter((x) => x.admin && !hit.includes(x)).length === 0) throw new Error("不能撤销最后一个管理员");
  }
  for (const e of hit) { e.revoked = true; e.revoked_at = new Date().toISOString(); }
  saveDoc(file, doc);
  return hit;
}

/** 设置 / 取消管理员；取消时同样保护最后一个管理员 */
export function setAdmin(file, key, on) {
  const doc = loadDoc(file);
  const hit = findBy(doc, key);
  if (!hit.length) throw new Error("没有匹配的有效设备");
  for (const e of hit) {
    if (!on && e.admin && active(doc).filter((x) => x.admin && !hit.includes(x)).length === 0) throw new Error("不能取消最后一个管理员");
    if (on) e.admin = true; else delete e.admin;
  }
  saveDoc(file, doc);
  return hit;
}

/** 给界面 / 命令行看的列表：不含完整的码 */
export function listDevices(file) {
  return loadDoc(file).codes.map((e) => ({
    id: idOf(e.code), name: e.name || "", admin: !!e.admin, revoked: !!e.revoked,
    created: e.created || "", last4: normCode(e.code).slice(-4),
  }));
}

/** 取回某台设备的完整连接码（管理员「显示连接码」用） */
export function getDeviceCode(file, id) {
  const e = active(loadDoc(file)).find((x) => idOf(x.code) === id);
  if (!e) throw new Error("没有这台设备");
  return { name: e.name || "", code: formatCode(e.code), link: `hghubx://connect?c=${normCode(e.code)}` };
}
