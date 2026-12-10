import { directMedia } from "./api";
import { keyed } from "./connectCode";

/** 设备管理接口（仅管理员设备可用）。和 /sub、/library 一样是 GET + JSON，经本地代理、带会话路径前缀。 */
export type Device = { id: string; name: string; admin: boolean; created: string; last4: string };
export type DeviceCode = { id: string; name: string; code: string; link: string };
export type NewDevice = { id: string; name: string; admin: boolean; code: string; link: string };

async function adminGet<T>(base: string, path: string): Promise<T> {
  const url = `${base.replace(/\/+$/, "")}${keyed(path)}${path.includes("?") ? "&" : "?"}_=${Date.now()}`;
  const res = await fetch(directMedia(url));
  const body = (await res.json().catch(() => null)) as { status?: number; msg?: string; data?: T } | null;
  if (!res.ok && !body) throw new Error(res.status === 403 ? "需要管理员权限" : `请求失败（HTTP ${res.status}）`);
  if (!body || body.status !== 1) throw new Error(body?.msg || "操作失败");
  return body.data as T;
}

export const adminApi = {
  list: (base: string) => adminGet<{ devices: Device[]; self: string }>(base, "/admin/devices"),
  create: (base: string, name: string, admin: boolean) =>
    adminGet<NewDevice>(base, `/admin/devices/create?name=${encodeURIComponent(name.trim())}${admin ? "&admin=1" : ""}`),
  code: (base: string, id: string) => adminGet<DeviceCode>(base, `/admin/devices/code?id=${encodeURIComponent(id)}`),
  revoke: (base: string, id: string) => adminGet<{ ok: boolean }>(base, `/admin/devices/revoke?id=${encodeURIComponent(id)}`),
};
