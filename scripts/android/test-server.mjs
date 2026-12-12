#!/usr/bin/env node
// 合成测试服务器：生成一批无害的测试视频（带画面标题和计时），起真实的 nas-backend，并创建「普通设备」和「管理员设备」两个连接码。
// 给安卓 / iOS 模拟器里的盲测用——不碰真实片库。模拟器里用 http://10.0.2.2:<端口> 访问（iOS 模拟器用 http://127.0.0.1:<端口>）。
//   node scripts/android/test-server.mjs [--port 18080]      Ctrl-C 结束；连接码写进 /tmp/hazel-test-server.json
//   --quick：只生成两部短片（CI 里桌面版冒烟测试用）  --info <路径>：连接码写到别处（Windows 上没有 /tmp）
import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const port = Number(process.argv[process.argv.indexOf("--port") + 1]) || 18080;
const quick = process.argv.includes("--quick");
const infoPath = process.argv.includes("--info") ? process.argv[process.argv.indexOf("--info") + 1] : "/tmp/hazel-test-server.json";
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hazel-testlib-"));
const media = path.join(dir, "media"), data = path.join(dir, "data");

// [分类, 标题, 秒数, 背景色, 容器]
const FILMS = [
  ["旅行", "海边日落", 40, "0x2b6cb0", "mp4"], ["旅行", "雪山徒步", 35, "0x2f855a", "mp4"], ["旅行", "城市夜景", 30, "0x553c9a", "mp4"],
  ["美食", "家常红烧肉", 45, "0xc05621", "mp4"], ["美食", "手冲咖啡入门", 25, "0x744210", "mp4"],
  ["音乐", "吉他独奏", 50, "0x97266d", "mp4"], ["音乐", "钢琴小品", 30, "0x2c5282", "mkv"],   // mkv 走 HLS 封装路径
  ["动画", "小猫学走路", 20, "0xd69e2e", "mp4"], ["动画", "会飞的纸飞机", 28, "0x319795", "mp4"],
];
// 画面上写标题和计时要 drawtext 滤镜（Homebrew 的 ffmpeg 没带），没有就只出纯色画面
const hasDrawtext = (() => { try { return execFileSync("ffmpeg", ["-hide_banner", "-filters"], { encoding: "utf8" }).includes(" drawtext "); } catch { return false; } })();
const font = hasDrawtext && ["/System/Library/Fonts/PingFang.ttc", "/System/Library/Fonts/STHeiti Medium.ttc", "/System/Library/Fonts/Hiragino Sans GB.ttc"].find((f) => fs.existsSync(f));
if (quick) FILMS.splice(2);
for (const [cate, title, secs, color, ext] of FILMS) {
  const d = path.join(media, cate); fs.mkdirSync(d, { recursive: true });
  const out = path.join(d, `${title}.${ext}`);
  const text = `${title.replace(/[':\\]/g, "")}`;
  const vf = font
    ? `drawtext=fontfile='${font}':text='${text}':fontsize=44:fontcolor=white:x=(w-tw)/2:y=h/3,drawtext=fontfile='${font}':text='%{eif\\:t\\:d}s':fontsize=64:fontcolor=white:x=(w-tw)/2:y=h/2`
    : "null";
  execFileSync("ffmpeg", ["-y", "-v", "error", "-f", "lavfi", "-i", `color=c=${color}:s=640x360:r=25:d=${secs}`, "-f", "lavfi", "-i", `sine=frequency=440:duration=${secs}`,
    "-vf", vf, "-c:v", "libx264", "-pix_fmt", "yuv420p", "-g", "25", "-c:a", "aac", "-shortest", ...(ext === "mp4" ? ["-movflags", "+faststart"] : []), out]);
}
// 一部需要重编码的长片（20 分钟，mpeg4 + mp2，浏览器不能直接播）：用来测「拖到任意位置」——服务端按需转码
if (!quick) {
  const d = path.join(media, "纪录片"); fs.mkdirSync(d, { recursive: true });
  const vf = font ? `drawtext=fontfile='${font}':text='长纪录片':fontsize=40:fontcolor=white:x=(w-tw)/2:y=h/3,drawtext=fontfile='${font}':text='%{eif\\:t/60\\:d}分%{eif\\:mod(t\\,60)\\:d}秒':fontsize=56:fontcolor=white:x=(w-tw)/2:y=h/2` : "null";
  execFileSync("ffmpeg", ["-y", "-v", "error", "-f", "lavfi", "-i", "color=c=0x1a365d:s=640x360:r=15:d=1200", "-f", "lavfi", "-i", "sine=frequency=330:duration=1200",
    "-vf", vf, "-c:v", "mpeg4", "-q:v", "8", "-c:a", "mp2", "-b:a", "64k", "-shortest", path.join(d, "长纪录片.avi")]);
}
// 一部带中文 + 原文双语字幕的片子（同目录 .srt，应用会自动读取）
const srt = (lines) => lines.map(([a, b, t], i) => `${i + 1}\n${a} --> ${b}\n${t}\n`).join("\n");
fs.writeFileSync(path.join(media, "旅行", "海边日落.zh.srt"), srt([["00:00:01,000", "00:00:04,000", "你好，欢迎来到海边"], ["00:00:05,000", "00:00:09,000", "夕阳正在慢慢落下"]]));
fs.writeFileSync(path.join(media, "旅行", "海边日落.en.srt"), srt([["00:00:01,000", "00:00:04,000", "Hello, welcome to the beach"], ["00:00:05,000", "00:00:09,000", "The sun is slowly setting"]]));

const env = { ...process.env, DATA_DIR: data, MEDIA_DIR: media, PORT: String(port) };
delete env.HAZEL_TOKEN; delete env.HAZEL_CODES;
const srv = spawn("node", [path.join(root, "nas-backend/server.mjs")], { env, stdio: ["ignore", "pipe", "pipe"] });
let log = ""; srv.stdout.on("data", (d) => (log += d)); srv.stderr.on("data", (d) => (log += d));
const stop = () => { srv.kill("SIGKILL"); fs.rmSync(dir, { recursive: true, force: true }); process.exit(0); };
process.on("SIGINT", stop); process.on("SIGTERM", stop);
for (let i = 0; i < 200; i++) { try { if ((await fetch(`http://127.0.0.1:${port}/health`)).ok) break; } catch {} await new Promise((r) => setTimeout(r, 100)); }
const admin = /连接码：([0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4})/.exec(log)?.[1];
if (!admin) { console.error("没有拿到管理员连接码：\n" + log); stop(); }
const codesCli = (...a) => execFileSync("node", [path.join(root, "nas-backend/codes.mjs"), ...a], { env: { ...env, HAZEL_CODES: path.join(data, "codes.json") }, encoding: "utf8" });
const user = /([0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4})/.exec(codesCli("add", "普通测试设备"))[1];
const info = { port, server: `http://10.0.2.2:${port}`, adminCode: admin, userCode: user, films: [...FILMS.map((f) => f[1]), ...(quick ? [] : ["长纪录片"])], dir };
fs.writeFileSync(infoPath, JSON.stringify(info, null, 2));
console.log(JSON.stringify(info, null, 2) + "\n测试服务器已就绪，Ctrl-C 结束。");
