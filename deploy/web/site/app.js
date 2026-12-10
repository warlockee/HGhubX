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

async function load() {
  const state = $("state");
  try {
    const res = await fetch(`latest.json?_=${Date.now()}`, { cache: "no-store" });
    if (!res.ok) throw new Error("http " + res.status);
    const a = (await res.json()).android;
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
