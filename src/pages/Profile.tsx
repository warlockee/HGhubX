import { useEffect, useState } from "react";
import { api, APP_VERSION, fmt, fmtTime, isMobile, platform } from "../api";
import { APP_NAME } from "../branding";
import type { Detail } from "../types";
import { useStore } from "../store";
import { Avatar, Empty, Img, Modal } from "../components/ui";
import { IChevR, IClock, IHeart, ILogout, ISettings, IStar, IUser, IUserF } from "../icons";

/* 我的：结构固定（资料卡 + 我的收藏 / 观看历史）。
   收藏与观看记录都存在本地，所以未登录也照常展示；未登录时资料卡本身就是登录入口。 */
export default function Profile({ wide }: { wide: boolean }) {
  const { user, setLoginOpen, logout, history, favs, clearHistory, push } = useStore();
  const [tab, setTab] = useState<"fav" | "history">("fav");
  const [cards, setCards] = useState<Detail[]>([]);
  const [loading, setLoading] = useState(false);
  /* 用设备连接码登录的（个人片库）：没有点赞 / 关注 / 主页那一套，退出 = 回到输码页，要先确认 */
  const device = !!user?.media_key;
  const [confirmOut, setConfirmOut] = useState(false);

  const ids = tab === "fav" ? favs : history.map((h) => h.id);
  /** 观看记录里这条的进度（收藏页没有） */
  const progressOf = (id: number) => (tab === "history" ? history.find((h) => h.id === id) : undefined);

  useEffect(() => {
    let alive = true;
    if (!ids.length) { setCards([]); return; }
    setLoading(true);
    Promise.allSettled(ids.slice(0, 12).map((id) => api.video(id)))
      .then((rs) => {
        if (!alive) return;
        setCards(rs.filter((r) => r.status === "fulfilled").map((r) => (r as PromiseFulfilledResult<Detail>).value));
      })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [ids.join(",")]);

  return (
    <div className="absolute inset-0 bg-bg flex flex-col">
      <div className="shrink-0 px-4 pb-2 flex items-center" style={{ paddingTop: "calc(var(--sat, 0px) + 14px)" }}>
        <div className="text-[24px] font-bold text-on leading-none">我的</div>
        {isMobile && (
          <button onClick={() => push({ kind: "settings" })} aria-label="设置"
            className="ml-auto w-9 h-9 rounded-full bg-s3 flex items-center justify-center text-mut pressable">
            <ISettings size={17} strokeWidth={1.7} />
          </button>
        )}
      </div>

      <div className="flex-1 scroll-y px-4 pt-2 pb-24">
        {/* 资料卡：已登录 / 未登录（点开登录抽屉） */}
        {user ? (
          <div className="rounded-(--r-lg) bg-s1 p-4 elev-1 flex items-center gap-3.5 a-rise">
            <Avatar size={56} name={user.nickname} hue={280} ring />
            <div className="flex-1 min-w-0">
              <div className="text-[16px] font-bold text-on truncate">{user.nickname}</div>
              {device ? (
                <div className="text-[11px] text-mut mt-0.5">这台设备已连接{user.is_admin ? " · 管理员" : ""}</div>
              ) : (
                <>
                  <div className="text-[11px] text-mut mt-0.5">@{user.username} · ID {user.id}</div>
                  <div className="flex gap-3 mt-2 text-[10.5px] text-mut">
                    <span>点赞 <b className="text-on">{fmt(user.counts?.like)}</b></span>
                    <span>收藏 <b className="text-on">{fmt(user.counts?.collect)}</b></span>
                    <span>关注 <b className="text-on">{fmt(user.counts?.following)}</b></span>
                  </div>
                </>
              )}
            </div>
            <button onClick={() => { if (device) setConfirmOut(true); else void logout(); }}
              className="w-9 h-9 rounded-full bg-s3 flex items-center justify-center text-mut pressable" aria-label={device ? "断开这台设备" : "退出登录"}>
              <ILogout size={17} />
            </button>
          </div>
        ) : (
          <button onClick={() => setLoginOpen(true)}
            className="w-full text-left rounded-(--r-lg) bg-s1 p-4 elev-1 flex items-center gap-3.5 pressable a-rise">
            <Avatar size={56} icon={<IUser size={26} />} hue={220} ring />
            <div className="flex-1 min-w-0">
              <div className="text-[16px] font-bold text-on">未登录</div>
              <div className="text-[11px] text-mut mt-0.5">登录后可同步点赞、收藏与评论</div>
              <div className="flex gap-3 mt-2 text-[10.5px] text-mut">
                <span>收藏 <b className="text-on">{favs.length}</b></span>
                <span>观看 <b className="text-on">{history.length}</b></span>
              </div>
            </div>
            <span className="flex items-center gap-0.5 h-8 pl-3 pr-2 rounded-full bg-primary text-on-primary text-[11.5px] font-semibold">
              登录<IChevR size={13} />
            </span>
          </button>
        )}

        {/* 管理员：直达设备管理（给新设备发连接码 / 撤销） */}
        {user?.is_admin && (
          <button onClick={() => push({ kind: "devices" })} className="mt-4 w-full flex items-center gap-2.5 rounded-(--r-md) bg-s2 p-3 text-left pressable elev-1">
            <span className="w-9 h-9 rounded-(--r-sm) bg-pc text-on-pc flex items-center justify-center shrink-0"><IUserF size={18} /></span>
            <span className="flex-1">
              <span className="block text-[13.5px] font-semibold text-on">设备管理</span>
              <span className="block text-[10px] text-mut mt-0.5">给新设备发连接码，或撤销丢失的设备</span>
            </span>
            <IChevR size={14} className="text-mut" />
          </button>
        )}

        {/* 关注 / 我的主页 */}
        {user && !device && (
          <div className="grid grid-cols-2 gap-2.5 mt-4">
            <button onClick={() => push({ kind: "following" })}
              className="flex items-center gap-2.5 rounded-(--r-md) bg-s2 p-3 text-left pressable elev-1">
              <span className="w-9 h-9 rounded-(--r-sm) bg-pc text-on-pc flex items-center justify-center shrink-0"><IHeart size={18} /></span>
              <span className="flex-1">
                <span className="block text-[13.5px] font-semibold text-on">我的关注</span>
                <span className="block text-[10px] text-mut mt-0.5">关注作者的更新</span>
              </span>
              <IChevR size={14} className="text-mut" />
            </button>
            <button onClick={() => push({ kind: "user", id: user.id, name: user.nickname })}
              className="flex items-center gap-2.5 rounded-(--r-md) bg-s2 p-3 text-left pressable elev-1">
              <span className="w-9 h-9 rounded-(--r-sm) bg-pc text-on-pc flex items-center justify-center shrink-0"><IUserF size={18} /></span>
              <span className="flex-1">
                <span className="block text-[13.5px] font-semibold text-on">我的主页</span>
                <span className="block text-[10px] text-mut mt-0.5">我的作品与资料</span>
              </span>
              <IChevR size={14} className="text-mut" />
            </button>
          </div>
        )}

        {/* 我的内容 */}
        <div className="flex bg-s3 rounded-(--r-ctl) p-1 mt-4">
          {([["fav", "我的收藏"], ["history", "观看历史"]] as const).map(([k, l]) => (
            <button key={k} onClick={() => setTab(k)}
              className={`flex-1 h-8 rounded-(--r-ctl) text-[12px] font-semibold pressable ${tab === k ? "tonal text-on-sec" : "text-mut"}`}
              style={tab === k ? { background: "var(--p-sec)", color: "var(--p-primary)" } : undefined}>{l}</button>
          ))}
        </div>

        <div className="mt-3">
          {loading ? (
            <div className="flex justify-center py-8"><div className="w-7 h-7 spinner" /></div>
          ) : cards.length ? (
            <div className="grid grid-cols-3 gap-2">
              {cards.map((c) => {
                const p = progressOf(c.id);
                return (
                <button key={c.id} onClick={() => push({
                  kind: "feed", videoIds: cards.map((x) => x.id), index: cards.findIndex((x) => x.id === c.id),
                  title: tab === "fav" ? "我的收藏" : "观看历史",
                  startEp: p?.ep, startTime: p?.t,
                })}
                  className="relative rounded-(--r-sm) overflow-hidden bg-s1 elev-1 pressable" style={{ paddingTop: "133%" }}>
                  <Img src={c.cover} />
                  {!!p && (() => {
                    // 看完了写「已看完」；看到一半写「看到 0:12」；刚点开没看多少就不显示（以前会留一个空的小圆角块）
                    const done = p.dur > 0 && p.t >= p.dur - 2;
                    const text = done ? "已看完" : p.t > 3 ? `看到 ${fmtTime(p.t)}` : "";
                    const label = [p.ep > 1 ? `第 ${p.ep} 集` : "", text].filter(Boolean).join(" · ");
                    return label ? <div className="absolute top-1.5 left-1.5 px-1.5 py-0.5 rounded-full bg-black/65 text-[9.5px] text-white/90 leading-none">{label}</div> : null;
                  })()}
                  <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/85 to-transparent p-1.5">
                    <div className="text-[10.5px] text-white clamp-2 leading-tight">{c.title}</div>
                  </div>
                </button>
                );
              })}
            </div>
          ) : (
            <Empty icon={tab === "fav" ? <IStar size={24} /> : <IClock size={24} />}
              title={tab === "fav" ? "还没有收藏" : "还没有观看记录"}
              sub={tab === "fav" ? "在播放页点「收藏」，之后就能在这里找到" : "看过的影片会出现在这里"}
              action="去逛逛" onAction={() => push({ kind: "ranks" })} />
          )}
          {cards.length > 0 && tab === "history" && (
            <button onClick={clearHistory} className="mt-3 w-full h-9 rounded-(--r-ctl) bg-s3 text-[12px] text-mut pressable">清空观看历史</button>
          )}
        </div>

        <div className="text-center text-[10px] text-dim mt-5">{APP_NAME} {APP_VERSION} · {platform === "android" ? "Android" : platform === "ios" ? "iOS" : platform === "macos" ? "macOS" : "Windows"} 客户端</div>
      </div>
      <Modal open={confirmOut} onClose={() => setConfirmOut(false)} width={340}>
        <div className="p-5">
          <div className="text-[15px] font-bold text-on">断开这台设备？</div>
          <div className="text-[12px] text-mut mt-2 leading-relaxed">断开后会回到输入连接码的页面，需要重新输入连接码才能再使用。观看历史和收藏保留在本机。</div>
          <div className="flex gap-2 mt-5">
            <button onClick={() => setConfirmOut(false)} className="flex-1 h-10 rounded-(--r-ctl) bg-s3 border border-s4/70 text-[13px] text-on pressable">取消</button>
            <button onClick={() => { setConfirmOut(false); void logout(); }} className="flex-1 h-10 rounded-(--r-ctl) bg-danger text-white text-[13px] font-semibold pressable">断开</button>
          </div>
        </div>
      </Modal>
    </div>
  );
}