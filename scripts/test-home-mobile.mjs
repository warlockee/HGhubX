// 手机端（Android UA + 触摸 + 窄屏）：点画面播放 / 暂停、播放界面有「当前 / 总时长」、片库抽屉点片后关闭并开始播、
// 当前在播的片带标记且「＋」不入队、进度条两端往里缩（避开系统边缘返回手势）。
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

  await page.goto(`${origin}tests/home-queue.html?narrow=1`);
  await page.waitForFunction(() => { const v = document.querySelector("video"); return v && v.readyState >= 2 && v.duration > 50; }, null, { timeout: 20000 });
  const video = () => page.evaluate(() => { const v = document.querySelector("video"); return { paused: v.paused, t: v.currentTime }; });
  const settle = (ms = 400) => page.waitForTimeout(ms);
  const drawer = page.locator('aside[aria-label="片库与队列"]');

  // 刚打开：停在第一帧；播放界面有「当前 / 总时长」
  await settle(800);
  assert.equal((await video()).paused, true, "手机上同样是启动时停在第一帧");
  const timeLabel = () => page.getByLabel("播放时间").first().innerText();
  assert.match(await timeLabel(), /^0?0:00\s*\/\s*0?1:(00|30)$/, "播放界面显示 当前 / 总时长：" + await timeLabel());
  // 抽屉手机上默认收起（不盖住画面）；右边缘没有会盖住「评论」的把手
  assert.equal(await drawer.getAttribute("aria-hidden"), "true", "手机上抽屉默认是收起的");
  assert.equal(await page.locator("[data-grip]").count(), 0, "手机上没有右缘把手（它会盖住右侧按钮）");

  // 点一下画面 = 播放；再点一下 = 暂停（不需要学双击）
  await page.touchscreen.tap(195, 330);
  await page.waitForFunction(() => !document.querySelector("video").paused, null, { timeout: 5000 }).catch(() => { throw new Error("点一下画面应该开始播放"); });
  await settle(1600);
  assert.doesNotMatch(await timeLabel(), /^0?0:00\s*\//, "播放中当前时间在走：" + await timeLabel());
  // 发烫：播放时不能有一直在跑的动画（封面占位闪光只闪几轮就停），进度动画只有当前这一屏的那一份，而且不动 width / left（会触发排版）
  await settle(6500);
  const anims = await page.evaluate(() => document.getAnimations().filter((a) => a.playState === "running").map((a) => ({
    name: a.animationName || "transition:" + a.transitionProperty, iter: a.effect.getTiming().iterations })));
  assert.equal(anims.filter((a) => a.iter === Infinity).length, 0, "播放时没有无限循环的动画：" + JSON.stringify(anims));
  assert.ok(anims.filter((a) => /transition:(width|left)/.test(a.name)).length === 0, "进度条不用 width / left 做动画：" + JSON.stringify(anims));
  assert.ok(anims.filter((a) => a.name === "transition:transform").length <= 2, "进度条动画只有当前这一屏的：" + JSON.stringify(anims));
  await page.touchscreen.tap(195, 330);
  await page.waitForFunction(() => document.querySelector("video").paused, null, { timeout: 5000 }).catch(() => { throw new Error("再点一下画面应该暂停"); });

  // 双击右半边 = 快进 10 秒、左半边 = 快退 10 秒；双击不会被当成两次单击（不会切换播放 / 暂停）
  const vt = () => page.evaluate(() => document.querySelector("video").currentTime);
  const near = async (want, msg) => {
    await page.waitForFunction((w) => Math.abs(document.querySelector("video").currentTime - w) < 1.5, want, { timeout: 4000 })
      .catch(async () => { throw new Error(`${msg}：期望 ≈${want.toFixed(1)}s，实际 ${(await vt()).toFixed(1)}s`); });
  };
  const t0 = await vt();
  await page.touchscreen.tap(300, 330); await page.touchscreen.tap(300, 330); await settle(500);
  await near(t0 + 10, "双击右边应快进 10 秒");
  assert.equal((await video()).paused, true, "双击不应触发单击的播放 / 暂停");
  await page.touchscreen.tap(300, 330); await settle(450);
  await near(t0 + 20, "双击之后在同一边再点一下，接着快进 10 秒");
  assert.equal((await video()).paused, true, "连点快进时也不应触发播放 / 暂停");
  await settle(700);
  await page.touchscreen.tap(90, 330); await page.touchscreen.tap(90, 330); await settle(500);
  await near(t0 + 10, "双击左边应快退 10 秒");
  assert.equal((await video()).paused, true, "双击左边也不切换播放 / 暂停");
  await settle(700);
  // 横滑：手指往右滑 = 快进、往左滑 = 快退（用户实测后要求的方向）
  const cdp = await page.context().newCDPSession(page);
  const swipe = async (x0, x1, y = 330) => {
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: x0, y }] });
    for (let i = 1; i <= 6; i++) { await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: x0 + ((x1 - x0) * i) / 6, y }] }); await settle(16); }
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await settle(400);
  };
  await swipe(90, 300);
  await near(t0 + 20, "往右滑应快进 10 秒");
  await swipe(300, 90);
  await near(t0 + 10, "往左滑应快退 10 秒");
  assert.equal((await video()).paused, true, "横滑不切换播放 / 暂停");
  await settle(400);

  // 上下滑的「残影」：非当前的每一屏都要显示它自己那部的封面，不能显示当前在播那部的
  const covers = await page.evaluate(() => {
    const secs = [...document.querySelectorAll(".snap-y section")];
    const act = secs.find((x) => x.querySelector("video"));
    const cur = Number(/Film (\d+)/.exec(act?.textContent || "")?.[1]);
    return { cur, others: secs.filter((x) => x !== act).map((x) => x.querySelector("img")?.getAttribute("src") || "") };
  });
  assert.ok(covers.cur > 0 && covers.others.length > 0, "找到当前在播的一屏和其它屏：" + JSON.stringify(covers));
  assert.ok(covers.others.every((src) => !src.includes(`cover-${covers.cur}.`)), "其它屏不能显示当前在播那部的封面：" + JSON.stringify(covers));
  assert.equal(new Set(covers.others.filter(Boolean)).size, covers.others.filter(Boolean).length, "每一屏的封面各不相同：" + JSON.stringify(covers));

  // 进度条两端往里缩：贴边的拖动会被系统当成「返回」手势退出应用
  const bars = await page.locator(".mx-7").evaluateAll((els) => els.map((e) => { const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width }; }));
  const bar = bars.find((b) => b.y > 0 && b.y < 780); // 当前这一屏的那根
  assert.ok(bar && bar.x >= 24 && bar.x + bar.width <= 390 - 24, `进度条离屏幕边缘至少 24px：${JSON.stringify(bar)}`);

  // 打开抽屉（左上角「片库」）：实心背景；当前在播的带标记；点「＋」不入队
  await page.getByRole("button", { name: "片库与队列" }).click(); await settle(500);
  assert.equal(await drawer.getAttribute("aria-hidden"), "false", "点「片库」展开抽屉");
  const nowId = await page.evaluate(() => { const sec = [...document.querySelectorAll(".snap-y section")].find((x) => { const r = x.getBoundingClientRect(); return r.top > -5 && r.top < 400; }); return Number(/Film (\d+)/.exec(sec?.textContent || "")?.[1]); });
  const others = [201, 202, 203, 204, 205, 206].filter((n) => n !== nowId);
  assert.ok(await drawer.locator("div.group", { hasText: `Film ${nowId}` }).getByText("正在播放").isVisible(), "当前在播的片带「正在播放」");
  await drawer.locator("div.group", { hasText: `Film ${nowId}` }).getByRole("button", { name: "加入队列" }).click(); await settle(200);
  assert.doesNotMatch(await drawer.innerText(), /队列 · 1/, "当前这部点「＋」不入队");
  // 加一部、再点一次就拿掉
  await drawer.locator("div.group", { hasText: `Film ${others[0]}` }).getByRole("button", { name: "加入队列" }).click(); await settle(200);
  assert.match(await drawer.innerText(), /队列 · 1/);
  await drawer.locator("div.group", { hasText: `Film ${others[0]}` }).getByRole("button", { name: "从队列移除" }).click(); await settle(200);
  assert.doesNotMatch(await drawer.innerText(), /队列 · 1/, "再点一次「＋」拿掉");

  // 点一行 = 立即播放，并且抽屉自己收起来（不然用户以为点了没反应）
  await drawer.locator("div.group", { hasText: `Film ${others[1]}` }).locator("button[title='立即播放']").click();
  await page.waitForFunction(() => document.querySelector('aside[aria-label="片库与队列"]').getAttribute("aria-hidden") === "true", null, { timeout: 4000 })
    .catch(() => { throw new Error("手机上点片后抽屉应该收起"); });
  await page.waitForFunction(() => !document.querySelector("video").paused, null, { timeout: 8000 }).catch(() => { throw new Error("点片后应该直接播放"); });

  // 全屏：点一下在「显示 / 隐藏」控件之间切换（以前按下时 wake、抬起时又隐藏，点多少次都叫不回来）；播完点一下重播
  await page.getByRole("button", { name: "收起" }).click().catch(() => {});   // 先把可能开着的抽屉收起
  await settle(500);
  await page.getByRole("button", { name: "全屏" }).first().click(); await settle(1200);
  const exitVisible = () => page.getByRole("button", { name: "退出全屏" }).isVisible().catch(() => false);
  assert.equal(await exitVisible(), true, "进入全屏时控件是显示的");
  const seq = [];
  for (let i = 0; i < 4; i++) { await page.touchscreen.tap(195, 390); await settle(500); seq.push(await exitVisible()); }
  assert.deepEqual(seq, [false, true, false, true], "全屏里每点一下，控件在隐藏 / 显示之间交替：" + seq.join(","));
  // 全屏里暂停着：点一下画面就播放（画面中央的大播放图标点了要有用），而不是只切换控件
  await page.evaluate(() => document.querySelector("video").pause());
  await page.waitForFunction(() => document.querySelector("video").paused);
  await page.touchscreen.tap(195, 390);
  await page.waitForFunction(() => !document.querySelector("video").paused, null, { timeout: 5000 }).catch(() => { throw new Error("全屏暂停时点一下画面应该播放"); });
  assert.equal(await exitVisible(), true, "从暂停点播放后控件是显示的");
  await page.evaluate(() => { const v = document.querySelector("video"); v.muted = true; v.currentTime = v.duration - 0.3; return v.play(); });
  await page.waitForFunction(() => document.querySelector("video").ended, null, { timeout: 8000 });
  await page.touchscreen.tap(195, 390);
  await page.waitForFunction(() => !document.querySelector("video").paused && document.querySelector("video").currentTime < 5, null, { timeout: 6000 })
    .catch(() => { throw new Error("全屏里播完后点一下画面应该重播"); });
  await page.getByRole("button", { name: "退出全屏" }).click().catch(() => {});

  // 队列里每项带分类 / 时长和文字按钮
  await page.getByRole("button", { name: "片库与队列" }).click(); await settle(500);
  await drawer.locator("div.group", { hasText: `Film ${others[2]}` }).getByRole("button", { name: "加入队列" }).click(); await settle(200);
  await drawer.getByRole("button", { name: /^队列/ }).click(); await settle(300);
  const row = drawer.locator("div.bg-white\\/5", { hasText: `Film ${others[2]}` });
  assert.ok(await row.getByText("移除", { exact: true }).isVisible(), "手机上队列按钮带文字（移除 / 播放 / 置顶）");

  // 断网时打开：说人话的错误提示；联网后点「重试」能加载出来（以前只对播放器 play() 一下，而播放地址根本没取到，就一直转圈）
  const overlay = page.getByText("视频暂时无法加载");
  const loaded = () => page.waitForFunction(() => { const v = document.querySelector("video"); return v && v.readyState >= 2 && v.duration > 50 && !document.body.innerText.includes("视频暂时无法加载"); }, null, { timeout: 15000 });
  await page.evaluate(() => sessionStorage.setItem("hg-offline", "1"));
  await page.reload();
  await overlay.waitFor({ timeout: 15000 });
  const errText = await page.locator("body").innerText();
  assert.match(errText, /网络连不上/, "断网提示说人话");
  assert.doesNotMatch(errText, /error sending request|tcp connect|fixture\.invalid/, "不显示原始英文错误和内部地址");
  await page.evaluate(() => sessionStorage.removeItem("hg-offline"));
  await page.getByRole("button", { name: "重试" }).click();
  await loaded().catch(() => { throw new Error("联网后点「重试」应该能加载出来"); });
  // 不点重试也会自己恢复（几秒一次的自动重试）
  await page.evaluate(() => sessionStorage.setItem("hg-offline", "1"));
  await page.reload();
  await overlay.waitFor({ timeout: 15000 });
  await page.evaluate(() => sessionStorage.removeItem("hg-offline"));
  await loaded().catch(() => { throw new Error("联网后应该在十几秒内自己恢复，不用用户点重试"); });

  assert.deepEqual(pageErrors, [], `页面不应抛错：${pageErrors.join(" | ")}`);
  console.log("home-mobile: all checks passed");
} finally {
  await browser?.close();
  await vite?.close();
  await rm(tmp, { recursive: true, force: true });
}
