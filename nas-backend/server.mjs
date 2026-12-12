#!/usr/bin/env node
// 榛子 Hazel 服务器（原 HGhubX NAS 后端）：把本地影片目录包装成客户端用的 edge_v1 接口。零依赖，Node >= 18，需要 ffmpeg/ffprobe。
//
// 用法：  node server.mjs /path/to/media [--port 8080] [--cache ./cache] [--cache-max-gb 20]
// 目录约定（按 NAS 内容自动分类）：
//   <媒体目录>/<分类>/…/xxx.mp4   每个视频文件是一个条目；顶层文件夹名 = 分类，更深的子文件夹名 = 额外标签
//   <媒体目录>/xxx.mp4            散放在根目录的视频归入「其他」
//   封面：与视频同名的 .jpg/.png/.webp；没有则用 ffmpeg 截一帧（后台预生成，缓存到磁盘）
// 客户端「接入地址」填 http://<NAS-IP>:8080

import http from "node:http";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import { createSubtitles } from "./subtitles.mjs";
import { qrSvg } from "./qr.mjs";
import { normCode, idOf, formatCode, addDevice, revokeDevice, listDevices, getDeviceCode } from "./codes-lib.mjs";

const execFileP = promisify(execFile);
// 环境变量：新名字 HAZEL_*，旧部署里的 HGHUBX_* 照样认
const envOf = (k) => process.env[`HAZEL_${k}`] ?? process.env[`HGHUBX_${k}`];
const argv = process.argv.slice(2);
const opt = (name, def) => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : def; };
const MEDIA_DIR = path.resolve(argv.find((a, i) => !a.startsWith("--") && !(argv[i - 1] || "").startsWith("--")) || process.env.MEDIA_DIR || "./media");
const PORT = Number(opt("port", process.env.PORT || 8080));
// DATA_DIR（Docker 里是 /data）：缓存、连接码清单、会话签名密钥都放这一个目录，部署时只需要挂载它
const DATA_DIR = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : "";
const CACHE_DIR = path.resolve(opt("cache", process.env.CACHE_DIR || (DATA_DIR ? path.join(DATA_DIR, "cache") : path.join(path.dirname(new URL(import.meta.url).pathname), "cache"))));
// 字幕组件（whisper 模型 / 翻译模型 / Python 环境）所在目录，由 setup-subtitles.sh 安装
const MODELS_DIR = path.resolve(opt("models-dir", process.env.MODELS_DIR || path.join(CACHE_DIR, "models")));
const CACHE_MAX_BYTES = Number(opt("cache-max-gb", process.env.CACHE_MAX_GB || 20)) * 1024 ** 3;
const HLS_TIME = 6; // 转码时的分片秒数；拷贝流时由源文件关键帧间隔决定
const VIDEO_EXT = new Set([".mp4", ".mkv", ".mov", ".avi", ".ts", ".m4v", ".webm", ".flv", ".wmv", ".rmvb"]);
const IMAGE_EXT = [".jpg", ".jpeg", ".png", ".webp"];
const OTHER = "其他";

/* ───────────── 鉴权（可选） ─────────────
 * 设了 DATA_DIR（或 HAZEL_CODES）就开启：除 /health 外一律要令牌；都不设则保持原来的「内网信任」行为。
 * 令牌来源（任一）：请求头 Authorization: Bearer <会话令牌>，或路径前缀 /k/<会话令牌>/…
 * 路径前缀是给 <img>/<video>/HLS 用的：m3u8 里的相对分片地址会自动继承这个前缀。
 * 登录口令只能是设备连接码；登录成功发放该设备的会话令牌。 */
// 签名密钥只是内部用的：会话令牌 = HMAC(它, 连接码)。它不能当密码登录，也不能当令牌用——
// 想让一台设备进来，只有给它发连接码（node codes.mjs add "设备名"）。密钥换了，所有设备的会话都会失效。
const CODES_FILE = envOf("CODES") || (DATA_DIR ? path.join(DATA_DIR, "codes.json") : ""); // 设备连接码清单（codes.mjs / App 里的「设备管理」维护）
// 签名密钥：没手动设 HAZEL_TOKEN 就自动生成一个存在清单旁边（secret 文件），重启后保持不变，设备不用重新输码
let AUTH_SECRET = envOf("TOKEN") || "";
if (!AUTH_SECRET && CODES_FILE) {
  const f = path.join(path.dirname(path.resolve(CODES_FILE)), "secret");
  try { AUTH_SECRET = fs.readFileSync(f, "utf8").trim(); } catch {}
  if (!AUTH_SECRET) {
    AUTH_SECRET = crypto.randomBytes(32).toString("hex");
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, AUTH_SECRET, { mode: 0o600 });
  }
}
const AUTH_ON = !!(AUTH_SECRET || CODES_FILE);
if (AUTH_SECRET && !CODES_FILE) console.warn("[auth] 只设了 HAZEL_TOKEN、没设 HAZEL_CODES：没有任何连接码，所有请求都会被拒绝");
const sessionOf = (seed) => crypto.createHmac("sha256", AUTH_SECRET).update(seed).digest("hex").slice(0, 40);
const safeEq = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };
// 连接码清单：文件变了 2 秒内生效（新增 / 吊销都不用重启）
let CODES = { at: 0, mtime: -1, byCode: new Map(), bySession: new Map() };
function codes() {
  if (!CODES_FILE || Date.now() - CODES.at < 2000) return CODES;
  CODES.at = Date.now();
  try {
    const st = fs.statSync(CODES_FILE);
    if (st.mtimeMs === CODES.mtime) return CODES;
    const doc = JSON.parse(fs.readFileSync(CODES_FILE, "utf8"));
    const byCode = new Map(), bySession = new Map();
    for (const e of doc.codes || []) {
      if (e.revoked) continue;
      const c = normCode(e.code); if (c.length < 8) continue;
      const entry = { name: e.name || "", session: sessionOf("code:" + c), admin: !!e.admin, id: idOf(c) };
      byCode.set(c, entry); bySession.set(entry.session, entry);
    }
    CODES = { at: Date.now(), mtime: st.mtimeMs, byCode, bySession };
  } catch { CODES = { ...CODES, at: Date.now() }; }
  return CODES;
}
const invalidateCodes = () => { CODES.at = 0; CODES.mtime = -1; };
/** 令牌 → 会话令牌（无效返回 ""）。只认某个有效连接码对应的会话 */
function sessionFor(t) {
  if (!t) return "";
  return codes().bySession.has(t) ? t : "";
}
/** 登录口令（只能是设备连接码）→ 会话令牌 */
function sessionForPassword(pw) {
  const e = codes().byCode.get(normCode(pw));
  return e ? e.session : "";
}
const bearer = (req) => (/^Bearer\s+(.+)$/i.exec(req.headers.authorization || "") || [])[1] || "";
// 失败次数限制：同一来源 10 分钟内最多 10 次，防暴力猜密码
const FAILS = new Map();
const clientIp = (req) => String(req.headers["cf-connecting-ip"] || req.headers["x-forwarded-for"] || req.socket.remoteAddress || "").split(",")[0].trim();
const blocked = (ip) => { const f = FAILS.get(ip); return !!f && f.n >= 10 && Date.now() - f.t < 600_000; };
const noteFail = (ip) => { const f = FAILS.get(ip); FAILS.set(ip, !f || Date.now() - f.t >= 600_000 ? { n: 1, t: Date.now() } : { n: f.n + 1, t: f.t }); };
setInterval(() => { for (const [k, f] of FAILS) if (Date.now() - f.t >= 600_000) FAILS.delete(k); }, 60_000).unref();

fs.mkdirSync(path.join(CACHE_DIR, "hls"), { recursive: true });
fs.mkdirSync(path.join(CACHE_DIR, "covers"), { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** 简单信号量：限制对网络盘的并发读 */
const sem = (max) => {
  let running = 0; const q = [];
  return {
    get busy() { return running > 0 || q.length > 0; },
    async run(fn) {
      if (running >= max) await new Promise((r) => q.push(r));
      else running++;
      try { return await fn(); } finally { const n = q.shift(); if (n) n(); else running--; }
    },
  };
};
const coverSem = sem(3);   // 截封面
const probeSem = sem(4);   // ffprobe

/* ───────────── 媒体库扫描（异步，不阻塞请求） ───────────── */

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
const stableId = (rel) => crypto.createHash("sha1").update(rel).digest().readUInt32BE(0) % 2_000_000_000 + 1;
const FILE_STAT = new Map(); // file -> { size, mtimeMs }

async function walk(dir, rel, out) {
  let entries;
  try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch (e) { console.warn("skip", dir, e.message); return; }
  const names = new Set(entries.map((e) => e.name));
  const jobs = [];
  for (const e of entries) {
    if (e.name.startsWith(".")) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) jobs.push(walk(p, [...rel, e.name], out));
    else if (e.isFile() && VIDEO_EXT.has(path.extname(e.name).toLowerCase())) {
      jobs.push((async () => {
        const st = await fsp.stat(p).catch(() => null);
        if (!st) return;
        const stem = path.basename(e.name, path.extname(e.name));
        const side = IMAGE_EXT.map((x) => stem + x).find((n) => names.has(n));
        FILE_STAT.set(p, { size: st.size, mtimeMs: st.mtimeMs });
        out.push({
          id: stableId([...rel, e.name].join("/")), title: stem, files: [p], mtime: st.mtimeMs,
          category: rel[0] || OTHER, tags: [rel[0] || OTHER, ...rel.slice(1)], score: 0, description: "",
          coverFile: side ? path.join(dir, side) : null,
        });
      })());
    }
    // 每批并发有限，避免对 AFP 一次发起上千个 stat
    if (jobs.length >= 16) await Promise.all(jobs.splice(0));
  }
  await Promise.all(jobs);
}

let LIBRARY = { list: [], byId: new Map(), categories: [], version: "", scannedAt: 0 };
let scanning = null;
let suspect = 0; // 连续几次扫描结果异常（骤降）
const libraryVersion = (list) => crypto.createHash("sha1").update(list.map((v) => v.id).sort((a, b) => a - b).join(",")).digest("hex").slice(0, 12);
const libraryStatus = () => ({ version: LIBRARY.version, count: LIBRARY.list.length, categories: LIBRARY.categories.length, scannedAt: LIBRARY.scannedAt, scanning: !!scanning });

/** 扫描片库。同时只跑一个；正在扫时返回同一个 Promise。
 *  网络盘暂时断开 / 某个子目录读不出来时，扫描结果会是空的或骤降——这种情况保留旧片库，连续两次都这样才接受。 */
function scan() {
  if (scanning) return scanning;
  scanning = (async () => {
    const t0 = Date.now();
    try {
      await fsp.access(MEDIA_DIR); // 根目录读不到（共享没挂载）直接抛错，保留旧片库
      const found = [];
      await walk(MEDIA_DIR, [], found);
      const prev = LIBRARY.list.length;
      if (prev > 0 && (found.length === 0 || found.length < prev * 0.5) && suspect < 1) {
        suspect++;
        console.warn(`[scan] 结果异常（${prev} → ${found.length}），可能是网络盘暂时不可用，先保留旧片库，下次再确认`);
        return;
      }
      suspect = 0;
      const used = new Set();
      found.sort((a, b) => b.mtime - a.mtime || collator.compare(a.title, b.title));
      for (const v of found) { while (used.has(v.id)) v.id++; used.add(v.id); }
      const cats = new Map();
      for (const v of found) { const c = cats.get(v.category) || { name: v.category, count: 0, latest: 0 }; c.count++; c.latest = Math.max(c.latest, v.mtime); cats.set(v.category, c); }
      const before = LIBRARY.version;
      LIBRARY = { list: found, byId: new Map(found.map((v) => [v.id, v])), categories: [...cats.values()].sort((a, b) => b.latest - a.latest), version: libraryVersion(found), scannedAt: Date.now() };
      console.log(`[scan] ${found.length} 个视频 / ${cats.size} 个分类 @ ${MEDIA_DIR} (${Date.now() - t0}ms)${before && before !== LIBRARY.version ? "，片库有变化" : ""}`);
    } catch (e) {
      console.warn(`[scan] 失败，保留旧片库：${e.message || e}`);
    } finally { scanning = null; }
  })();
  return scanning;
}

/* ───────────── ffprobe（结果持久化到磁盘，重启后不用再读网络盘） ───────────── */

const PROBE_FILE = path.join(CACHE_DIR, "probe.json");
let PROBES = {};
try { PROBES = JSON.parse(fs.readFileSync(PROBE_FILE, "utf8")); } catch {}
let probeDirty = false;
setInterval(() => { if (probeDirty) { probeDirty = false; fsp.writeFile(PROBE_FILE + ".tmp", JSON.stringify(PROBES)).then(() => fsp.rename(PROBE_FILE + ".tmp", PROBE_FILE)).catch(() => {}); } }, 15_000).unref();

const probeKey = (file) => { const s = FILE_STAT.get(file); return s ? `${file}|${s.size}|${Math.round(s.mtimeMs)}` : file; };
const cachedProbe = (file) => PROBES[probeKey(file)];
const probeJobs = new Map();
function probe(file) {
  const hit = cachedProbe(file);
  if (hit) return Promise.resolve(hit);
  if (!probeJobs.has(file)) {
    probeJobs.set(file, probeSem.run(async () => {
      const { stdout } = await execFileP("ffprobe", ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", file], { maxBuffer: 16e6 });
      const j = JSON.parse(stdout);
      const v = j.streams.find((s) => s.codec_type === "video");
      const a = j.streams.find((s) => s.codec_type === "audio");
      const r = { duration: Math.round(Number(j.format.duration) || 0), dur: Number(j.format.duration) || 0, vcodec: v?.codec_name, acodec: a?.codec_name, pixfmt: v?.pix_fmt };
      PROBES[probeKey(file)] = r; probeDirty = true;
      return r;
    }).finally(() => probeJobs.delete(file)));
  }
  return probeJobs.get(file);
}

/** 能不能原文件直连播放：mp4/m4v/mov 容器 + H.264(yuv420p) + AAC/MP3，所有 WebView 都能硬解，
 *  靠 HTTP Range 拖动进度条，零等待、不占缓存。其余（mkv/avi/HEVC/AC3…）才封装成 HLS。 */
const DIRECT_EXT = new Set([".mp4", ".m4v", ".mov"]);
/** 8 位 4:2:0 的 H.264 都能硬解：yuvj420p 只是「全范围色彩」的标记（手机 / 相机拍的常见），不需要转码 */
const pixOk = (p) => !p || p === "yuv420p" || p === "yuvj420p";
function canDirectPlay(file, info) {
  return DIRECT_EXT.has(path.extname(file).toLowerCase()) && info.vcodec === "h264" &&
    pixOk(info.pixfmt) && (!info.acodec || info.acodec === "aac" || info.acodec === "mp3");
}

/* ───────────── 封面 ───────────── */

const coverJobs = new Map();
function coverPath(video) {
  if (video.coverFile) return Promise.resolve(video.coverFile);
  const out = path.join(CACHE_DIR, "covers", `${video.id}.jpg`);
  if (fs.existsSync(out)) return Promise.resolve(out);
  if (!coverJobs.has(video.id)) {
    coverJobs.set(video.id, coverSem.run(async () => {
      const grab = (ss) => execFileP("ffmpeg", ["-y", "-v", "error", "-ss", String(ss), "-i", video.files[0], "-frames:v", "1", "-vf", "scale=360:-2", "-q:v", "5", out + ".tmp.jpg"]);
      try { await grab(8); } catch {}
      if (!fs.existsSync(out + ".tmp.jpg")) await grab(0); // 视频短于 8 秒
      await fsp.rename(out + ".tmp.jpg", out);
      return out;
    }).finally(() => coverJobs.delete(video.id)));
  }
  return coverJobs.get(video.id);
}

/* ───────────── HLS ───────────── */

/* 网络盘（AFP）读取速度是瓶颈（实测约 16MB/s）。策略：
 *  - 新的播放请求立刻启动 ffmpeg，不排队；
 *  - 只让「最近被请求的 ACTIVE 个」任务继续跑，更早的任务 SIGSTOP 暂停（不丢进度），腾出带宽给正在看的片子；
 *  - 任务结束或被再次请求时自动恢复。 */
const hlsJobs = new Map(); // key -> { promise, lastUsed, proc, paused, pausedAt }
const ACTIVE = 3;
function rebalance() {
  const list = [...hlsJobs.values()].sort((a, b) => b.lastUsed - a.lastUsed);
  // 前台优先：最近被请求、还没切出起播段数的任务独占带宽，其余全部暂停；它开播后再恢复最近的 ACTIVE 个
  const fg = list.find((j) => j.foreground);
  list.forEach((j, i) => {
    if (!j.proc) return;
    const run = fg ? j === fg : i < ACTIVE;
    try {
      if (run && j.paused) { j.proc.kill("SIGCONT"); j.paused = false; }
      else if (!run && !j.paused) { j.proc.kill("SIGSTOP"); j.paused = true; j.pausedAt = Date.now(); }
    } catch {}
  });
}
setInterval(() => { // 暂停超过 15 分钟的任务视为被放弃，清理掉
  for (const j of hlsJobs.values()) if (j.paused && Date.now() - j.pausedAt > 15 * 60_000) { try { j.proc.kill("SIGKILL"); } catch {} }
}, 60_000).unref();

function runFfmpeg(args, job) {
  return new Promise((resolve, reject) => {
    const p = spawn("ffmpeg", args, { stdio: ["ignore", "ignore", "pipe"] });
    job.proc = p;
    rebalance();
    let err = "";
    p.stderr.on("data", (d) => { err = (err + d).slice(-2000); });
    p.on("error", reject);
    p.on("close", (c) => (c === 0 ? resolve() : reject(new Error(`ffmpeg 退出码 ${c}: ${err}`))));
  });
}
const readList = (m3u8) => { try { return fs.readFileSync(m3u8, "utf8"); } catch { return ""; } };
const isComplete = (m3u8) => readList(m3u8).includes("#EXT-X-ENDLIST");
const segCount = (m3u8) => (readList(m3u8).match(/^seg_\d+\.ts$/gm) || []).length;
const START_SEGMENTS = 3;            // 切出这么多段就先开播（边切边播；hls.js 直播起播需要约 3 段）
const SMALL_FILE = 48 * 1024 * 1024; // 小文件几秒内就能切完，值得多等一下直接给完整 VOD（可随意拖动）

/* ───────────── 可随意拖动的实时转码（需要重编码的片子） ─────────────
 * 以前是「从头顺序转、边转边播」：播放列表里只有已经转好的段，没转到的位置根本跳不过去（81 分钟的片要等十几分钟才能拖到结尾）。
 * 现在：一开始就给出完整时长的 VOD 播放列表（所有分段都列出来），分段按需生成——
 *   · 请求的分段还没有：从那一段的时间点重新启动 ffmpeg（-ss 精确定位 + -output_ts_offset 保持时间戳连续），几秒内出段；
 *   · 已经转好的段留在缓存里，往回拖直接用；
 *   · 转码只比播放位置领先一小段（省 CPU），长时间没人看就停。 */
const OD_MARK = "ondemand.json";
const OD_AHEAD_PAUSE = 40;   // 领先播放位置这么多段（4 分钟）就暂停转码
const OD_AHEAD_RESUME = 15;  // 回落到这么多段再继续
const OD_IDLE_MS = 10 * 60_000;
const odJobs = new Map();    // key -> { key, dir, total, start, pos, want, proc, startedAt, lastReq, paused, done, killed }
const segFile = (dir, n) => path.join(dir, `seg_${String(n).padStart(5, "0")}.ts`);
const readMark = (dir) => { try { return JSON.parse(fs.readFileSync(path.join(dir, OD_MARK), "utf8")); } catch { return null; } };

function writeVodPlaylist(dir, dur) {
  // 结尾不足半秒的零头并进上一段：容器时长常比画面多出几十毫秒，单独成段 ffmpeg 未必产得出来
  const total = Math.max(1, Math.ceil((dur - 0.5) / HLS_TIME));
  const lines = ["#EXTM3U", "#EXT-X-VERSION:3", `#EXT-X-TARGETDURATION:${HLS_TIME + 1}`, "#EXT-X-MEDIA-SEQUENCE:0", "#EXT-X-PLAYLIST-TYPE:VOD"];
  for (let i = 0; i < total; i++) {
    const d = i === total - 1 ? Math.max(0.1, dur - HLS_TIME * (total - 1)) : HLS_TIME;
    lines.push(`#EXTINF:${d.toFixed(6)},`, `seg_${String(i).padStart(5, "0")}.ts`);
  }
  lines.push("#EXT-X-ENDLIST", "");
  fs.writeFileSync(path.join(dir, "index.m3u8"), lines.join("\n"));
  fs.writeFileSync(path.join(dir, OD_MARK), JSON.stringify({ total, dur }));
  return total;
}

function odStop(key) {
  const j = odJobs.get(key);
  if (!j) return;
  j.killed = true;
  try { j.proc.kill("SIGCONT"); j.proc.kill("SIGKILL"); } catch {}
  odJobs.delete(key);
}

/** 从第 from 段开始转码（会先停掉这部片子正在跑的那个任务） */
function odStart(key, dir, file, total, from) {
  odStop(key);
  const job = { key, dir, total, start: from, pos: from, want: from, proc: null, startedAt: Date.now(), lastReq: Date.now(), paused: false, done: false, killed: false };
  const t = from * HLS_TIME;
  const p = spawn("ffmpeg", [
    "-y", "-v", "error", "-ss", String(t), "-i", file, "-map", "0:v:0", "-map", "0:a:0?", "-sn",
    // superfast + crf 24：跳转后第一段出得更快（实测比 veryfast 快约 30%，前三段约 3 秒 → 2 秒），体积只大一成多
    "-c:v", "libx264", "-preset", "superfast", "-crf", "24", "-pix_fmt", "yuv420p", "-force_key_frames", `expr:gte(t,n_forced*${HLS_TIME})`,
    "-c:a", "aac", "-b:a", "160k", "-ac", "2",
    "-output_ts_offset", String(t),                        // 时间戳接着整部片子的时间轴走，各次转码出来的段能无缝拼接
    "-f", "hls", "-hls_time", String(HLS_TIME), "-hls_list_size", "0", "-hls_flags", "temp_file", "-start_number", String(from),
    "-hls_segment_type", "mpegts", "-hls_segment_filename", path.join(dir, "seg_%05d.ts"), path.join(dir, `run_${from}.m3u8`),
  ], { stdio: ["ignore", "ignore", "pipe"] });
  job.proc = p;
  let err = "";
  p.stderr.on("data", (d) => { err = (err + d).slice(-1000); });
  p.on("error", () => { job.done = true; });
  p.on("close", (c) => {
    job.done = true;
    if (odJobs.get(key) === job) odJobs.delete(key);
    if (c && !job.killed) console.error(`[hls] ${key} 从第 ${from} 段转码失败: ${err.trim().split("\n").pop()}`);
  });
  odJobs.set(key, job);
  return job;
}

setInterval(() => {
  for (const j of [...odJobs.values()]) {
    while (j.pos < j.total && fs.existsSync(segFile(j.dir, j.pos))) j.pos++;
    // 接上了以前已经转好的部分（接下来几段都早就有了）：不必重复劳动，停掉；后面缺的段等请求到了再转
    const old = (n) => { try { return fs.statSync(segFile(j.dir, n)).mtimeMs < j.startedAt; } catch { return false; } };
    if (j.pos > j.start && j.pos + 2 < j.total && old(j.pos + 1) && old(j.pos + 2)) { odStop(j.key); continue; }
    if (Date.now() - j.lastReq > OD_IDLE_MS) { odStop(j.key); continue; }
    const ahead = j.pos - j.want;
    try {
      if (!j.paused && ahead > OD_AHEAD_PAUSE) { j.proc.kill("SIGSTOP"); j.paused = true; }
      else if (j.paused && ahead < OD_AHEAD_RESUME) { j.proc.kill("SIGCONT"); j.paused = false; }
    } catch {}
  }
}, 500).unref();

/** 取某一段：有就直接给；没有就让转码跳到那里，等它出来。返回文件路径，或 null（超时 / 不是按需目录 / 越界）。 */
async function odSegment(video, ep, n) {
  const dir = path.join(CACHE_DIR, "hls", String(video.id), String(ep));
  const key = `${video.id}/${ep}`;
  const mark = readMark(dir);
  if (!mark || n < 0 || n >= mark.total) return null;
  const f = segFile(dir, n);
  let j = odJobs.get(key);
  const touch = (job) => { job.lastReq = Date.now(); job.want = n; };
  if (fs.existsSync(f)) {
    if (j) touch(j);
    else {
      // 正在顺着往后看：提前把后面缺的段转出来，别等播到了才开始
      let m = n + 1;
      while (m < mark.total && m <= n + 3 && fs.existsSync(segFile(dir, m))) m++;
      if (m < mark.total && m <= n + 3) touch(odStart(key, dir, video.files[ep - 1], mark.total, m));
    }
    return f;
  }
  // 当前任务马上就会转到这一段（就在它前面几段之内）：等；否则跳过去重新起
  const restart = !j || n < j.start || n > j.pos + 3;
  if (restart) j = odStart(key, dir, video.files[ep - 1], mark.total, n);
  touch(j);
  const t0 = Date.now();
  for (; Date.now() - t0 < 60_000; await sleep(50)) {
    if (fs.existsSync(f)) {
      // 跳转耗时的现场记录：从请求到这一段出来用了多久（重新起转码 / 等当前任务）
      if (restart || Date.now() - t0 > 1500) console.log(`[od] ${key} 第 ${n} 段 ${Date.now() - t0}ms ${restart ? "重新起转码" : "等当前任务"}`);
      return f;
    }
    if (j.done && !fs.existsSync(f)) return null;   // 转码失败 / 被别的请求顶掉
    j.lastReq = Date.now();
  }
  return null;
}

async function ensureOnDemand(video, ep, dir, m3u8, key, file, info) {
  if (!readMark(dir)) {
    if (isComplete(m3u8)) { fsp.utimes(dir, new Date(), new Date()).catch(() => {}); return; }   // 旧方式已经完整转好的，照用
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
    let dur = info.dur;
    if (!dur) {   // 旧缓存里只有取整的时长：补取一次精确值
      try { dur = Number((await execFileP("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", file])).stdout) || info.duration; } catch { dur = info.duration; }
      info.dur = dur; probeDirty = true;
    }
    if (!dur) throw new Error("无法读取视频时长");
    const total = writeVodPlaylist(dir, dur);
    console.log(`[hls] ${video.category}/${video.title} 按需转码（共 ${total} 段，可随意拖动）`);
  }
  fsp.utimes(dir, new Date(), new Date()).catch(() => {});
  // 预热开头：没有任务在跑、第一段也还没有，就从头转（如果用户是续播到中间，分段请求会把它顶到那个位置）
  const mark = readMark(dir);
  if (mark && !odJobs.has(key) && !fs.existsSync(segFile(dir, 0))) odStart(key, dir, file, mark.total, 0);
}

/** 后台把一集封装成 HLS：H.264+AAC 直接拷贝流（不重编码），其它编码才转码。缓存在磁盘。 */
async function ensureHls(video, ep = 1) {
  const dir = path.join(CACHE_DIR, "hls", String(video.id), String(ep));
  const m3u8 = path.join(dir, "index.m3u8");
  const key = `${video.id}/${ep}`;
  {
    const file0 = video.files[ep - 1];
    const info0 = await probe(file0);
    const copyV0 = info0.vcodec === "h264" && pixOk(info0.pixfmt);
    if (!copyV0 && !hlsJobs.has(key)) return ensureOnDemand(video, ep, dir, m3u8, key, file0, info0);
  }
  let job = hlsJobs.get(key);
  if (job) { job.lastUsed = Date.now(); if (segCount(m3u8) < START_SEGMENTS) job.foreground = true; rebalance(); }
  else {
    if (isComplete(m3u8)) { fsp.utimes(dir, new Date(), new Date()).catch(() => {}); return; }
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
    job = { lastUsed: Date.now(), proc: null, paused: false, foreground: true };
    rebalance();
    hlsJobs.set(key, job);
    job.promise = (async () => {
      const file = video.files[ep - 1];
      const info = await probe(file);
      const copyV = info.vcodec === "h264" && pixOk(info.pixfmt);
      const copyA = !info.acodec || info.acodec === "aac";
      console.log(`[hls] ${video.category}/${video.title} video=${copyV ? "copy" : "x264"} audio=${copyA ? "copy" : "aac"}`);
      await runFfmpeg([
        "-y", "-v", "error", "-fflags", "+genpts", "-i", file, "-map", "0:v:0", "-map", "0:a:0?", "-sn",
        ...(copyV ? ["-c:v", "copy"] : ["-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-pix_fmt", "yuv420p", "-force_key_frames", `expr:gte(t,n_forced*${HLS_TIME})`]),
        ...(copyA ? ["-c:a", "copy"] : ["-c:a", "aac", "-b:a", "160k", "-ac", "2"]),
        "-f", "hls", "-hls_time", String(HLS_TIME), "-hls_playlist_type", "event", "-hls_flags", "temp_file",
        "-hls_segment_type", "mpegts", "-hls_segment_filename", path.join(dir, "seg_%05d.ts"), m3u8,
      ], job);
    })();
    job.promise.then(() => evictSoon(), (e) => { console.error(`[hls] ${key} 失败:`, e.message); fs.rmSync(dir, { recursive: true, force: true }); })
      .finally(() => { hlsJobs.delete(key); rebalance(); });
  }
  let finished = false;
  job.promise.then(() => { finished = true; }, () => { finished = true; });
  const small = (FILE_STAT.get(video.files[ep - 1])?.size || Infinity) <= SMALL_FILE;
  const t0 = Date.now();
  for (; !finished && Date.now() - t0 < 120_000; await sleep(80)) {
    if (segCount(m3u8) >= START_SEGMENTS && (!small || Date.now() - t0 > 4000)) break;
  }
  if (job.foreground) { job.foreground = false; rebalance(); }
  if (!fs.existsSync(m3u8)) throw new Error("生成播放列表失败或超时");
}

/** HLS 缓存超过上限时，按最近使用时间淘汰最旧的（正在生成的不动） */
let evictTimer = null;
function evictSoon() { if (!evictTimer) evictTimer = setTimeout(() => { evictTimer = null; evict().catch(() => {}); }, 30_000); }
async function dirSize(d) { let n = 0; for (const e of await fsp.readdir(d, { withFileTypes: true })) { const p = path.join(d, e.name); n += e.isDirectory() ? await dirSize(p) : (await fsp.stat(p)).size; } return n; }
async function evict() {
  const root = path.join(CACHE_DIR, "hls");
  const eps = [];
  for (const id of await fsp.readdir(root)) for (const ep of await fsp.readdir(path.join(root, id)).catch(() => [])) {
    const d = path.join(root, id, ep);
    const st = await fsp.stat(d).catch(() => null);
    if (st?.isDirectory()) eps.push({ d, key: `${id}/${ep}`, t: st.mtimeMs, size: await dirSize(d).catch(() => 0) });
  }
  let total = eps.reduce((s, e) => s + e.size, 0);
  for (const e of eps.sort((a, b) => a.t - b.t)) {
    if (total <= CACHE_MAX_BYTES) break;
    if (hlsJobs.has(e.key) || odJobs.has(e.key)) continue;
    await fsp.rm(e.d, { recursive: true, force: true });
    total -= e.size;
    console.log(`[cache] 淘汰 ${e.key}，剩余 ${(total / 1024 ** 3).toFixed(1)}GB`);
  }
}

/** 空闲时后台预生成时长与封面，让列表页和详情页都是命中缓存的瞬时响应 */
async function prewarm() {
  for (;;) {
    let did = false;
    for (const v of LIBRARY.list) {
      if (hlsJobs.size > 0 || coverSem.busy) { await sleep(2000); continue; } // 用户在播放 / 在刷列表时让路
      const f = v.files[0];
      try {
        if (!cachedProbe(f)) { await probe(f); did = true; await sleep(100); }
        if (!v.coverFile && !fs.existsSync(path.join(CACHE_DIR, "covers", `${v.id}.jpg`))) { await coverPath(v); did = true; await sleep(100); }
      } catch (e) { /* 坏文件跳过 */ }
    }
    await sleep(did ? 5_000 : 60_000);
  }
}

/* ───────────── 字幕（本地语音识别 + 翻译） ───────────── */

const subs = createSubtitles({
  cacheDir: CACHE_DIR,
  modelsDir: MODELS_DIR,
  fileOf: (id, ep) => LIBRARY.byId.get(id)?.files[ep - 1] || null,
  durationOf: (file) => probe(file).then((i) => i.duration),
});

/* ───────────── 数据映射 ───────────── */

const ok = (data) => ({ status: 1, data });
/** base 形如 https://host/k/<会话>：取出会话令牌，客户端拼 /sub、/library 的路径前缀用（无鉴权时为空） */
const mediaKey = (base) => { const m = /\/k\/([^/]+)$/.exec(base); return m ? { media_key: m[1] } : {}; };
const fail = (msg) => ({ status: 0, msg });
const AUTHOR = { id: 1, name: "NAS", avatar: null, followers: 0 };
const USER = { id: 1, username: "nas", nickname: "NAS", avatar: "", avatar_color: "#0b6e99", counts: {} };
const durText = (s) => (s > 0 ? `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}` : "");

function card(v, base) {
  const info = cachedProbe(v.files[0]);
  return {
    id: v.id, title: v.title, cover: `${base}/media/cover/${v.id}.jpg`, description: v.description, tags: v.tags,
    score: v.score, episode_count: 1, total_episodes: 1, duration: info ? durText(info.duration) : undefined, hot: 0, like_count: 0,
    collect_count: 0, comment_count: 0, is_finished: true, is_original: 0,
    created_at: new Date(v.mtime).toISOString(), new_at: Math.floor(v.mtime / 1000), author: { ...AUTHOR, name: v.category },
  };
}
function paged(items, q, base) {
  const size = Math.min(Math.max(Number(q.get("size")) || 20, 1), 100);
  const page = Math.max(Number(q.get("page")) || 1, 1);
  return { items: items.slice((page - 1) * size, page * size).map((v) => card(v, base)), pagination: { page, size, total: items.length, pages: Math.ceil(items.length / size) } };
}
const emptyPage = (q) => ({ items: [], pagination: { page: Number(q.get("page")) || 1, size: Number(q.get("size")) || 20, total: 0, pages: 0 } });

async function detail(v, base) {
  const info = await probe(v.files[0]).catch(() => ({ duration: 0 }));
  return { video: { ...card(v, base), episodes: [{ ep_num: 1, title: v.title, duration: info.duration, status: 1 }], counts: { collect: 0, comment: 0, hot: 0, like: 0 }, interaction: { collected: false, liked: false }, duration: info.duration } };
}

/* ───────────── 路由（edge 信封里的 method + path） ───────────── */

async function route(method, rawPath, body, base, ctx = {}) {
  const u = new URL(rawPath, "http://x");
  const p = u.pathname, q = u.searchParams;
  const all = LIBRARY.list;
  let m;

  if (p === "/api/account/loginByPassword" || p === "/api/account/registerByPassword")
    return ok({ token: crypto.randomBytes(16).toString("hex"), user: { ...USER, username: body?.username || "nas", nickname: body?.username || "NAS" } });
  if (p === "/api/account/logout") return ok({});
  if (p === "/api/account/me") return ok({ ...USER, ...(ctx.name ? { username: ctx.name, nickname: ctx.name } : {}), ...mediaKey(base), ...(ctx.admin ? { is_admin: true } : {}) });

  if (p === "/api/videos") return ok(paged(all, q, base));
  if ((m = p.match(/^\/api\/videos\/category\/(.+)$/))) { const c = decodeURIComponent(m[1]); return ok(paged(all.filter((v) => v.category === c || v.tags.includes(c)), q, base)); }
  if ((m = p.match(/^\/api\/videos\/tag\/(.+)$/))) { const t = decodeURIComponent(m[1]); return ok(paged(all.filter((v) => v.tags.includes(t)), q, base)); }
  if (p === "/api/videos/following") return ok(emptyPage(q));
  if (p.match(/^\/api\/videos\/user\/\d+$/)) return ok(paged(all, q, base));
  if ((m = p.match(/^\/api\/videos\/(\d+)\/related$/))) {
    const cur = LIBRARY.byId.get(+m[1]);
    return ok({ items: all.filter((v) => v.id !== +m[1] && cur && v.category === cur.category).slice(0, 12).map((v) => card(v, base)) });
  }
  if (p.match(/^\/api\/videos\/(\d+)\/comments$/)) return ok({ ep: 1, items: [], pagination: { page: 1, size: 20, total: 0, pages: 0 } });
  if (p.match(/^\/api\/videos\/(\d+)\/(like|collect)$/)) return ok({ liked: method !== "DELETE", collected: method !== "DELETE" });

  if ((m = p.match(/^\/api\/videos\/(\d+)\/episodes\/(\d+)\/playback$/)) || (m = p.match(/^\/api\/videos\/(\d+)\/play$/))) {
    const v = LIBRARY.byId.get(+m[1]);
    const ep = m[2] ? +m[2] : Number(q.get("ep")) || 1;
    if (!v || ep < 1 || ep > v.files.length) return fail("影片不存在");
    const file = v.files[ep - 1];
    const info = await probe(file).catch(() => null);
    if (!info) return fail("无法读取视频信息");
    let url;
    if (canDirectPlay(file, info)) url = `${base}/media/file/${v.id}/${ep}${path.extname(file).toLowerCase()}`;
    else { await ensureHls(v, ep); url = `${base}/media/hls/${v.id}/${ep}/index.m3u8`; }
    return ok({ id: v.id, ep_num: ep, duration: info.duration, title: v.title, video_url: url, streams: { main: url } });
  }
  if ((m = p.match(/^\/api\/videos\/(\d+)$/))) { const v = LIBRARY.byId.get(+m[1]); return v ? ok(await detail(v, base)) : fail("影片不存在"); }

  if (p === "/api/search") {
    if (q.get("type") === "post") return ok(emptyPage(q));
    const kw = (q.get("q") || "").toLowerCase();
    return ok({ ...paged(all.filter((v) => v.title.toLowerCase().includes(kw) || v.tags.some((t) => t.toLowerCase().includes(kw))), q, base), keyword: q.get("q") || "" });
  }
  if (p === "/api/search/hot") return ok({ items: [...LIBRARY.categories].sort((a, b) => b.count - a.count || collator.compare(a.name, b.name)).slice(0, 8).map((c) => ({ word: c.name, heat: c.count })) });
  if ((m = p.match(/^\/api\/ranks\/(\w+)$/)))
    return ok({ type: m[1], items: all.slice(0, 20).map((v, i) => ({ rank: i + 1, video_id: v.id, title: v.title, cover: `${base}/media/cover/${v.id}.jpg`, tags: v.tags, score: v.score, cate_name: v.category, episode_count: 1, is_finished: true, metric_label: "", metric_value: 0, metrics: {} })) });
  if (p === "/api/tags") {
    // 分类 = 顶层文件夹；条目数放在 hot_score 里供客户端展示
    const groups = [{ id: 1, code: "category", name: "分类", sort: 0, tags: LIBRARY.categories.map((c, i) => ({ id: i + 1, name: c.name, slug: c.name, hot_score: c.count, sort: i })) }];
    return ok({ categories: groups });
  }
  if (p === "/api/topics") return ok({ items: [] });
  if (p.startsWith("/api/posts") || p === "/api/site/categories/post") return ok(p === "/api/site/categories/post" ? { items: [] } : emptyPage(q));
  if ((m = p.match(/^\/api\/users\/\d+(\/stats)?$/))) return ok(m[1] ? {} : USER);
  if (p.match(/^\/api\/users\/\d+\/follow$/)) return ok({ following: method !== "DELETE" });
  return fail(`未实现的接口: ${p}`);
}

/* ───────────── HTTP ───────────── */

function sendFile(req, res, file, ctype, extra = {}) {
  let st;
  try { st = fs.statSync(file); } catch { res.writeHead(404).end("not found"); return; }
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || "");
  let start = 0, end = st.size - 1, code = 200;
  if (range) {
    if (range[1]) start = +range[1];
    if (range[2]) end = Math.min(+range[2], end);
    if (!range[1] && range[2]) { start = st.size - +range[2]; end = st.size - 1; }
    if (start > end || start >= st.size) { res.writeHead(416, { "Content-Range": `bytes */${st.size}` }).end(); return; }
    code = 206;
  }
  res.writeHead(code, {
    "Content-Type": ctype, "Content-Length": end - start + 1, "Accept-Ranges": "bytes", ...extra,
    ...(code === 206 && { "Content-Range": `bytes ${start}-${end}/${st.size}` }),
  });
  if (req.method === "HEAD") return res.end();
  const stream = fs.createReadStream(file, { start, end, highWaterMark: 1 << 20 });
  res.on("close", () => stream.destroy()); // 客户端拖动进度条会中断请求：立刻停读，别白白占用网络盘带宽
  stream.on("error", () => res.destroy());
  stream.pipe(res);
}

/* 崩溃报告：应用崩溃 / 被系统杀掉后，下次打开时把系统记录的退出原因和崩溃前的诊断日志发上来。
 * 只收不给：任何已登录设备都能交，但接口不提供读取；查看靠登录服务器看 DATA_DIR/diag/ 下的文件。 */
const DIAG_DIR = path.join(DATA_DIR || CACHE_DIR, "diag");
const DIAG_MAX_BYTES = 1024 * 1024;
const DIAG_KEEP = 200;
function saveDiag(report, entry) {
  fs.mkdirSync(DIAG_DIR, { recursive: true });
  const who = String(entry?.id || "anon").replace(/[^\w-]/g, "").slice(0, 24) || "anon";
  const name = `${new Date().toISOString().replace(/[:.]/g, "-")}-${who}.json`;
  fs.writeFileSync(path.join(DIAG_DIR, name), JSON.stringify({ received: new Date().toISOString(), device: { id: entry?.id || "", name: entry?.name || "" }, report }, null, 1));
  const files = fs.readdirSync(DIAG_DIR).filter((f) => f.endsWith(".json")).sort();
  for (const f of files.slice(0, Math.max(0, files.length - DIAG_KEEP))) fs.rmSync(path.join(DIAG_DIR, f), { force: true });
  return name;
}

function sendJson(res, obj, code = 200) {
  res.writeHead(code, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }).end(JSON.stringify(obj));
}

/** 设备管理（管理员专用）：列出 / 创建 / 撤销设备连接码。创建时才返回完整的码，列表只给后 4 位。 */
function adminRoute(req, res, url, origin) {
  const p = url.pathname, q = url.searchParams;
  const reply = (data) => sendJson(res, { status: 1, data });
  try {
    if (p === "/admin/devices") return reply({ devices: listDevices(CODES_FILE).filter((d) => !d.revoked), self: req.entry.id });
    if (p === "/admin/devices/create") {
      const { code, entry } = addDevice(CODES_FILE, q.get("name"), { admin: q.get("admin") === "1" });
      invalidateCodes();
      return reply({ id: idOf(code), name: entry.name, admin: !!entry.admin, code: formatCode(code), link: joinLink(origin, code) });
    }
    if (p === "/admin/devices/code") {   // 重新查看某台设备的连接码（忘了复制的时候用，不必撤销重建）
      const id = q.get("id") || "";
      if (!/^[0-9a-f]{8}$/.test(id)) throw new Error("设备编号不正确");
      return reply({ id, ...getDeviceCode(CODES_FILE, id) });
    }
    if (p === "/admin/devices/revoke") {
      const id = q.get("id") || "";
      if (!/^[0-9a-f]{8}$/.test(id)) throw new Error("设备编号不正确");
      revokeDevice(CODES_FILE, id, { selfId: req.entry.id });
      invalidateCodes();
      return reply({ ok: true });
    }
    return sendJson(res, { status: 0, msg: "未实现的管理接口" }, 404);
  } catch (e) {
    // 业务错误也回 200：客户端经本地代理取，非 2xx 的响应体会丢，提示语（比如「不能撤销最后一个管理员」）就看不到了
    return sendJson(res, { status: 0, msg: String(e.message || e) });
  }
}

/* iPhone 设备登记（iOS Ad Hoc 测试版要先把手机的 UDID 登记到苹果开发者账号）：
 * 下载站的 enroll.mobileconfig 是「描述文件服务」，iPhone 装它时系统把 UDID 等信息（签名过的 plist）POST 到这里。
 * 不用登录（是 iOS 系统发的，带不了令牌），所以只做最少的事：限大小、限频、只记进 DATA_DIR/ios-devices.json 等人工处理；
 * 真正登记到苹果是管理员跑 scripts/ios/devices.mjs（会先列出来）。最后按协议 301 跳回下载站的说明页。 */
const IOS_DEV_FILE = DATA_DIR ? path.join(DATA_DIR, "ios-devices.json") : "";
const iosHits = new Map();
async function iosEnroll(req, res) {
  if (!IOS_DEV_FILE) return void res.writeHead(404).end("not found");
  const ip = clientIp(req), now = Date.now();
  const hits = (iosHits.get(ip) || []).filter((t) => now - t < 3600e3);
  if (hits.length >= 10) return void res.writeHead(429).end("too many");
  iosHits.set(ip, [...hits, now]);
  const chunks = []; let size = 0;
  for await (const c of req) { size += c.length; if (size > 16384) return void res.writeHead(413).end("too large"); chunks.push(c); }
  // 包在 PKCS#7 里的 plist：不验签名，直接找明文字段
  const body = Buffer.concat(chunks).toString("latin1");
  const field = (k) => (new RegExp(`<key>${k}</key>\\s*<string>([^<]{1,80})</string>`).exec(body) || [])[1] || "";
  const udid = field("UDID");
  if (!/^[0-9A-Fa-f-]{24,40}$/.test(udid)) return void res.writeHead(400).end("bad request");
  let list = [];
  try { list = JSON.parse(fs.readFileSync(IOS_DEV_FILE, "utf8")); } catch {}
  if (!list.some((d) => d.udid === udid)) {
    if (list.length >= 300) return void res.writeHead(507).end("full");
    const clean = (v) => Buffer.from(v, "latin1").toString("utf8").replace(/[^\p{L}\p{N} .,_'’-]/gu, "").slice(0, 60);
    list.push({ udid, product: clean(field("PRODUCT")), version: clean(field("VERSION")), name: clean(field("DEVICE_NAME")), at: new Date().toISOString(), ip });
    fs.writeFileSync(IOS_DEV_FILE + ".tmp", JSON.stringify(list, null, 2));
    fs.renameSync(IOS_DEV_FILE + ".tmp", IOS_DEV_FILE);
    console.log(`[ios] 新设备等待登记：${field("PRODUCT")} ${udid.slice(0, 8)}…`);
  }
  res.writeHead(301, { Location: "https://get.infer.ing/ios-registered.html" }).end();
}

/* 首次设置页：新装的服务器第一次启动时自动建了第一个管理员设备（见文件末尾），把它的连接码做成二维码放在
 * http://<服务器>:<端口>/setup，用手机相机一扫就能连上，不用去翻容器日志。
 * 只在「第一个管理员还没登录过」时开放（DATA_DIR/setup-pending 记着它的编号，它一登录就删掉），
 * 且只对局域网 / 本机直连的请求开放：经过反向代理或 Cloudflare Tunnel 来的（带转发头）、公网地址来的一律看不到码。 */
const JOIN_BASE = "https://get.infer.ing/join";
const SETUP_FILE = DATA_DIR ? path.join(DATA_DIR, "setup-pending") : "";
const setupPending = () => { try { return fs.readFileSync(SETUP_FILE, "utf8").trim(); } catch { return ""; } };
const isPrivateIp = (ip) => {
  ip = String(ip || "").replace(/^::ffff:/, "");
  return ip === "::1" || /^127\./.test(ip) || /^10\./.test(ip) || /^192\.168\./.test(ip) || /^172\.(1[6-9]|2\d|3[01])\./.test(ip) || /^169\.254\./.test(ip) || /^f[cd][0-9a-f]{2}:/i.test(ip) || /^fe80:/i.test(ip);
};
const directLan = (req) => !req.headers["cf-connecting-ip"] && !req.headers["x-forwarded-for"] && !req.headers["x-real-ip"] && !req.headers.forwarded && isPrivateIp(req.socket.remoteAddress);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const joinLink = (server, code) => `${JOIN_BASE}#s=${encodeURIComponent(server)}&c=${normCode(code)}`;
function setupPage(req, res, origin) {
  const page = (body) => void res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Frame-Options": "DENY", "Referrer-Policy": "no-referrer" }).end(
    `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>服务器设置</title>` +
    `<style>body{font:16px/1.6 system-ui,sans-serif;max-width:560px;margin:40px auto;padding:0 20px;color:#1d1d1f}h1{font-size:24px}code{font-size:20px;letter-spacing:1px;background:#f2f2f2;padding:2px 8px;border-radius:6px}.qr{width:240px;height:240px;margin:16px 0}.note{color:#666;font-size:14px}a{color:#0a66c2}</style>${body}</html>`);
  const id = setupPending();
  if (!id) return page(`<h1>服务器已在运行</h1><p>设置已完成。添加新设备：在已连接的 App 里打开「我的 → 设置 → 设备管理」。</p>`);
  if (!directLan(req)) return page(`<h1>请在局域网里打开</h1><p>为了安全，管理员连接码只给同一局域网里直接访问的浏览器看。请用和服务器同一网络的电脑或手机打开 <b>http://&lt;服务器的局域网 IP&gt;:&lt;端口&gt;/setup</b>。</p>`);
  let code;
  try { code = getDeviceCode(CODES_FILE, id).code; } catch { return page(`<h1>服务器已在运行</h1><p>第一个管理员设备已被撤销。命令行可以重新创建：<br><code style="font-size:14px">node codes.mjs add 管理员 --admin</code></p>`); }
  const local = /^(localhost|127\.|\[::1\])/.test(String(req.headers.host || ""));
  const link = joinLink(origin, code);
  page(`<h1>服务器装好了</h1><p>用手机相机扫这个码，按提示装好 App 后会自动连上这台服务器（第一台设备是管理员）。</p>` +
    (local ? `<p class="note"><b>注意：</b>你是用 localhost 打开的，手机连不上这个地址。请换成服务器的局域网 IP 打开这一页再扫，比如 http://192.168.1.10:${esc(String(req.headers.host).split(":")[1] || PORT)}/setup。</p>` : "") +
    `<div class="qr">${qrSvg(link)}</div>` +
    `<p>电脑上：装好 App 后在首屏粘贴这个链接：<br><a href="${esc(link)}">${esc(link)}</a></p>` +
    `<p>或者手动填写：服务器 <code style="font-size:15px">${esc(origin)}</code> 连接码 <code>${esc(code)}</code></p>` +
    `<p class="note">第一台设备连上后这一页就关闭。之后在 App 的「设备管理」里给家人和其它设备生成邀请。</p>`);
}

const server = http.createServer(async (req, res) => {
  const proto = String(req.headers["x-forwarded-proto"] || "http").split(",")[0].trim();
  const origin = `${proto}://${req.headers.host}`;
  let base = origin;
  const url = new URL(req.url, origin);
  try {
    if (req.method === "POST" && url.pathname === "/ios/enroll") return await iosEnroll(req, res);
    if (AUTH_ON && req.method === "GET" && (url.pathname === "/setup" || (url.pathname === "/" && /text\/html/.test(req.headers.accept || "")))) return setupPage(req, res, origin);
    if (AUTH_ON && url.pathname !== "/health") {
      const ip = clientIp(req);
      const deny = (code, msg) => void res.writeHead(code, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }).end(JSON.stringify({ status: 0, msg }));
      const pre = /^\/k\/([^/]+)(\/.*)?$/.exec(url.pathname);
      let sess = sessionFor(bearer(req));
      if (!sess && pre) { sess = sessionFor(decodeURIComponent(pre[1])); if (sess) url.pathname = pre[2] || "/"; }
      const isLogin = req.method === "POST" && url.pathname === "/api/edge/request";
      // 没令牌的请求只是被拒绝，不计入「猜密码」：客户端启动时的几个未登录请求不能把自己锁在门外。
      // 只有登录时输错连接码才计数（见下面的登录分支）；已登录的设备永远不受限流影响。
      if (!sess && !isLogin) return deny(401, "未授权");
      if (sess) base = `${origin}/k/${sess}`;
      req.session = sess;
      req.entry = sess ? codes().bySession.get(sess) : null;
      req.authed = !!sess;
      req.clientIp = ip;
    }
    // 管理员接口（GET + JSON，和 /sub、/library 一样走路径前缀令牌）：只有标记为管理员的设备能用
    if (url.pathname.startsWith("/admin/")) {
      if (!AUTH_ON) return void res.writeHead(404).end("not found");
      if (!req.entry?.admin) return sendJson(res, { status: 0, msg: "需要管理员权限" }, 403);
      return adminRoute(req, res, url, origin);
    }
    if (req.method === "POST" && url.pathname === "/diag/report") {
      if (AUTH_ON && !req.authed) return sendJson(res, { status: 0, msg: "未授权" }, 401);
      const chunks = []; let size = 0;
      for await (const c of req) {
        size += c.length;
        if (size > DIAG_MAX_BYTES) return sendJson(res, { status: 0, msg: "报告太大" }, 413);
        chunks.push(c);
      }
      let report;
      try { report = JSON.parse(Buffer.concat(chunks).toString() || "null"); } catch { return sendJson(res, { status: 0, msg: "报告不是 JSON" }, 400); }
      if (!report || typeof report !== "object") return sendJson(res, { status: 0, msg: "报告为空" }, 400);
      const name = saveDiag(report, req.entry);
      console.log(`[diag] 收到崩溃报告 ${name}`);
      return sendJson(res, { status: 1, data: { ok: true } });
    }
    if (req.method === "POST" && url.pathname === "/api/edge/request") {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const env = JSON.parse(Buffer.concat(chunks).toString() || "{}");
      let body = null;
      if (env.body) try { body = JSON.parse(Buffer.from(env.body, "base64").toString()); } catch {}
      if (AUTH_ON && !req.authed) {
        // 未带令牌的信封只允许登录；口令 = 设备连接码
        const lp = String(env.path || "").split("?")[0];
        const isLoginPath = lp === "/api/account/loginByPassword";
        res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
        if (isLoginPath && blocked(req.clientIp)) { res.end(JSON.stringify(fail("尝试次数过多，请 10 分钟后再试"))); return; }
        const sess = isLoginPath ? sessionForPassword(body?.password) : "";
        if (sess) {
          const pend = setupPending();
          if (pend && codes().bySession.get(sess)?.id === pend) fs.rmSync(SETUP_FILE, { force: true });   // 第一台设备连上了：关闭首次设置页
          const name = codes().bySession.get(sess)?.name || body?.username || "NAS";
          res.end(JSON.stringify(ok({ token: sess, user: { ...USER, username: name, nickname: name, media_key: sess, ...(codes().bySession.get(sess)?.admin ? { is_admin: true } : {}) } })));
        } else {
          if (isLoginPath) noteFail(req.clientIp);   // 只有输错连接码才计数
          res.end(JSON.stringify(fail(isLoginPath ? "连接码不正确" : "未授权")));
        }
        return;
      }
      const t0 = Date.now();
      const out = await route((env.method || "GET").toUpperCase(), env.path || "/", body, base, { admin: !!req.entry?.admin, name: req.entry?.name }).catch((e) => { console.error(e); return fail(String(e.message || e)); });
      const ms = Date.now() - t0;
      if (ms > 500 || process.env.VERBOSE) console.log(`[api] ${env.method} ${env.path} -> ${out.status} ${ms}ms`);
      res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" }).end(JSON.stringify(out));
      return;
    }
    let m;
    if ((m = url.pathname.match(/^\/media\/cover\/(\d+)\.jpg$/))) {
      const v = LIBRARY.byId.get(+m[1]);
      if (!v) return void res.writeHead(404).end();
      const f = await coverPath(v);
      const ext = path.extname(f).toLowerCase();
      return sendFile(req, res, f, ext === ".png" ? "image/png" : ext === ".webp" ? "image/webp" : "image/jpeg", { "Cache-Control": "public, max-age=86400" });
    }
    if ((m = url.pathname.match(/^\/media\/file\/(\d+)\/(\d+)\.(mp4|m4v|mov)$/))) {
      const v = LIBRARY.byId.get(+m[1]);
      const file = v?.files[+m[2] - 1];
      if (!file) return void res.writeHead(404).end();
      return sendFile(req, res, file, m[3] === "mov" ? "video/quicktime" : "video/mp4", { "Cache-Control": "no-store" });
    }
    if ((m = url.pathname.match(/^\/media\/file\/(\d+)\/(\d+)\.(mp4|m4v|mov)$/))) {
      // 原文件直连：sendFile 支持 Range，客户端拖动进度条直接按字节取
      const v = LIBRARY.byId.get(+m[1]);
      const file = v?.files[+m[2] - 1];
      if (!file) return void res.writeHead(404).end();
      return sendFile(req, res, file, m[3] === "mov" ? "video/quicktime" : "video/mp4", { "Cache-Control": "no-store" });
    }
    if ((m = url.pathname.match(/^\/media\/hls\/(\d+)\/(\d+)\/(index\.m3u8|seg_\d+\.ts)$/))) {
      const file = path.join(CACHE_DIR, "hls", m[1], m[2], m[3]);
      const isList = m[3].endsWith(".m3u8");
      // 安卓客户端的 hls.js 直接跨域来取（不经应用内代理）：给 CORS 头。鉴权靠路径里的会话令牌，不用 Cookie，所以 * 就够
      const cors = { "Access-Control-Allow-Origin": "*" };
      if (!isList) {
        // 按需转码的片子：这一段还没有就让转码跳到这里，等它出来（拖到任意位置都能播）
        const v = LIBRARY.byId.get(+m[1]);
        const n = Number(/seg_(\d+)\.ts/.exec(m[3])[1]);
        if (v && readMark(path.dirname(file))) {
          if (n >= (readMark(path.dirname(file))?.total ?? 0)) return void res.writeHead(404, cors).end("not found");
          const ready = await odSegment(v, +m[2], n);
          if (!ready) return void res.writeHead(503, { ...cors, "Retry-After": "2", "Cache-Control": "no-store" }).end("segment not ready");
        }
      }
      return sendFile(req, res, file, isList ? "application/vnd.apple.mpegurl" : "video/mp2t", { ...cors, "Cache-Control": isList ? "no-store" : "public, max-age=86400, immutable" });
    }
    // 片库接口（GET + JSON）：客户端定期查 status，version 变了就刷新列表；ids 用来剔除已经不存在的视频
    if (url.pathname === "/library/status") return sendJson(res, libraryStatus());
    if (url.pathname === "/library/ids") return sendJson(res, { version: LIBRARY.version, ids: LIBRARY.list.map((v) => v.id) });
    if (url.pathname === "/library/refresh") { await scan(); return sendJson(res, libraryStatus()); }
    // 字幕接口：全是 GET + JSON，客户端经本地代理 /seg 访问
    if (url.pathname === "/sub/capabilities") return sendJson(res, subs.capabilities());
    if ((m = url.pathname.match(/^\/sub\/(\d+)\/(\d+)\/(status|start|cancel|remove|cues\.json)$/))) {
      const id = +m[1], ep = +m[2];
      if (!LIBRARY.byId.get(id)) return sendJson(res, { state: "error", message: "影片不存在" }, 404);
      switch (m[3]) {
        case "status": return sendJson(res, subs.status(id, ep));
        case "start": return sendJson(res, subs.start(id, ep, { lang: url.searchParams.get("lang") || "auto", force: url.searchParams.get("force") === "1" }));
        case "cancel": return sendJson(res, subs.cancel(id, ep));
        case "remove": return sendJson(res, subs.remove(id, ep));
        default: { const doc = subs.cues(id, ep); return doc ? sendJson(res, doc) : sendJson(res, { state: "idle" }, 404); }
      }
    }
    if (url.pathname === "/" || url.pathname === "/health") return void res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" }).end((AUTH_ON ? "ok\n" : `Hazel server: ${LIBRARY.list.length} videos, ${LIBRARY.categories.length} categories\n`));
    res.writeHead(404).end("not found");
  } catch (e) {
    console.error(e);
    if (!res.headersSent) res.writeHead(500);
    res.end(String(e.message || e));
  }
});
// 客户端（reqwest）会复用空闲连接；Node 默认 5 秒就关闭空闲连接，会撞上「复用到刚被关的连接」而失败重试，表现为偶发卡顿
server.keepAliveTimeout = 120_000;
server.headersTimeout = 125_000;
server.requestTimeout = 0;

// 退出时带走所有 ffmpeg 子进程（被 SIGSTOP 暂停的也要杀掉，否则会变成孤儿进程一直占着文件）
const killJobs = () => { subs.shutdown(); for (const j of hlsJobs.values()) try { j.proc?.kill("SIGKILL"); } catch {} for (const k of [...odJobs.keys()]) odStop(k); };
for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(sig, () => { killJobs(); process.exit(0); });
process.on("exit", killJobs);

// 由桌面应用拉起时：应用退出（包括崩溃）后自己也退出，避免留下孤儿进程
if (envOf("PARENT_PID")) {
  const parent = Number(envOf("PARENT_PID"));
  setInterval(() => { try { process.kill(parent, 0); } catch { killJobs(); process.exit(0); } }, 2000).unref();
}

// 第一次启动、还没有任何设备：自动建第一个管理员设备，连接码打印到日志，同时在 /setup 页面给出二维码（见 setupPage）
if (CODES_FILE && listDevices(CODES_FILE).filter((d) => !d.revoked).length === 0) {
  const { code } = addDevice(CODES_FILE, "管理员", { admin: true });
  if (SETUP_FILE) fs.writeFileSync(SETUP_FILE, idOf(code), { mode: 0o600 });
  const bar = "═".repeat(52);
  const pub = envOf("PUBLIC_URL") || "";
  console.log(`\n${bar}\n  还没有设备，已创建第一个管理员设备。\n\n      连接码：${formatCode(code)}\n\n  最方便：在局域网里用浏览器打开  http://<这台机器的 IP>:<端口>/setup\n  用手机扫页面上的二维码。` +
    (pub ? `\n  或者在 App 首屏粘贴：${joinLink(pub, code)}` : "") +
    `\n  忘了这个码：docker compose exec hazel node codes.mjs show 管理员\n${bar}\n`);
}

await scan();
setInterval(() => scan().catch(console.error), 5 * 60 * 1000).unref(); // 网络盘上不监听目录变化，只定时重扫（5 分钟；扫描只读目录，不影响播放）
evictSoon();
prewarm().catch(console.error);
server.listen(PORT, "0.0.0.0", () => console.log(`[http] 监听 0.0.0.0:${PORT}，客户端接入地址填 http://<本机IP>:${PORT}`));
