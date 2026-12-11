import { qrSvg } from "./qr.js";

const $ = (id) => document.getElementById(id);
const ua = navigator.userAgent || "";
const isAndroid = /Android/i.test(ua);
const isIos = /iPhone|iPad|iPod/i.test(ua) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
const root = document.documentElement;

if (isAndroid) root.classList.add("show-android");
else if (isIos) $("ios").hidden = false;
else root.classList.add("show-desktop");
if (/MicroMessenger|\bQQ\//i.test(ua) && isAndroid) $("inapp").hidden = false;

if (!isAndroid && !isIos) {
  try { $("qr").innerHTML = qrSvg(location.origin + "/"); } catch { $("qrbox").hidden = true; }
}

function size(n) {
  const mb = n / 1048576;
  return mb >= 1 ? `${mb.toFixed(mb >= 100 ? 0 : 1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`;
}
const metaItem = (k, v) => { const s = document.createElement("span"); s.append(`${k} `); const b = document.createElement("b"); b.textContent = v; s.append(b); return s; };

const isMac = /Macintosh|Mac OS X/i.test(ua) && !isIos;

/** 电脑版：按当前系统把对应的安装包放在主按钮，另一个系统的放在下面 */
function desk(manifest) {
  const base = new URL("latest.json", location.href);
  const w = manifest.windows, m = manifest.macos;
  const items = [];
  if (w && w.url) items.push({ os: "win", label: "下载 Windows 版", file: `HGhubX-${w.version}-setup.exe`, r: w, href: new URL(w.url, base).href });
  // macOS：页面上给 dmg（第一次安装用），清单里的 url 是应用内更新用的 zip
  if (m && m.dmg) items.push({ os: "mac", label: "下载 macOS 版", file: `HGhubX-${m.version}.dmg`, r: { ...m, size: m.dmgSize }, href: new URL(m.dmg, base).href });
  if (!items.length || isAndroid || isIos) return;
  items.sort((a, b) => (b.os === (isMac ? "mac" : "win")) - (a.os === (isMac ? "mac" : "win")));
  const [main, alt] = items;
  const a = $("desk-main");
  a.href = main.href; a.setAttribute("download", main.file); a.textContent = main.label;
  const meta = $("desk-main-meta");
  meta.append(metaItem("版本", `v${main.r.version}`));
  if (main.r.size) meta.append(metaItem("大小", size(main.r.size)));
  if (alt) {
    const b = $("desk-alt");
    b.href = alt.href; b.setAttribute("download", alt.file); b.textContent = `${alt.label}（v${alt.r.version}）`; b.hidden = false;
  }
  $("desk").hidden = false;
}

/** iOS 测试版：签名的 Ad Hoc 包在 iPhone 上直接点「安装」（itms-services），没登记的先「登记这台 iPhone」；
 *  还没签名时只有给 Sideloadly 用的 .ipa（要在电脑上装）。电脑上提示去 iPhone 的 Safari 打开。 */
function ios(manifest) {
  const r = manifest.ios;
  if (!r || !r.ipa || isAndroid) return;
  const show = (id) => { $(id).hidden = false; };
  if (r.signed && r.install) {
    if (isIos) {
      show("ios-signed-tip"); show("ios-enroll"); show("ios-enroll-help"); show("ios-install-help");
      const a = $("ios-install");
      a.href = r.install; a.textContent = `安装 HGhubX v${r.version}`; a.hidden = false;
      const meta = $("ios-meta");
      meta.append(metaItem("版本", `v${r.version}`));
      if (r.size) meta.append(metaItem("大小", size(r.size)));
    } else show("ios-pc-tip");
  } else {
    if (isIos) { show("ios-enroll"); show("ios-enroll-help"); }
    const a = $("ios-btn");
    a.href = new URL(r.ipa, new URL("latest.json", location.href)).href;
    a.setAttribute("download", `HGhubX-${r.version}-ios-unsigned.ipa`);
    a.textContent = `下载 iOS 测试版 v${r.version}（.ipa）`;
    show("ios-unsigned");
  }
  $("ios-none").hidden = true;
  show("ios-test");
  show("ios");
}

async function load() {
  const state = $("state");
  try {
    const res = await fetch(`latest.json?_=${Date.now()}`, { cache: "no-store" });
    if (!res.ok) throw new Error("http " + res.status);
    const manifest = await res.json();
    try { desk(manifest); } catch { /* 电脑版信息不对不影响安卓 */ }
    try { ios(manifest); } catch { /* 同上 */ }
    const a = manifest.android;
    if (!a || !a.url || !a.version) throw new Error("empty");
    const href = new URL(a.url, new URL("latest.json", location.href)).href;
    const btn = $("btn");
    btn.href = href;
    btn.setAttribute("download", `HGhubX-${a.version}.apk`);
    btn.removeAttribute("aria-disabled");
    btn.textContent = isAndroid || !isIos ? "下载安卓版" : "下载安装包";
    btn.hidden = isIos;
    state.hidden = true;
    const meta = $("meta");
    meta.append(metaItem("版本", `v${a.version}`));
    if (a.size) meta.append(metaItem("大小", size(a.size)));
    if (a.releasedAt) meta.append(metaItem("发布于", String(a.releasedAt).slice(0, 10)));
    meta.hidden = isIos;
    if (a.notes) { $("notes").textContent = a.notes; $("notes-card").hidden = false; }
    if (a.sha256) { $("sha").textContent = a.sha256; $("sha-card").hidden = false; }
    $("foot-ver").textContent = `v${a.version}`;
    $("copy").addEventListener("click", async () => {
      try { await navigator.clipboard.writeText(a.sha256); $("copy").textContent = "已复制"; }
      catch { const r = document.createRange(); r.selectNodeContents($("sha")); const s = getSelection(); s.removeAllRanges(); s.addRange(r); $("copy").textContent = "已选中，请长按复制"; }
      setTimeout(() => { $("copy").textContent = "复制"; }, 2000);
    });
  } catch {
    state.textContent = "暂时读不到版本信息，请稍后刷新重试。";
    state.classList.add("err");
  }
}
load();
