/**
 * 设备连接码：服务端为每台设备发一个 12 位短码（显示成 XXXX-XXXX-XXXX，共 14 个字符）。
 * 客户端只需要这一串：服务器地址内置，输入后自动接入并登录。
 * 也认二维码 / 链接形式：hghubx://connect?c=XXXXXXXXXXXX
 */
/** 内置服务器地址；测试包可在构建时用 VITE_HGHUBX_SERVER 指到测试服务器（如模拟器里的 http://10.0.2.2:18080） */
export const DEFAULT_SERVER: string = (import.meta as { env?: Record<string, string | undefined> }).env?.VITE_HGHUBX_SERVER || "https://media.infer.ing";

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

const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
/** 是不是该当「地址」处理的粘贴内容（带点、斜杠、冒号，且不是 hghubx:// 连接链接） */
export const looksLikeAddress = (input: string) => !/^hghubx:\/\/connect/i.test(input.trim()) && /[./:@]/.test(input);
/** 输入框边输边整理：转大写、去横线空格、O→0 I/L→1、丢掉不属于连接码的字符，最多 12 位。dropped = 丢掉的字母数字个数（给用户一个提示）。 */
export function sanitizeCode(input: string): { code: string; dropped: number } {
  let s = input.trim();
  const m = /^hghubx:\/\/connect\?(?:.*&)?c=([^&\s]+)/i.exec(s);
  if (m) s = decodeURIComponent(m[1]);
  const n = norm(s);
  const kept = [...n].filter((ch) => ALPHABET.includes(ch)).join("");
  return { code: kept.slice(0, 12), dropped: n.length - kept.length };
}

/** 显示用：XXXX-XXXX-XXXX */
export const formatCode = (c: string) => c.replace(/(.{4})(?=.)/g, "$1-");

/** 登录后服务端给的会话路径前缀；/sub、/library 这类没有 Authorization 头可带的请求用它过鉴权。 */
let mediaKey = "";
export const setMediaKey = (k?: string | null) => { mediaKey = k || ""; };
/** 给路径加上鉴权前缀：/sub/1/1/status → /k/<key>/sub/1/1/status（无鉴权时原样返回） */
export const keyed = (path: string) => (mediaKey ? `/k/${mediaKey}${path}` : path);
