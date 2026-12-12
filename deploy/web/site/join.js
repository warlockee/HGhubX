// 邀请链接：https://get.infer.ing/join#s=<服务器地址>&c=<连接码>
// 服务器地址和连接码都放在 # 后面：浏览器不会把它发给本站，本站日志里也不会有。
// 手机：按钮唤起 App（hazel://connect?s=…&c=…），没装就去下载页；电脑：给手机扫的二维码 + 唤起电脑版（同样的 hazel:// 链接），打不开就复制链接给电脑版粘贴。
import { qrSvg } from "./qr.js";

const $ = (id) => document.getElementById(id);
const ua = navigator.userAgent || "";
const mobile = /Android|iPhone|iPad|iPod/i.test(ua) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);

export function parseInvite(hash) {
  const q = new URLSearchParams(String(hash || "").replace(/^#/, ""));
  const code = (q.get("c") || "").toUpperCase().replace(/[^0-9A-Z]/g, "");
  let server = "";
  try {
    const u = new URL(q.get("s") || "");
    if (u.protocol === "http:" || u.protocol === "https:") server = u.origin + u.pathname.replace(/\/+$/, "");
  } catch {}
  return code.length === 12 && server ? { server, code } : null;
}

const inv = parseInvite(location.hash);
if (!inv) $("bad").hidden = false;
else {
  const fmt = inv.code.replace(/(.{4})(?=.)/g, "$1-");
  $("ok").hidden = false;
  $("host").textContent = new URL(inv.server).host;
  $("server").textContent = inv.server;
  $("code").textContent = fmt;
  const app = `hazel://connect?s=${encodeURIComponent(inv.server)}&c=${inv.code}`;
  if (mobile) {
    $("phone").hidden = false;
    $("open").href = app;
  } else {
    $("desk").hidden = false;
    $("open-desk").href = app;
    try { $("qr").innerHTML = qrSvg(location.href); } catch { $("qr").hidden = true; }
    $("copy").onclick = async () => {
      try { await navigator.clipboard.writeText(location.href); $("copy").textContent = "已复制"; } catch { $("copy").textContent = "复制失败，请手动复制地址栏"; }
    };
  }
}
