#!/usr/bin/env node
/**
 * 应用内更新的端到端测试用静态服务器（只给模拟器用，绝不要对外）。
 *   node scripts/android/update-test-server.mjs <目录> [端口=18091] [--throttle 每秒字节数]
 * 目录里放 latest.json 与 releases/*.apk；支持 Range。模拟器里访问 http://10.0.2.2:<端口>/latest.json。
 */
import { createReadStream, statSync } from "node:fs";
import { createServer } from "node:http";
import { join, normalize, resolve } from "node:path";
import { Transform } from "node:stream";

const dir = resolve(process.argv[2] || ".");
const port = Number(process.argv[3] && !process.argv[3].startsWith("--") ? process.argv[3] : 18091);
const ti = process.argv.indexOf("--throttle");
const bps = ti > 0 ? Number(process.argv[ti + 1]) : 0;

createServer((req, res) => {
  const p = normalize(decodeURIComponent(new URL(req.url, "http://x").pathname)).replace(/^(\.\.[/\\])+/, "");
  const file = join(dir, p);
  let st; try { st = statSync(file); } catch { res.writeHead(404).end(); console.log(req.method, req.url, 404); return; }
  if (!st.isFile()) { res.writeHead(404).end(); return; }
  const type = file.endsWith(".json") ? "application/json" : file.endsWith(".apk") ? "application/vnd.android.package-archive" : "application/octet-stream";
  let start = 0, end = st.size - 1, status = 200;
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || "");
  if (m) {
    start = m[1] ? Number(m[1]) : st.size - Number(m[2]); end = m[1] && m[2] ? Math.min(Number(m[2]), st.size - 1) : st.size - 1; status = 206;
    if (start >= st.size) { res.writeHead(416, { "Content-Range": `bytes */${st.size}` }).end(); return; }
  }
  const h = { "Content-Type": type, "Accept-Ranges": "bytes", "Content-Length": end - start + 1, "Cache-Control": "no-store" };
  if (status === 206) h["Content-Range"] = `bytes ${start}-${end}/${st.size}`;
  res.writeHead(status, h);
  console.log(req.method, req.url, status, req.headers.range || "");
  let s = createReadStream(file, { start, end });
  if (bps > 0) {
    s = s.pipe(new Transform({ highWaterMark: Math.max(1024, bps / 10), transform(chunk, _e, cb) { setTimeout(() => cb(null, chunk), (chunk.length / bps) * 1000); } }));
  }
  s.pipe(res);
  res.on("close", () => s.destroy());
}).listen(port, "0.0.0.0", () => console.log(`update test server: ${dir} on :${port}`));
