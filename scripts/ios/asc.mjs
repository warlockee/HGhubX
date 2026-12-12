#!/usr/bin/env node
/**
 * App Store Connect API 的小工具，在 Mac（mbp）上跑；密钥只在那台机器上：
 *   ~/.appstoreconnect/private_keys/AuthKey_<KEY_ID>.p8，Key ID / Issuer ID 在 ~/.appstoreconnect/hazel.json（{keyId, issuerId}）
 *
 *   asc.mjs get <路径>                                   GET，打印 JSON（比如 /v1/certificates）
 *   asc.mjs cert <DISTRIBUTION|DEVELOPER_ID_APPLICATION>  新建证书：本机生成私钥和 CSR → 提交 → 私钥和证书导入签名钥匙串
 *   asc.mjs bundle <com.x.y> <名字>                       注册 App ID（已有就只把名字改对），打印 id
 *   asc.mjs bundle-delete <com.x.y>                       删掉 App ID（连同用它的描述文件）
 *   asc.mjs cert-revoke <证书 id>                         吊销一张证书（在签名钥匙串里的拒绝吊销）
 *   asc.mjs device <名字> <UDID>                          登记 iPhone（已有就跳过）
 *   asc.mjs devices                                       列出已登记的设备
 *   asc.mjs adhoc <com.x.y> <输出.mobileprovision>        用全部已登记设备 + DISTRIBUTION 证书生成 Ad Hoc 描述文件（旧的同名的先删）
 *
 * 签名钥匙串：~/Library/Keychains/hazel-signing.keychain-db，密码在 ~/.appstoreconnect/hazel-keychain.pass（600）。
 * 不打印私钥和密码。
 */
import { execFileSync } from "node:child_process";
import { createSign, randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync, chmodSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

const dir = join(homedir(), ".appstoreconnect");
const cfg = JSON.parse(readFileSync(join(dir, "hazel.json"), "utf8"));
const key = readFileSync(join(dir, "private_keys", `AuthKey_${cfg.keyId}.p8`), "utf8");
const KC = join(homedir(), "Library/Keychains/hazel-signing.keychain-db");
const KC_PASS_FILE = join(dir, "hazel-keychain.pass");

const b64u = (b) => Buffer.from(b).toString("base64url");
function jwt() {
  const now = Math.floor(Date.now() / 1000);
  const h = b64u(JSON.stringify({ alg: "ES256", kid: cfg.keyId, typ: "JWT" }));
  const p = b64u(JSON.stringify({ iss: cfg.issuerId, iat: now, exp: now + 900, aud: "appstoreconnect-v1" }));
  const s = createSign("SHA256").update(`${h}.${p}`).sign({ key, dsaEncoding: "ieee-p1363" });
  return `${h}.${p}.${b64u(s)}`;
}
async function api(method, path, body) {
  const r = await fetch(`https://api.appstoreconnect.apple.com${path}`, {
    method, headers: { Authorization: `Bearer ${jwt()}`, "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  const t = await r.text();
  if (!r.ok) throw new Error(`${method} ${path} → ${r.status}\n${t.slice(0, 1500)}`);
  return t ? JSON.parse(t) : null;
}
// 用系统自带的 openssl（LibreSSL）：Homebrew 的 OpenSSL 3+ 默认生成的 p12 macOS 的 security 导不进去
const OPENSSL = "/usr/bin/openssl";
const sh = (cmd, args, o = {}) => execFileSync(cmd === "openssl" ? OPENSSL : cmd, args, { encoding: "utf8", stdio: ["pipe", "pipe", "pipe"], ...o });

function keychain() {
  if (!existsSync(KC_PASS_FILE)) { writeFileSync(KC_PASS_FILE, randomBytes(24).toString("hex")); chmodSync(KC_PASS_FILE, 0o600); }
  const pass = readFileSync(KC_PASS_FILE, "utf8").trim();
  if (!existsSync(KC)) sh("security", ["create-keychain", "-p", pass, KC]);
  sh("security", ["unlock-keychain", "-p", pass, KC]);
  sh("security", ["set-keychain-settings", KC]); // 不自动锁（要先解锁才能改）
  // 加进搜索列表（保留原有的）
  const list = sh("security", ["list-keychains", "-d", "user"]).split("\n").map((l) => l.trim().replace(/^"|"$/g, "")).filter(Boolean);
  if (!list.includes(KC)) sh("security", ["list-keychains", "-d", "user", "-s", ...list, KC]);
  return pass;
}

const [cmd, ...a] = process.argv.slice(2);
if (cmd === "get") {
  console.log(JSON.stringify(await api("GET", a[0]), null, 2));
} else if (cmd === "cert") {
  const type = a[0];
  const pass = keychain();
  const t = mkdtempSync(join(tmpdir(), "asc-"));
  try {
    sh("openssl", ["genrsa", "-out", join(t, "k.pem"), "2048"]);
    sh("openssl", ["req", "-new", "-key", join(t, "k.pem"), "-out", join(t, "c.csr"), "-subj", "/CN=Hazel signing/O=Hazel"]);
    const csr = readFileSync(join(t, "c.csr"), "utf8");
    const r = await api("POST", "/v1/certificates", { data: { type: "certificates", attributes: { certificateType: type, csrContent: csr } } });
    const der = Buffer.from(r.data.attributes.certificateContent, "base64");
    writeFileSync(join(t, "c.cer"), der);
    sh("openssl", ["x509", "-inform", "der", "-in", join(t, "c.cer"), "-out", join(t, "c.pem")]);
    const p12pass = randomBytes(12).toString("hex");
    sh("openssl", ["pkcs12", "-export", "-inkey", join(t, "k.pem"), "-in", join(t, "c.pem"), "-out", join(t, "c.p12"), "-passout", `pass:${p12pass}`]);
    sh("security", ["import", join(t, "c.p12"), "-k", KC, "-P", p12pass, "-T", "/usr/bin/codesign", "-T", "/usr/bin/security", "-T", "/usr/bin/productbuild"]);
    sh("security", ["set-key-partition-list", "-S", "apple-tool:,apple:,codesign:", "-s", "-k", pass, KC]);
    console.log(JSON.stringify({ id: r.data.id, name: r.data.attributes.name, type, serial: r.data.attributes.serialNumber, expires: r.data.attributes.expirationDate }));
  } finally { rmSync(t, { recursive: true, force: true }); }
} else if (cmd === "bundle") {
  const [ident, name] = a;
  const got = await api("GET", `/v1/bundleIds?filter[identifier]=${encodeURIComponent(ident)}`);
  const hit = got.data.find((d) => d.attributes.identifier === ident);
  if (hit) {
    if (name && hit.attributes.name !== name) await api("PATCH", `/v1/bundleIds/${hit.id}`, { data: { type: "bundleIds", id: hit.id, attributes: { name } } });
    console.log(hit.id); process.exit(0);
  }
  const r = await api("POST", "/v1/bundleIds", { data: { type: "bundleIds", attributes: { identifier: ident, name, platform: "IOS" } } });
  console.log(r.data.id);
} else if (cmd === "cert-revoke") {
  // 只吊销钥匙串里没有私钥的那张（有私钥的是在用的，吊销了已签的 Mac 版可能打不开）
  const [id] = a;
  const c = (await api("GET", `/v1/certificates/${id}`)).data;
  const serial = c.attributes.serialNumber.toUpperCase();
  const pem = sh("security", ["find-certificate", "-a", "-p", KC]);
  const inKc = pem.split("-----END CERTIFICATE-----").filter((p) => p.includes("BEGIN")).some((p) =>
    sh("openssl", ["x509", "-noout", "-serial"], { input: p + "-----END CERTIFICATE-----\n" }).trim().toUpperCase() === `SERIAL=${serial}`);
  if (inKc) throw new Error(`${id} 在签名钥匙串里，是在用的，不吊销`);
  await api("DELETE", `/v1/certificates/${id}`);
  console.log(`已吊销 ${id}（${c.attributes.name}，序列号 ${serial}）`);
} else if (cmd === "bundle-delete") {
  const got = await api("GET", `/v1/bundleIds?filter[identifier]=${encodeURIComponent(a[0])}`);
  for (const d of got.data.filter((d) => d.attributes.identifier === a[0])) {
    for (const p of (await api("GET", `/v1/bundleIds/${d.id}/profiles`)).data) await api("DELETE", `/v1/profiles/${p.id}`);
    await api("DELETE", `/v1/bundleIds/${d.id}`);
    console.log(`删了 ${a[0]}`);
  }
} else if (cmd === "devices") {
  const r = await api("GET", "/v1/devices?limit=200");
  for (const d of r.data) console.log(`${d.attributes.udid}\t${d.attributes.status}\t${d.attributes.deviceClass}\t${d.attributes.name}`);
} else if (cmd === "device") {
  const [name, udid] = a;
  const got = await api("GET", `/v1/devices?filter[udid]=${encodeURIComponent(udid)}`);
  if (got.data.length) { console.log(`已登记：${got.data[0].attributes.name}`); process.exit(0); }
  const r = await api("POST", "/v1/devices", { data: { type: "devices", attributes: { name, udid, platform: "IOS" } } });
  console.log(`登记了：${r.data.attributes.name}`);
} else if (cmd === "adhoc") {
  const [ident, out] = a;
  const bundles = await api("GET", `/v1/bundleIds?filter[identifier]=${encodeURIComponent(ident)}`);
  const bundle = bundles.data.find((d) => d.attributes.identifier === ident) || (() => { throw new Error(`没注册 ${ident}`); })();
  const certs = (await api("GET", "/v1/certificates?filter[certificateType]=DISTRIBUTION")).data;
  if (!certs.length) throw new Error("没有 DISTRIBUTION 证书");
  const devices = (await api("GET", "/v1/devices?limit=200&filter[status]=ENABLED")).data.filter((d) => ["IPHONE", "IPAD", "IPOD"].includes(d.attributes.deviceClass) || d.attributes.platform === "IOS");
  if (!devices.length) throw new Error("还没有登记任何 iPhone");
  const name = `Hazel AdHoc`;
  for (const p of (await api("GET", `/v1/profiles?filter[name]=${encodeURIComponent(name)}`)).data) await api("DELETE", `/v1/profiles/${p.id}`);
  const r = await api("POST", "/v1/profiles", {
    data: {
      type: "profiles", attributes: { name, profileType: "IOS_APP_ADHOC" },
      relationships: {
        bundleId: { data: { type: "bundleIds", id: bundle.id } },
        certificates: { data: certs.map((c) => ({ type: "certificates", id: c.id })) },
        devices: { data: devices.map((d) => ({ type: "devices", id: d.id })) },
      },
    },
  });
  writeFileSync(out, Buffer.from(r.data.attributes.profileContent, "base64"));
  console.log(JSON.stringify({ profile: r.data.attributes.uuid, devices: devices.length, expires: r.data.attributes.expirationDate }));
} else {
  console.error("用法见文件开头"); process.exit(2);
}
