/**
 * 设备连接码：服务端为每台设备发一个 12 位短码（显示成 XXXX-XXXX-XXXX，共 14 个字符）。
 * 客户端只需要这一串：服务器地址内置，输入后自动接入并登录。
 * 也认二维码 / 链接形式：hghubx://connect?c=XXXXXXXXXXXX
 */
export const DEFAULT_SERVER = "https://media.infer.ing";

/** Crockford base32 归一：忽略大小写、横线和空格，O→0，I/L→1 */
const norm = (s: string) => s.toUpperCase().replace(/[^0-9A-Z]/g, "").replace(/O/g, "0").replace(/[IL]/g, "1");

/** 是不是连接码；是则返回 12 位归一后的码，否则 null（交给「接入地址」逻辑）。 */
export function parseConnectCode(input: string): string | null {
  let s = input.trim();
  const m = /^hghubx:\/\/connect\?(?:.*&)?c=([^&\s]+)/i.exec(s);
  if (m) s = decodeURIComponent(m[1]);
  // 地址一定带点或冒号或斜杠；连接码里没有这些
  if (/[./:@]/.test(s)) return null;
  const c = norm(s);
  return /^[0-9A-HJKMNP-TV-Z]{12}$/.test(c) && /^[0-9A-Za-z\-\s]+$/.test(s) ? c : null;
}

/** 显示用：XXXX-XXXX-XXXX */
export const formatCode = (c: string) => c.replace(/(.{4})(?=.)/g, "$1-");

/** 登录后服务端给的会话路径前缀；/sub、/library 这类没有 Authorization 头可带的请求用它过鉴权。 */
let mediaKey = "";
export const setMediaKey = (k?: string | null) => { mediaKey = k || ""; };
/** 给路径加上鉴权前缀：/sub/1/1/status → /k/<key>/sub/1/1/status（无鉴权时原样返回） */
export const keyed = (path: string) => (mediaKey ? `/k/${mediaKey}${path}` : path);
