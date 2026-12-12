// 下载站响应头 / Range / 目录访问 / 哈希一致性检查，对真实运行的 nginx 发请求。
//   node scripts/test-site.mjs                              # 默认 https://get.infer.ing
//   SITE_URL=http://192.168.68.112:17690 node scripts/test-site.mjs
// 前提：站点上已经发布过至少一个版本（latest.json 存在）。
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";

const base = (process.env.SITE_URL || "https://get.infer.ing").replace(/\/$/, "");
const get = (path, headers = {}, method = "GET") => fetch(base + path, { method, headers, redirect: "manual" });

test("首页：HTML、不缓存、安全头", async () => {
  const r = await get("/");
  assert.equal(r.status, 200);
  assert.match(r.headers.get("content-type"), /text\/html/);
  assert.match(r.headers.get("cache-control"), /no-cache/);
  assert.equal(r.headers.get("x-content-type-options"), "nosniff");
  assert.equal(r.headers.get("x-frame-options"), "DENY");
  assert.match(r.headers.get("content-security-policy"), /default-src 'none'/);
  const html = await r.text();
  assert.ok(html.includes("下载安卓版") && html.includes("怎么安装"));
  assert.ok(!/https?:\/\/(?!get\.infer\.ing)[^"'\s)]+/.test(html.replace(/xmlns='http:\/\/www\.w3\.org[^']*'/g, "").replace(/http:\/\/www\.w3\.org\/2000\/svg/g, "")), "页面不引用外部地址");
});

test("latest.json：永不缓存、JSON、结构正确", async () => {
  const r = await get("/latest.json");
  assert.equal(r.status, 200);
  assert.match(r.headers.get("content-type"), /application\/json/);
  assert.match(r.headers.get("cache-control"), /no-store/);
  assert.equal(r.headers.get("etag"), null);
  const j = await r.json();
  const a = j.android;
  assert.ok(a && /^\d+\.\d+\.\d+$/.test(a.version) && a.versionCode > 0 && /^[0-9a-f]{64}$/.test(a.sha256) && a.size > 0);
  assert.ok("ios" in j && "macos" in j);
});

test("APK：类型 / 附件文件名 / 长缓存 / Range / 哈希与清单一致", async () => {
  const j = await (await get("/latest.json")).json();
  const a = j.android;
  const u = new URL(a.url, base + "/latest.json");
  const apkUrl = u.pathname + u.search;
  const head = await get(apkUrl, {}, "HEAD");
  assert.equal(head.status, 200);
  assert.equal(head.headers.get("content-type"), "application/vnd.android.package-archive");
  assert.equal(head.headers.get("content-disposition"), `attachment; filename="${u.pathname.split("/").pop()}"`);
  assert.match(head.headers.get("cache-control"), /max-age=31536000/);
  assert.match(head.headers.get("cache-control"), /immutable/);
  assert.equal(head.headers.get("accept-ranges"), "bytes");
  assert.equal(Number(head.headers.get("content-length")), a.size);
  // 断点续传
  const part = await get(apkUrl, { Range: "bytes=100-199" });
  assert.equal(part.status, 206);
  assert.equal(part.headers.get("content-range"), `bytes 100-199/${a.size}`);
  assert.equal((await part.arrayBuffer()).byteLength, 100);
  const tail = await get(apkUrl, { Range: "bytes=-50" });
  assert.equal(tail.status, 206);
  assert.equal((await tail.arrayBuffer()).byteLength, 50);
  const bad = await get(apkUrl, { Range: `bytes=${a.size + 10}-` });
  assert.equal(bad.status, 416);
  // 整包：哈希与清单一致（也验证没有被压缩改写）
  const full = await get(apkUrl, { "Accept-Encoding": "gzip" });
  assert.equal(full.status, 200);
  assert.equal(full.headers.get("content-encoding"), null);
  const buf = Buffer.from(await full.arrayBuffer());
  assert.equal(buf.length, a.size);
  assert.equal(createHash("sha256").update(buf).digest("hex"), a.sha256);
  assert.equal(buf.subarray(0, 2).toString(), "PK");
});

test("不列目录、不暴露别的路径", async () => {
  for (const p of ["/releases/", "/releases", "/srv/", "/../etc/passwd", "/nginx.conf", "/releases/HGhubX-9.9.9.apk", "/releases/evil.txt", "/site/index.html"]) {
    const r = await get(p);
    assert.ok([301, 400, 403, 404].includes(r.status), `${p} → ${r.status}`);
    assert.doesNotMatch(await r.text(), /Index of|autoindex/i);
  }
});

test("邀请页 /join：HTML、不缓存、join.js 带版本号、链接解析", async () => {
  const r = await get("/join");
  assert.equal(r.status, 200);
  assert.match(r.headers.get("content-type"), /text\/html/);
  assert.match(r.headers.get("cache-control"), /no-cache/);
  assert.match(r.headers.get("content-security-policy"), /default-src 'none'/);
  const html = await r.text();
  const js = /src="(join\.js\?v=[0-9a-f]{10})"/.exec(html);
  assert.ok(js, "join.js 带内容哈希");
  const src = await (await get("/" + js[1])).text();
  assert.ok(src.includes("parseInvite") && src.includes("hazel://connect"));
  const { parseInvite } = await import("data:text/javascript," + encodeURIComponent(src.replace(/^import .*$/m, "const qrSvg = () => '';").replace(/^const inv[\s\S]*$/m, "")));
  assert.deepEqual(parseInvite("#s=" + encodeURIComponent("http://192.168.1.10:17680/") + "&c=abcd-efgh-2345"), { server: "http://192.168.1.10:17680", code: "ABCDEFGH2345" });
  assert.equal(parseInvite("#s=javascript%3Aalert(1)&c=ABCDEFGH2345"), null, "只认 http/https 地址");
  assert.equal(parseInvite("#s=https%3A%2F%2Fa.b&c=123"), null, "连接码必须 12 位");
});
