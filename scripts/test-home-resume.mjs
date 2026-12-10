// 重新打开应用：首页回到上次看的那部、停在上次的位置，并保持暂停（点一下才继续）。
// 本地浏览器 fixture（Tauri IPC mock），需要 ffmpeg 生成测试视频、本机有 Chrome（或 BROWSER_EXECUTABLE）。
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import { chromium } from "playwright-core";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const chrome = process.env.BROWSER_EXECUTABLE || (process.platform === "darwin" ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" : undefined);
const tmp = await mkdtemp(join(tmpdir(), "hghubx-mobile-"));
const clip = join(tmp, "clip.mp4");
execFileSync("ffmpeg", ["-y", "-v", "error", "-f", "lavfi", "-i", "testsrc=duration=60:size=640x360:rate=25", "-f", "lavfi", "-i", "sine=duration=60",
  "-c:v", "libx264", "-pix_fmt", "yuv420p", "-g", "25", "-c:a", "aac", "-movflags", "+faststart", clip]);
const media = await readFile(clip);

let vite, browser;
const pageErrors = [];
try {
  vite = await createServer({ root, server: { host: "127.0.0.1", port: 0 }, logLevel: "error", optimizeDeps: { entries: ["tests/home-queue.html"] } });
  await vite.listen();
  const origin = vite.resolvedUrls.local[0];
  browser = await chromium.launch({ headless: true, executablePath: chrome });
  const ctx = await browser.newContext({
    viewport: { width: 390, height: 780 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2,
    userAgent: "Mozilla/5.0 (Linux; Android 14; Pixel 6) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Mobile Safari/537.36",
  });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => pageErrors.push(e.message));
  await page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin === new URL(origin).origin) return route.continue();
    if (url.hostname === "hg.localhost" && url.pathname === "/seg") {
      const m = /^bytes=(\d+)-(\d*)$/.exec(route.request().headers().range || "");
      const start = m ? Number(m[1]) : 0;
      const end = m && m[2] ? Math.min(Number(m[2]), media.length - 1) : media.length - 1;
      return route.fulfill({ status: m ? 206 : 200, body: media.subarray(start, end + 1),
        headers: { "Content-Type": "video/mp4", "Accept-Ranges": "bytes", "Access-Control-Allow-Origin": "*", ...(m ? { "Content-Range": `bytes ${start}-${end}/${media.length}` } : {}) } });
    }
    return route.abort();
  });

  // 模拟「上次看到 205 号片 20 秒处」：存进本地存储后启动
  await page.addInitScript(() => {
    const key = "app_data_v1:default:library"; // = appDataKey("default")
    localStorage.setItem(key, JSON.stringify({ history: [{ id: 205, ep: 1, t: 20, dur: 60, at: Date.now() }] }));
  });
  await page.goto(`${origin}tests/home-queue.html?narrow=1`);
  await page.waitForFunction(() => { const v = document.querySelector("video"); return v && v.readyState >= 2 && v.duration > 50; }, null, { timeout: 20000 });
  await page.waitForTimeout(1500);
  const state = await page.evaluate(() => {
    const v = document.querySelector("video");
    const sec = [...document.querySelectorAll(".snap-y section")].find((x) => { const r = x.getBoundingClientRect(); return r.top > -5 && r.top < 400; });
    return { paused: v.paused, t: v.currentTime, film: Number(/Film (\d+)/.exec(sec?.textContent || "")?.[1]) };
  });
  assert.equal(state.film, 205, "重新打开回到上次看的那部（205）");
  assert.ok(state.t > 18 && state.t < 23, `停在上次的位置（约 20 秒）：${state.t}`);
  assert.equal(state.paused, true, "仍然是暂停状态，点一下才继续");
  assert.deepEqual(pageErrors, [], `页面不应抛错：${pageErrors.join(" | ")}`);
  console.log("home-resume: all checks passed");
} finally {
  await browser?.close();
  await vite?.close();
  await rm(tmp, { recursive: true, force: true });
}
