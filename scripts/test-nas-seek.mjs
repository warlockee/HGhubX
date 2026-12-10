// 需要重编码的长片：播放列表一开始就是完整时长，任意位置的分段按需生成（拖到哪都能播），往回拖用缓存。
// 需要 ffmpeg / ffprobe。
import { spawn, execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hg-seek-"));
fs.mkdirSync(path.join(dir, "media", "长片"), { recursive: true });
const src = path.join(dir, "media", "长片", "long.avi");
// 10 分钟、mpeg4 + mp2（浏览器不能直接播，必须重编码）
execFileSync("ffmpeg", ["-y", "-v", "error", "-f", "lavfi", "-i", "testsrc=size=320x180:rate=15", "-f", "lavfi", "-i", "sine=frequency=330", "-t", "600",
  "-c:v", "mpeg4", "-q:v", "9", "-c:a", "mp2", "-b:a", "64k", src]);
// 一部「全范围色彩」（yuvj420p）的普通 H.264 mp4：手机能直接解，应该直连而不是转码
execFileSync("ffmpeg", ["-y", "-v", "error", "-f", "lavfi", "-i", "testsrc=size=320x180:rate=15", "-f", "lavfi", "-i", "sine=frequency=330", "-t", "5",
  "-c:v", "libx264", "-pix_fmt", "yuvj420p", "-c:a", "aac", "-movflags", "+faststart", path.join(dir, "media", "长片", "phone.mp4")]);
const PORT = 19900 + Math.floor(Math.random() * 90);
const env = { ...process.env, PORT: String(PORT), MEDIA_DIR: path.join(dir, "media"), CACHE_DIR: path.join(dir, "cache") };
delete env.HGHUBX_TOKEN; delete env.HGHUBX_CODES; delete env.DATA_DIR;
const srv = spawn("node", ["nas-backend/server.mjs"], { env, stdio: ["ignore", "pipe", "pipe"] });
let log = ""; srv.stdout.on("data", (d) => (log += d)); srv.stderr.on("data", (d) => (log += d));
const done = (code) => { srv.kill("SIGTERM"); setTimeout(() => { srv.kill("SIGKILL"); fs.rmSync(dir, { recursive: true, force: true }); process.exit(code); }, 300); };
process.on("uncaughtException", (e) => { console.error(e, "\n--- server log\n" + log); done(1); });
const B = `http://127.0.0.1:${PORT}`;
const api = (p) => fetch(B + "/api/edge/request", { method: "POST", body: JSON.stringify({ method: "GET", path: p, body: "", content_type: "" }) }).then((r) => r.json());
for (let i = 0; i < 100; i++) { try { if ((await fetch(B + "/health")).ok) break; } catch {} await new Promise((r) => setTimeout(r, 100)); }

const list = await api("/api/videos?page=1&size=5");
const id = list.data.items.find((v) => v.title === "long").id;
const phone = await api(`/api/videos/${list.data.items.find((v) => v.title === "phone").id}/play?ep=1`);
assert.match(phone.data.video_url, /\/media\/file\/\d+\/1\.mp4$/, "yuvj420p 的 H.264 mp4 直连播放，不转码：" + phone.data.video_url);
const t0 = Date.now();
const play = await api(`/api/videos/${id}/play?ep=1`);
assert.equal(play.status, 1, JSON.stringify(play));
assert.ok(Date.now() - t0 < 8000, `取播放地址不用等转码：${Date.now() - t0}ms`);
assert.match(play.data.video_url, /\/media\/hls\/\d+\/1\/index\.m3u8$/, "这部片要走 HLS");
const base = play.data.video_url.replace(/index\.m3u8$/, "");
const m3u8 = await (await fetch(play.data.video_url)).text();
const segs = m3u8.match(/^seg_\d+\.ts$/gm) || [];
const total = [...m3u8.matchAll(/#EXTINF:([\d.]+)/g)].reduce((s, m) => s + Number(m[1]), 0);
assert.match(m3u8, /#EXT-X-ENDLIST/, "一开始就是完整的播放列表（不是边转边长的直播式列表）");
assert.equal(segs.length, 100, "10 分钟 / 6 秒 = 100 段，全部列出");
assert.ok(Math.abs(total - 600) < 1.5, `播放列表总时长 ≈ 600 秒：${total}`);

const fetchSeg = async (n) => { const t = Date.now(); const r = await fetch(`${base}seg_${String(n).padStart(5, "0")}.ts`); const buf = Buffer.from(await r.arrayBuffer()); return { status: r.status, ms: Date.now() - t, buf }; };
const startOf = (buf) => { const f = path.join(dir, "probe.ts"); fs.writeFileSync(f, buf); return Number(execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=start_time", "-of", "csv=p=0", f], { encoding: "utf8" })); };

// 直接跳到接近结尾（第 95 段 = 9 分 30 秒）：几秒内拿到，时间戳就在那个位置
const far = await fetchSeg(95);
assert.equal(far.status, 200, "拖到接近结尾的分段能取到");
// 安卓的 hls.js 直接跨域取播放列表和分段（不经应用内代理）：都要带 CORS 头
for (const u of [play.data.video_url, `${base}seg_00095.ts`]) {
  const r = await fetch(u, { headers: { Origin: "http://tauri.localhost" } }); await r.arrayBuffer();
  assert.equal(r.headers.get("access-control-allow-origin"), "*", "HLS 响应带 CORS 头：" + u.split("/").pop());
}
assert.ok(far.ms < 20000, `跳到末尾不用等前面的都转完：${far.ms}ms`);
const farStart = startOf(far.buf);
assert.ok(Math.abs(farStart - (95 * 6 + 1.4)) < 1.0, `第 95 段的时间戳在 570 秒附近：${farStart}`);
// 接着往后看：后面的段由同一个任务顺着产出
const next = await fetchSeg(96);
assert.equal(next.status, 200); assert.ok(Math.abs(startOf(next.buf) - (96 * 6 + 1.4)) < 1.0, "相邻段时间戳连续");
// 往回跳到中间：转码跟着跳
const mid = await fetchSeg(40);
assert.equal(mid.status, 200); assert.ok(mid.ms < 20000, `往回跳到中间：${mid.ms}ms`);
assert.ok(Math.abs(startOf(mid.buf) - (40 * 6 + 1.4)) < 1.0, "第 40 段时间戳在 240 秒附近");
// 回到已经取过的段：直接用缓存，很快
const again = await fetchSeg(95);
assert.equal(again.status, 200); assert.ok(again.ms < 1500, `已转好的段直接用：${again.ms}ms`);
assert.ok(again.buf.equals(far.buf), "同一段内容不变");
// 最后一段与越界
const last = await fetchSeg(99);
assert.equal(last.status, 200, "最后一段");
assert.equal((await fetchSeg(100)).status, 404, "越界返回 404");
// 快速连续乱跳（模拟用户反复拖进度条）：不出错、最后一次能拿到
const jumps = await Promise.all([10, 70, 25, 88, 55].map((n) => fetchSeg(n).then((r) => r.status)));
const final = await fetchSeg(60);
assert.equal(final.status, 200, `连续乱跳之后仍然能取到：${jumps.join(",")}`);
assert.ok(!/转码失败/.test(log), "被顶掉的转码任务不该当成失败记日志：\n" + log);
console.log("nas-seek: all checks passed", JSON.stringify({ far: far.ms, mid: mid.ms, again: again.ms, jumps }));
done(0);
