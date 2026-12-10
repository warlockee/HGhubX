import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { api, cover, fmt, fmtTime, isMobile, logLine, mediaUrl, warmMedia } from "../api";
import type { Detail, Episode, Post, VideoCard } from "../types";
import { useStore } from "../store";
import { setWindowFullscreen } from "../platform";
import { Avatar, Img, Sheet } from "../components/ui";
import VideoSurface, { type VideoHandle } from "../player/VideoSurface";
import PlayerControls from "../player/PlayerControls";
import { createWheelTracker } from "../player/gestures";
import SubtitleLayer from "../player/SubtitleLayer";
import SubtitleMenu from "../player/SubtitleMenu";
import { useSubtitles } from "../player/useSubtitles";
import { nextSubMode } from "../subtitles";
import PlaybackLock from "../player/PlaybackLock";
import { ArticlePanel, CommentsPanel, EpisodesPanel } from "../components/Panels";
import { RowCard } from "../components/cards";
import { setBackHandler } from "../back";
import { copyText } from "../clipboard";
import { tracePlayback } from "../player/diagnostics";
import {
  effectiveDuration, episodeKey, nextEpisodeNumber, previousEpisodeNumber, resumePosition, selectPlaybackUrl, toPlaybackSource, type PlaybackSource,
} from "../player/session";
import {
  IBack, IBoltF, IChevR, IChevronDown, IChevronUp, IClose, ICommentF, ICompress, IExpand, IFileText, IHeart, IHeartF,
  ILink, IList, ILockF, IPauseF, IPlayF, ISearch, IStar, IStarF, IVertSwap, IVol, IVolMute, ICaptions,
} from "../icons";

type Props = {
  videoIds: number[];
  startIndex?: number;
  title?: string;
  mode: "home" | "context";
  kind?: "video" | "post";
  active: boolean;
  bottomInset: number;
  onBack?: () => void;
  onNearEnd?: () => void;
  /** 当前播放的视频变了（首页用它把播放队列里已经轮到的那条消掉） */
  onCurrent?: (id: number) => void;
  /** 刚打开时停在第一帧、等用户点播放（只管进来时的那一部；之后切换视频照常自动播放） */
  startPaused?: boolean;
  /** 要求跳到某个视频（n 每次递增，重复点同一个也生效）；找不到该 id 时等列表更新后再试 */
  jumpTo?: { id: number; n: number } | null;
  /** 从观看记录续播：起始集数与秒数 */
  startEp?: number;
  startTime?: number;
};

const RATES = [1, 1.25, 1.5, 2];
/** 手机：双击左 / 右半边快退 / 快进的秒数，以及单击要等多久才确认不是双击 */
const TAP_SEEK_SEC = 10;
const DOUBLE_TAP_MS = 300; // 和安卓系统的双击判定一样：第一下抬起到第二下按下不超过 300ms
/** 手机：横滑一次快进 / 快退的秒数（手指往右滑 = 快进、往左滑 = 快退） */
const SWIPE_SEEK_SEC = 10;

const stripHtml = (s: string) => s.replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();

export default function Feed({ videoIds, startIndex = 0, title = "", mode, kind = "video", active, bottomInset, onBack, onNearEnd, onCurrent, startPaused, jumpTo, startEp, startTime }: Props) {
  const store = useStore();
  const { isLiked, isFav, toggleLikeLocal, toggleFavLocal, toggleFollowLocal, muted, setMuted, volume, setVolume, toast, addHistory, user, setLoginOpen, swipeEp, setSwipeEp, preferHevc, setPreferHevc } = store;
  const isDesktop = !isMobile;

  const boxRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<VideoHandle>(null);
  const [index, setIndex] = useState(startIndex);
  const [epMap, setEpMap] = useState<Record<number, number>>(() => (startEp ? { [videoIds[startIndex]]: startEp } : {}));
  const [details, setDetails] = useState<Record<number, Detail>>({});
  const [sources, setSources] = useState<Record<string, PlaybackSource>>({});
  const [cards, setCards] = useState<Record<number, VideoCard>>({});
  const [posts, setPosts] = useState<Record<number, Post>>({});
  const [related, setRelated] = useState<VideoCard[]>([]);

  const [time, setTime] = useState(0);
  const [mediaDuration, setDuration] = useState(0); // <video> 自己报的时长；显示用的总时长见下面的 duration
  const [vsize, setVsize] = useState({ w: 0, h: 0 });
  const [buffered, setBuffered] = useState(0);
  const [paused, setPaused] = useState(!!startPaused);
  const [hold, setHold] = useState(!!startPaused);
  const [controlsLocked, setControlsLocked] = useState(false);
  const [rate, setRate] = useState(1);
  const [waiting, setWaiting] = useState(false);
  const [err, setErr] = useState("");
  /** 重试计数：加一就把没拿到的详情 / 播放地址重新取一遍 */
  const [retryN, setRetryN] = useState(0);
  const [panel, setPanel] = useState<"episodes" | "comments" | "article" | "detail" | null>(null);
  const [descOpen, setDescOpen] = useState(false);
  /* 续播：拿到时长后再 seek 一次（只对进入时那一条生效） */
  const resumeRef = useRef<{ key: string; t: number } | null>(
    startTime && startTime > 1 ? { key: episodeKey(videoIds[startIndex], startEp || 1), t: startTime } : null,
  );
  /* 观看进度：onTime 里节流写回 store，卸载时再兜一次 */
  const liveRef = useRef({ id: 0, ep: 1, dur: 0, t: 0 });
  const lastSaveRef = useRef(0);
  const theater = store.theater;
  const setTheater = store.setTheater;
  const fs = store.fs;
  const clean = store.clean;
  const setClean = store.setClean;
  const setFs = store.setFs;

  /* 桌面：鼠标闲置 2.8s 自动隐藏播放器 UI（沉浸） */
  const [idle, setIdle] = useState(false);
  const idleTimer = useRef<number | undefined>(undefined);
  const wake = useCallback(() => {
    setIdle(false);
    window.clearTimeout(idleTimer.current);
    // 只有桌面（鼠标）才自动隐藏；手机上全屏的控件由「点一下画面」显示 / 隐藏，不会自己消失
    if (isDesktop) idleTimer.current = window.setTimeout(() => setIdle(true), 2800);
  }, [isDesktop]);
  /* 刚打开时不计时：用户还没碰过鼠标就把播放 / 暂停按钮藏掉，落地页会像“没有控件”。
     之后任何鼠标移动（包括在旁边的片库抽屉里）都唤醒控件，静止 2.8s 才隐藏。 */
  useEffect(() => {
    if (!isDesktop) return undefined;
    const onMove = () => { if (active) wake(); };
    window.addEventListener("pointermove", onMove, { passive: true });
    return () => { window.removeEventListener("pointermove", onMove); window.clearTimeout(idleTimer.current); };
  }, [isDesktop, wake, active]);
  useEffect(() => {
    if (paused) { setIdle(false); window.clearTimeout(idleTimer.current); }
  }, [paused]);
  const [heartBurst, setHeartBurst] = useState(0);
  /* —— 移动端手势 —— */
  const [holdSpeed, setHoldSpeed] = useState(false);
  const [speedLock, setSpeedLock] = useState(false);
  const [lockArmed, setLockArmed] = useState(false);
  const holdRef = useRef(false);
  const lockArmedRef = useRef(false);
  /* 进度条拖动 */
  const barRef = useRef<HTMLDivElement>(null);
  const barScrub = useRef(false);
  const [barPct, setBarPct] = useState<number | null>(null);
  const gesture = useRef<{
    x: number; y: number; startY: number; t: number; timer: number | null;
    mode: "idle" | "hold" | "swipe" | "pan"; width: number; left: number; playing: boolean;
  } | null>(null);
  const endedRef = useRef("");   // 已经处理过「播完了」的那次播放（playKey）
  /* 系统是否真的转成了横屏（iOS 原生旋转后为 true） */
  const [vpLandscape, setVpLandscape] = useState(
    () => typeof window !== "undefined" && window.innerWidth > window.innerHeight,
  );
  /* 进出全屏过渡期多次续播，防止 iOS 把播放打断 */
  const keepAliveTimers = useRef<number[]>([]);
  /* 双指缩放：scale 1~4，平移跟手指 */
  const [zoom, setZoom] = useState({ s: 1, x: 0, y: 0, g: false });
  /* 竖屏下看横屏视频：contain = 完整显示，cover = 放大铺满 */
  const [portraitFit, setPortraitFit] = useState<"contain" | "cover">("contain");
  const pointersRef = useRef<Map<number, { x: number; y: number }>>(new Map());
  const pinchRef = useRef<{ d0: number; mx0: number; my0: number; s0: number; x0: number; y0: number } | null>(null);

  const curId = videoIds[index];
  const firstIdRef = useRef(curId);
  const autoPlayNow = !(hold && curId === firstIdRef.current); // 换到别的视频就恢复自动播放（同一帧生效，不等 effect）
  const onCurrentRef = useRef(onCurrent);
  onCurrentRef.current = onCurrent;
  useEffect(() => { if (curId != null) onCurrentRef.current?.(curId); }, [curId]);

  /* 列表在播放中被换掉（片库刷新：剔除已删除的、追加新增的）：按 id 找回当前视频，别让画面跳到别的视频。
     只在中间有元素被剔除、位置发生了移动时才需要；末尾追加不影响。 */
  const prevIdsRef = useRef(videoIds);
  useLayoutEffect(() => {
    if (prevIdsRef.current === videoIds) return;
    const oldId = prevIdsRef.current[index];
    prevIdsRef.current = videoIds;
    if (videoIds[index] === oldId) return;
    const found = videoIds.indexOf(oldId);
    const target = found >= 0 ? found : Math.max(0, Math.min(index, videoIds.length - 1)); // 当前这条本身被删了：停在原位置附近
    idxRef.current = target;
    setIndex(target);
    const el = boxRef.current;
    if (el) el.scrollTo({ top: target * (el.clientHeight || 1), behavior: "instant" as ScrollBehavior });
  }, [videoIds]);
  /* 外部要求跳到某个视频（从片库抽屉点“立即播放”）：直接定位过去，不做长距离的平滑滚动 */
  const handledJump = useRef(0);
  useEffect(() => {
    if (!jumpTo || jumpTo.n === handledJump.current) return;
    const i = videoIds.indexOf(jumpTo.id);
    if (i < 0) return; // 列表还没带上它，等 videoIds 更新后会再进来
    handledJump.current = jumpTo.n;
    if (i === index) { setHold(false); videoRef.current?.play(); } // 点的就是当前这部：直接开播
    idxRef.current = i;
    setIndex(i);
    const el = boxRef.current;
    if (el) el.scrollTo({ top: i * (el.clientHeight || 1), behavior: "instant" as ScrollBehavior });
  }, [jumpTo, videoIds]);
  const detail = details[curId];
  const curEp = epMap[curId] || 1;
  const playKey = episodeKey(curId, curEp);
  const source = sources[playKey];
  const duration = effectiveDuration(mediaDuration, source?.duration ?? 0);
  const hevcUrl = source?.hevcUrl || "";
  const playUrl = selectPlaybackUrl(source, preferHevc);
  useEffect(() => { setZoom({ s: 1, x: 0, y: 0, g: false }); pinchRef.current = null; pointersRef.current.clear(); }, [playUrl]);
  useEffect(() => { videoRef.current?.trace("page.active", { active, view: mode, video_id: curId, episode: curEp }); }, [active, mode, curId, curEp]);
  const episodes = detail?.episodes || [];
  const post = posts[curId];

  /* 观看进度：onTime 里每 5 秒落一次；退出播放页时再用 liveRef 兜一次 */
  const onTimeTick = (t: number) => {
    liveRef.current = { id: curId, ep: curEp, dur: duration, t };
    setTime(t);
    const now = Date.now();
    if (duration > 0 && now - lastSaveRef.current > 5000) {
      lastSaveRef.current = now;
      addHistory(curId, curEp, t, duration);
    }
  };

  /* 拿到时长后再续播：只对进入时那一条生效，且不跳到片尾 */
  const onDurationTick = (raw: number) => {
    const d = Number.isFinite(raw) ? raw : 0; // 直播式的 HLS 会报 Infinity
    setDuration(d);
    const total = effectiveDuration(d, source?.duration ?? 0);
    liveRef.current = { ...liveRef.current, dur: total };
    const r = resumeRef.current;
    const target = resumePosition(r?.t, total);
    if (r && r.key === playKey && target != null) {
      resumeRef.current = null;
      videoRef.current?.seek(target, "history_resume");
      setTime(target);
    }
  };

  /** 统一视图模型：短剧与吃瓜帖子共用同一套播放界面 */
  const meta = kind === "post"
    ? {
        title: post?.title || "",
        cover: post?.cover || "",
        desc: post?.content || post?.desc || "",
        author: "匿名用户",
        authorId: -1,
        tags: post?.tags || [],
        score: 0,
        like: 0,
        comment: 0,
        collect: 0,
        episodes: [] as Episode[],
      }
    : {
        title: detail?.title || cards[curId]?.title || "",
        cover: detail?.cover || cards[curId]?.cover || "",
        desc: detail?.description || "",
        author: detail?.author?.name || "佚名",
        authorId: detail?.author?.id || -1,
        tags: detail?.tags || [],
        score: detail?.score || 0,
        like: detail?.counts?.like ?? cards[curId]?.like_count ?? 0,
        comment: detail?.counts?.comment ?? cards[curId]?.comment_count ?? 0,
        collect: detail?.counts?.collect ?? cards[curId]?.collect_count ?? 0,
        episodes: detail?.episodes || [],
      };

  const posterUrl = cover(meta.cover, 900);
  const hasVideo = kind === "video" || !!post?.video_url;
  const articleHtml = kind === "post" && !hasVideo ? (post?.content || "") : "";

  /* 分享：复制播放链接（站点地址从当前接入配置读取，不写死域名） */
  const shareLink = async () => {
    const base = await api.gateState().then((s) => s.base).catch(() => "");
    const u = kind === "post"
      ? (posts[curId]?.video_url || meta.title)
      : base ? `${base.replace(/\/+$/, "")}/video/${curId}/` : meta.title;
    copyText(u).then(() => toast("链接已复制", "ok")).catch(() => toast("复制失败", "info"));
  };

  /* 倍速：长按 / 锁定 → 2.0x，否则用基准倍速 */
  const effRate = holdSpeed || speedLock ? 2 : rate;
  /* 进度条显示百分比（拖动时用拖动值） */
  const barProgress = barPct ?? (duration ? time / duration : 0);
  /* 沉浸全屏 + 横屏视频 → 舞台旋转 90°，看起来就是横屏 */
  const rotated = !isDesktop && fs && vsize.w > vsize.h && vsize.h > 0 && !vpLandscape;
  const landscapeVideo = vsize.w > 0 && vsize.h > 0 && vsize.w > vsize.h;
  /* 竖屏快捷胶囊的显隐：不卸载、只改 opacity，这样淡入淡出都能过渡（#19） */
  const capsuleOn = !fs && !clean && !isDesktop && (landscapeVideo || zoom.s > 1.05);
  const isLandscapeCurrent = useCallback(() => {
    if (vsize.w > 0 && vsize.h > 0) return vsize.w > vsize.h;
    const v = videoRef.current?.el();
    if (v && v.videoWidth > 0 && v.videoHeight > 0) {
      return v.videoWidth > v.videoHeight;
    }
    return false;
  }, [vsize.w, vsize.h]);

  /* ── 上下划切集 ──────────────────────────────────────────
   * 「上下划切集」开启时，播放区 overlay 的 touch-action 是 none，
   * 原生滚动不参与：上/下划手势在抬手时一次性判定——
   * 有上一/下一集就切集；没有就切上一/下一部剧。
   * 关闭时保持原生滚动，停稳 150ms 后按所在屏切剧。
   */
  const idxRef = useRef(startIndex);
  const swipeTimer = useRef(0);

  const resolveSwipe = useCallback((target: number) => {
    const prev = idxRef.current;
    if (target === prev) return;
    idxRef.current = target;
    setIndex(target);
  }, []);

  /* 滚动定位 */
  const onScroll = useCallback(() => {
    if (fs || pinchRef.current) return;
    const el = boxRef.current;
    if (!el) return;
    const h = el.clientHeight || 1;
    const i = Math.max(0, Math.min(videoIds.length - 1, Math.round(el.scrollTop / h)));
    if (onNearEnd && i >= videoIds.length - 3) onNearEnd();
    window.clearTimeout(swipeTimer.current);
    swipeTimer.current = window.setTimeout(() => resolveSwipe(i), 150);
  }, [videoIds.length, onNearEnd, resolveSwipe, fs]);

  const go = useCallback((delta: number) => {
    const el = boxRef.current;
    if (!el) return;
    const next = Math.max(0, Math.min(videoIds.length - 1, index + delta));
    el.scrollTo({ top: next * el.clientHeight, behavior: "smooth" });
  }, [index, videoIds.length]);

  /* 统一的上下切换：swipeEp 开启且为多集视频时优先切集，否则切剧。
     桌面端键盘 ↑↓ 与右侧按钮都走这里，和移动端上下划手势保持一致。 */
  const stepDir = useCallback((dir: number) => {
    if (swipeEp && kind === "video") {
      const ep = epMap[curId] || 1;
      const want = dir === 1 ? nextEpisodeNumber(episodes, ep) : previousEpisodeNumber(episodes, ep);
      if (want != null) {
        setEpMap((m) => ({ ...m, [curId]: want }));
        setPanel(null);
        return;
      }
    }
    go(dir);
  }, [swipeEp, kind, epMap, curId, episodes, go]);

  const canStep = (dir: number) => {
    if (swipeEp && kind === "video") {
      const ep = epMap[curId] || 1;
      const exists = dir === 1 ? nextEpisodeNumber(episodes, ep) != null : previousEpisodeNumber(episodes, ep) != null;
      if (exists) return true;
    }
    const next = index + dir;
    return next >= 0 && next < videoIds.length;
  };

  /* 初始定位 */
  useEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const raf = requestAnimationFrame(() => {
      el.scrollTop = startIndex * (el.clientHeight || 1);
    });
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* 拉详情（当前 + 邻接预取） */
  useEffect(() => {
    let alive = true;
    const need = [videoIds[index], videoIds[index + 1], videoIds[index - 1]].filter(Boolean);
    need.forEach((id) => {
      if (details[id]) return;
      api.video(id).then((d) => { if (alive) setDetails((m) => ({ ...m, [id]: d })); }).catch(() => {});
    });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [index, videoIds, retryN]);

  /* 吃瓜帖子：直接拿帖子详情（含 video_url） */
  useEffect(() => {
    if (kind !== "post") return;
    let alive = true;
    [videoIds[index], videoIds[index + 1], videoIds[index - 1]].filter(Boolean).forEach((id) => {
      if (posts[id]) return;
      api.post(id).then((p) => { if (alive) setPosts((m) => ({ ...m, [id]: p })); }).catch(() => {});
    });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kind, index, videoIds]);

  /* 相关推荐：切到当前视频时拉一次 */
  useEffect(() => {
    if (!curId || kind !== "video") return;
    let alive = true;
    setRelated([]);
    api.related(curId).then((r) => { if (alive) setRelated(r?.items || []); }).catch(() => {});
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [curId, kind]);

  /* 拉播放地址 */
  useEffect(() => {
    if (!curId) return;
    if (sources[playKey]) return;
    let alive = true;
    api.play(curId, curEp)
      .then((info) => {
        if (!alive) return;
        const nextSource = toPlaybackSource(info);
        const streamUrl = nextSource?.mainUrl || "";
        // 接口本身成功但业务失败（status=0 / streams 为空）时不会进 call() 的 catch，
        // 这里把原始 status/msg 落进 debug.log ——「暂无播放地址」的唯一现场证据。
        // src 才是真正喂给播放器的值；video_url 是新接口不再返回的旧字段，别拿它判断成败。
        const raw = info as unknown as Record<string, unknown>;
        const streams = (raw.streams ?? {}) as Record<string, unknown>;
        const kind = streams.main ? "main" : info?.video_url ? "video_url" : streams.hevc ? "hevc" : "-";
        let host = "?";
        try { host = new URL(streamUrl || "").host || "?"; } catch { /* 空地址或非 URL */ }
        logLine(
          `[play] id=${curId} ep=${curEp} src=${streamUrl ? "y" : "n"} kind=${kind} host=${host}` +
          (streamUrl ? "" : ` status=${String(raw.status ?? "?")} msg=${String(raw.msg ?? "")}`),
        );
        // 「暂无播放地址」的现场：接口成功但没给地址时，status/msg 是唯一证据。
        tracePlayback("play.resolve", {
          video_id: curId, episode: curEp, resolved: !!streamUrl, kind, host,
          status: raw.status ?? null, msg: String(raw.msg ?? "") || null,
        });
        if (!nextSource) throw new Error("暂无播放地址");
        setSources((m) => ({ ...m, [playKey]: nextSource }));
        addHistory(curId, curEp);
      })
      .catch((e) => { if (alive) setErr((e as Error).message || "取播放地址失败"); });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [curId, curEp, retryN]);

  /* 剧集预热：相邻集提前取好播放地址，切集秒开 */
  useEffect(() => {
    if (!curId || kind !== "video") return;
    // 下一个条目（上下滑切换）的首集也预热：后端首次播放要现封装 HLS，提前触发就能秒开。
    // 延后 2.5 秒再发，避免和当前条目的起播抢网络盘带宽。
    const nextId = videoIds[index + 1];
    let warmTimer: ReturnType<typeof setTimeout> | undefined;
    if (nextId) {
      const nextEp = epMap[nextId] || 1;
      const nk = episodeKey(nextId, nextEp);
      if (!sources[nk]) {
        warmTimer = setTimeout(() => {
          api.play(nextId, nextEp)
            .then((info) => {
              const nextSource = toPlaybackSource(info);
              if (nextSource) { setSources((m) => ({ ...m, [nk]: nextSource })); warmMedia(nextSource.mainUrl); }
            })
            .catch(() => { /* 预热失败不影响当前播放 */ });
        }, 2500);
      }
    }
    const ep = epMap[curId] || 1;
    const want: number[] = [];
    const prev = previousEpisodeNumber(episodes, ep);
    const next = nextEpisodeNumber(episodes, ep);
    if (prev != null) want.push(prev);
    if (next != null) want.push(next);
    for (const e of want) {
      const k = episodeKey(curId, e);
      if (sources[k]) continue;
      api.play(curId, e)
        .then((info) => {
          const nextSource = toPlaybackSource(info);
          if (nextSource) setSources((m) => ({ ...m, [k]: nextSource }));
        })
        .catch(() => { /* 预热失败不影响当前播放 */ });
    }
    return () => { if (warmTimer) clearTimeout(warmTimer); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [curId, curEp, episodes.length]);

  /* 切换条目/集数时重置播放状态 */
  useEffect(() => {
    setTime(0); setDuration(0); setBuffered(0); setErr(""); setWaiting(autoPlayNow); setPaused(!autoPlayNow); setDescOpen(false);
    setVsize({ w: 0, h: 0 });
    setPortraitFit("contain");
  }, [playKey]);

  /* 重新加载当前这部：把播放地址丢掉重取（断网时它根本没取到；取到过但播放器报错的，重取也会让播放器重新装载） */
  const retryLoad = useCallback(() => {
    setErr(""); setWaiting(true);
    setSources((m) => { if (!(playKey in m)) return m; const next = { ...m }; delete next[playKey]; return next; });
    setRetryN((n) => n + 1);
  }, [playKey]);
  /* 加载失败后自动重试：联网事件在 WebView 里不可靠，所以再加一个每 5 秒一次的兜底，同一部最多自动试 6 次，之后等用户点「重试」 */
  const autoRetry = useRef({ key: "", n: 0 });
  useEffect(() => {
    if (!err) return undefined;
    if (autoRetry.current.key !== playKey) autoRetry.current = { key: playKey, n: 0 };
    const onOnline = () => retryLoad();
    window.addEventListener("online", onOnline);
    const t = window.setTimeout(() => {
      if (autoRetry.current.n >= 6 || navigator.onLine === false) return;
      autoRetry.current.n += 1;
      retryLoad();
    }, 5000);
    return () => { window.removeEventListener("online", onOnline); window.clearTimeout(t); };
  }, [err, playKey, retryLoad]);

  /* 片尾兜底：已经播到最后一两秒却一直在「缓冲」（转码片最后一段比播放列表写的短一点时会这样）——
     当作播完处理：停掉转圈、显示播放键，而不是让人对着转圈等。 */
  useEffect(() => {
    if (!waiting || paused || !(duration > 0) || duration - time > 2) return undefined;
    const t = window.setTimeout(() => {
      const el = videoRef.current?.el();
      if (!el || el.ended || el.paused || duration - el.currentTime > 2) return;
      el.pause(); setWaiting(false); setPaused(true);
    }, 3000);
    return () => window.clearTimeout(t);
  }, [waiting, paused, duration, time]);

  /* 音量/静音同步 */
  useEffect(() => { videoRef.current?.mute(muted); }, [muted]);
  useEffect(() => { videoRef.current?.volume(volume); }, [volume]);
  /* 倍速同步（长按 2x / 锁定 2x / 基准倍速） */
  useEffect(() => { videoRef.current?.rate(effRate); }, [effRate, playKey]);

  /* 离开播放页时把最后位置落盘 */
  useEffect(() => () => {
    const s = liveRef.current;
    if (s.id && s.dur) addHistory(s.id, s.ep, s.t, s.dur);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* ── 字幕：本地语音识别 + 翻译（仅内置 NAS 后端提供；其它数据源没有就不显示入口） ── */
  const { gate, subMode, setSubMode } = store;
  const subs = useSubtitles({ base: gate.base, videoId: curId, ep: curEp, enabled: kind === "video" && active, onDone: (n) => (n > 0 ? toast("字幕已生成", "ok") : toast("没有识别到对白，没有可显示的字幕", "info")) });
  const [subOpen, setSubOpen] = useState(false);
  const [subDelay, setSubDelay] = useState(0); // 字幕延迟（秒，正 = 字幕晚出现），只对当前这集生效
  useEffect(() => { setSubDelay(0); setSubOpen(false); }, [playKey]);
  const subDone = subs.status.state === "done" && subs.cues.length > 0;
  const getVideoTime = useCallback(() => videoRef.current?.el()?.currentTime ?? 0, []);

  /* ── 进度 / 音量 操作：键盘与触控板共用，并给出屏幕提示（OSD） ── */
  const [osd, setOsd] = useState<{ kind: "seek" | "volume"; text: string; sub?: string; pct?: number } | null>(null);
  const osdTimer = useRef(0);
  const showOsd = useCallback((o: NonNullable<typeof osd>) => {
    setOsd(o);
    window.clearTimeout(osdTimer.current);
    osdTimer.current = window.setTimeout(() => setOsd(null), 1000);
  }, []);
  useEffect(() => () => window.clearTimeout(osdTimer.current), []);

  // 连续操作（按住按键 / 触控板滑动）时 state 里的 time / volume 还没来得及刷新，
  // 所以在“待生效的目标值”上累加，避免每一下都从旧值起算而卡住不动。
  const timeRef = useRef(0); timeRef.current = time;
  const durationRef = useRef(0); durationRef.current = duration;
  const volRef = useRef(volume); volRef.current = volume;
  const mutedRef = useRef(muted); mutedRef.current = muted;
  const pendingSeek = useRef<number | null>(null);
  const pendingSeekTimer = useRef(0);
  const pendingVol = useRef<number | null>(null);
  const pendingVolTimer = useRef(0);

  const seekBy = useCallback((delta: number, source: string) => {
    const dur = durationRef.current;
    const base = pendingSeek.current ?? timeRef.current;
    const target = Math.max(0, dur > 0 ? Math.min(dur - 0.5, base + delta) : base + delta);
    pendingSeek.current = target;
    window.clearTimeout(pendingSeekTimer.current);
    pendingSeekTimer.current = window.setTimeout(() => { pendingSeek.current = null; }, 700);
    videoRef.current?.seek(target, source);
    const shown = Math.round(target - (timeRef.current || 0));
    showOsd({ kind: "seek", text: `${fmtTime(target)} / ${fmtTime(dur)}`, sub: `${shown >= 0 ? "+" : "−"}${Math.abs(shown)}s` });
  }, [showOsd]);

  const volumeBy = useCallback((delta: number) => {
    // 静音中：调大先解除静音；调小只提示，不要把“静音”悄悄变成有声
    if (mutedRef.current && delta < 0) { showOsd({ kind: "volume", text: "已静音", pct: 0 }); return; }
    const base = pendingVol.current ?? volRef.current;
    const v = Math.round(Math.max(0, Math.min(1, base + delta)) * 100) / 100;
    pendingVol.current = v;
    window.clearTimeout(pendingVolTimer.current);
    pendingVolTimer.current = window.setTimeout(() => { pendingVol.current = null; }, 500);
    setVolume(v);
    showOsd({ kind: "volume", text: v === 0 ? "静音" : `音量 ${Math.round(v * 100)}%`, pct: v });
  }, [setVolume, showOsd]);

  /* 触控板双指（或鼠标滚轮）：横向 = 进度，纵向 = 音量。仅桌面端；
     手指方向为准——与系统「自然滚动」设置无关（WebKit 用 webkitDirectionInvertedFromDevice 还原）。 */
  useEffect(() => {
    const el = boxRef.current;
    if (!el || !isDesktop || !active || controlsLocked) return;
    const track = createWheelTracker();
    const scrollableAncestor = (target: EventTarget | null) => {
      for (let n = target as HTMLElement | null; n && n !== el; n = n.parentElement) {
        if (!(n instanceof HTMLElement)) continue;
        const oy = getComputedStyle(n).overflowY;
        if ((oy === "auto" || oy === "scroll") && n.scrollHeight > n.clientHeight + 1) return true;
      }
      return false;
    };
    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey) return; // 触控板捏合缩放，交给原有逻辑
      if (scrollableAncestor(e.target)) return; // 简介等可滚动区域保持原生滚动
      e.preventDefault();
      const act = track(e as WheelEvent & { webkitDirectionInvertedFromDevice?: boolean }, performance.now());
      if (!act) return;
      // 横向每凑够一步就是 ±5 秒，和 ←→ 键一致（seekBy 自带连续步进的合并）
      if (act.kind === "seek") seekBy(act.seconds, "trackpad_swipe");
      else volumeBy(act.delta);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [isDesktop, active, controlsLocked, seekBy, volumeBy]);

  /* 键盘 */
  useEffect(() => {
    if (!active || controlsLocked) return;
    const fn = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      // 只在真正输入文字时放行。滑块（进度 / 音量）点过之后会一直拿着焦点，
      // 如果也放行，方向键就变成滑块自己的原生步进，上下键不再调音量、左右键步长也和划动不一致。
      const typing = !!t && (t.isContentEditable || t.tagName === "TEXTAREA"
        || (t.tagName === "INPUT" && !["range", "checkbox", "radio", "button"].includes((t as HTMLInputElement).type)));
      if (typing) return;
      if (subOpen) { if (e.key === "Escape") setSubOpen(false); return; }
      if (panel) { if (e.key === "Escape") setPanel(null); return; }
      switch (e.key) {
        case "Escape": if (fs) { e.preventDefault(); toggleFull(); } break;
        // 字幕：V 在 关 → 双语 → 中文 → 原文 间切换（还没有字幕就打开菜单）；[ ] 调整字幕快慢
        case "v": case "V":
          if (!subs.supported) break;
          if (!subDone) { setSubOpen(true); break; }
          { const m = nextSubMode(subMode, subs.translated); setSubMode(m); showOsd({ kind: "seek", text: `字幕：${({ off: "关闭", zh: "中文", orig: "原文", both: "双语" })[m]}` }); }
          break;
        case "[": case "]":
          if (!subDone) break;
          { const d = Math.round((subDelay + (e.key === "]" ? 0.5 : -0.5)) * 10) / 10; setSubDelay(d); showOsd({ kind: "seek", text: `字幕${d >= 0 ? "延后" : "提前"} ${Math.abs(d)} 秒` }); }
          break;
        // ↑↓ 音量，←→ 进度（Shift 加大步长）；切上一个 / 下一个视频改用 PageUp / PageDown 与右侧按钮
        case "ArrowUp": e.preventDefault(); volumeBy(e.shiftKey ? 0.01 : 0.05); break;
        case "ArrowDown": e.preventDefault(); volumeBy(e.shiftKey ? -0.01 : -0.05); break;
        case "ArrowLeft": e.preventDefault(); seekBy(e.shiftKey ? -15 : -5, "keyboard_shortcut"); break;
        case "ArrowRight": e.preventDefault(); seekBy(e.shiftKey ? 15 : 5, "keyboard_shortcut"); break;
        case "PageDown": e.preventDefault(); stepDir(1); break;
        case "PageUp": e.preventDefault(); stepDir(-1); break;
        case " ": e.preventDefault(); videoRef.current?.toggle(); break;
        case "f": case "F": toggleFull(); break;
        case "t": case "T": setTheater((v) => !v); break;
        case "m": case "M": setMuted((v) => !v); break;
        case "l": case "L": onLike(); break;
        case "s": case "S": onFav(); break;
        case "c": case "C": setPanel("comments"); break;
        case "e": case "E": setPanel("episodes"); break;
        default: break;
      }
    };
    window.addEventListener("keydown", fn);
    return () => window.removeEventListener("keydown", fn);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, controlsLocked, panel, subOpen, subDone, subDelay, subMode, subs.supported, subs.translated, index, stepDir, seekBy, volumeBy, fs]);

  /* 安卓返回键：面板打开时先关面板 */
  useEffect(() => {
    if (!panel) { setBackHandler(null); return undefined; }
    setBackHandler(() => { setPanel(null); return true; });
    return () => setBackHandler(null);
  }, [panel]);

  /* 桌面全屏：窗口进入系统全屏 + 应用进入沉浸模式（隐藏标题栏、侧栏、右侧栏，只留视频和播放控制）。
     不用网页的 requestFullscreen：它在 WebView 里没有可靠效果，失败还被静默吞掉。 */
  const toggleFull = () => {
    if (!isDesktop) return;
    if (fs) { exitFs(); void setWindowFullscreen(false); }
    else { enterFs(true); void setWindowFullscreen(true); }
  };
  /* 离开这个播放页（切标签 / 打开别的页面）时退出全屏，免得整个界面都藏起来回不去 */
  useEffect(() => {
    if (isDesktop && !active && fs) { setFs(false); void setWindowFullscreen(false); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active]);

  /* —— 长按 2x（上滑锁定） / 横滑快进快退 / 单击暂停 / 双击左右快退快进 —— */
  /* 双击：画面右半边 = 快进、左半边 = 快退，每次 TAP_SEEK_SEC 秒；双击之后在同一边接着点，每点一下再跳一次（不用再双击）。
     为了分辨单击和双击，单击（播放 / 暂停、全屏里显示控件）要等 DOUBLE_TAP_MS 确认不是双击后才生效。 */
  const tapRef = useRef<{ t: number; side: -1 | 1; combo: number; timer: number } | null>(null);
  const clearTap = () => { if (tapRef.current?.timer) window.clearTimeout(tapRef.current.timer); tapRef.current = null; };
  const onDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (isDesktop || controlsLocked || !active) return;
    pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointersRef.current.size === 2) {
      const pts = [...pointersRef.current.values()];
      const d = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y) || 1;
      pinchRef.current = {
        d0: d,
        mx0: (pts[0].x + pts[1].x) / 2,
        my0: (pts[0].y + pts[1].y) / 2,
        s0: zoom.s,
        x0: zoom.x,
        y0: zoom.y,
      };
      if (gesture.current?.timer) window.clearTimeout(gesture.current.timer);
      gesture.current = null;
      if (holdRef.current) { holdRef.current = false; setHoldSpeed(false); }
      lockArmedRef.current = false;
      setLockArmed(false);
      setZoom((z) => ({ ...z, g: true }));
      return;
    }
    if (gesture.current || e.button !== 0) return;
    const el = e.currentTarget;
    const width = el.clientWidth || 1;
    const left = el.getBoundingClientRect().left;
    try { el.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    const g = {
      x: e.clientX, y: e.clientY, startY: e.clientY, t: Date.now(), width, left,
      mode: "idle" as "idle" | "hold" | "swipe" | "pan",
      playing: videoRef.current?.el()?.paused === false,
      timer: window.setTimeout(() => {
        const cur = gesture.current;
        if (!cur || cur.mode !== "idle") return;
        cur.mode = "hold";
        holdRef.current = true;
        setHoldSpeed(true);
        setLockArmed(false);
        lockArmedRef.current = false;
        try { navigator.vibrate?.(25); } catch { /* ignore */ }
      }, 380) as unknown as number,
    };
    gesture.current = g;
  };

  const onMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (pointersRef.current.has(e.pointerId)) {
      pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    }
    const p = pinchRef.current;
    if (p && pointersRef.current.size >= 2) {
      const pts = [...pointersRef.current.values()];
      const d = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y) || 1;
      const mx = (pts[0].x + pts[1].x) / 2;
      const my = (pts[0].y + pts[1].y) / 2;
      const s = Math.min(4, Math.max(1, p.s0 * (d / p.d0)));
      setZoom({ s, x: p.x0 + (mx - p.mx0), y: p.y0 + (my - p.my0), g: true });
      return;
    }
    const g = gesture.current;
    if (!g || isDesktop) return;
    const dx = e.clientX - g.x;
    const dy = e.clientY - g.y;

    /* 长按中：上滑 64px 进入「松开即锁定」 */
    if (g.mode === "hold") {
      const armed = g.startY - e.clientY > 64;
      if (armed !== lockArmedRef.current) {
        lockArmedRef.current = armed;
        setLockArmed(armed);
      }
      return;
    }

    if (g.mode === "idle") {
      if (Math.abs(dx) > 14 && Math.abs(dx) > Math.abs(dy)) {
        if (g.timer) window.clearTimeout(g.timer);
        g.mode = "swipe";
      } else if (Math.abs(dy) > 14) {
        if (g.timer) window.clearTimeout(g.timer);
        g.mode = "pan";
      }
      return;
    }
  };

  const onUp = (cancelled = false, e?: React.PointerEvent<HTMLDivElement>) => {
    if (e) pointersRef.current.delete(e.pointerId);
    if (pointersRef.current.size < 2 && pinchRef.current) {
      pinchRef.current = null;
      // 松手后小于 1.05x 就归位，避免残留"歪着"的画面
      setZoom((z) => (z.s < 1.05 ? { s: 1, x: 0, y: 0, g: false } : { s: z.s, x: z.x, y: z.y, g: false }));
    }
    const g = gesture.current;
    gesture.current = null;
    /* 长按状态必须无条件复位：切集 / 组件重建会把手势对象清掉，
       但 holdRef 若留在 true，下面的 touchmove 会一直 preventDefault，
       整个列表就再也滑不动（表现为「播放后不能上滑」）。 */
    if (holdRef.current) { holdRef.current = false; setHoldSpeed(false); }
    const wasLockArmed = lockArmedRef.current;
    if (lockArmedRef.current) { lockArmedRef.current = false; setLockArmed(false); }
    if (!g) return;
    if (g.timer) window.clearTimeout(g.timer);

    if (g.mode === "hold") {
      holdRef.current = false;
      setHoldSpeed(false);
      if (!cancelled && wasLockArmed) {
        setSpeedLock(true);
        toast("已锁定 2.0x 倍速 · 点顶部标签解除", "info");
      }
      lockArmedRef.current = false;
      setLockArmed(false);
      return;
    }
    /* 横滑：手指往右滑 = 快进、往左滑 = 快退（和进度条方向一致），每滑一次 SWIPE_SEEK_SEC 秒（连着滑会累加） */
    if (g.mode === "swipe") {
      const dx = e ? e.clientX - g.x : 0;
      if (!cancelled && Math.abs(dx) > 48) {
        clearTap();
        seekBy(dx > 0 ? SWIPE_SEEK_SEC : -SWIPE_SEEK_SEC, "mobile_swipe");
        try { navigator.vibrate?.(10); } catch { /* ignore */ }
      }
      return;
    }
    /* 上下划手势（swipeEp 开启时 overlay 是 touch-action:none，
       原生滚动不参与，这里抬手一次性判定；关着时走原生滚动切剧） */
    if (!cancelled && e && g.mode === "pan") {
      const dy = e.clientY - g.startY;
      const dx2 = e.clientX - g.x;
      if (Math.abs(dy) > 56 && Math.abs(dy) > Math.abs(dx2)) {
        const dir = dy < 0 ? 1 : -1;
        const ep = epMap[curId] || 1;
        const total = episodes.length;
        const want = dir === 1 ? nextEpisodeNumber(episodes, ep) : previousEpisodeNumber(episodes, ep);
        if (swipeEp && kind === "video" && want != null) {
          setEpMap((m) => ({ ...m, [curId]: want }));
          toast(`第 ${want}集${total ? ` / ${total}` : ""}`, "info");
          try { navigator.vibrate?.(12); } catch { /* ignore */ }
          return;
        }
        if (swipeEp) { go(dir); return; }
      }
    }
    if (!cancelled && g.mode === "idle" && Date.now() - g.t < 260) {
      const now = Date.now();
      const side: -1 | 1 = g.x - g.left < g.width / 2 ? -1 : 1;
      const prev = tapRef.current;
      // 第二下（或双击之后在同一边接着点）：快进 / 快退，不再当单击
      if (prev && prev.side === side && g.t - prev.t < (prev.combo ? 650 : DOUBLE_TAP_MS)) {
        if (prev.timer) window.clearTimeout(prev.timer);
        tapRef.current = { t: now, side, combo: prev.combo + 1, timer: 0 };
        seekBy(side * TAP_SEEK_SEC, "mobile_double_tap");
        try { navigator.vibrate?.(10); } catch { /* ignore */ }
        return;
      }
      clearTap();
      const timer = window.setTimeout(() => { tapRef.current = null; singleTap(); }, DOUBLE_TAP_MS) as unknown as number;
      tapRef.current = { t: now, side, combo: 0, timer };
    }
  };

  const singleTap = () => {
    {
      // 手机：全屏里点一下 = 显示 / 隐藏控件；其余时候点一下 = 播放 / 暂停（和绝大多数视频应用一致，不需要学双击）
      // 停在片尾（播完了，或最后一两秒卡住被兜底暂停的）：点一下 = 从头重播，一下就够
      const el = videoRef.current?.el();
      const atEnd = !!el && el.paused && (el.ended || (duration > 0 && duration - el.currentTime < 2));
      if (atEnd) { setIdle(false); videoRef.current?.seek(0, "replay"); videoRef.current?.play(); }
      else if (!isDesktop && fs) {
        // 全屏：暂停着，点一下 = 播放（画面中央有个大播放图标，点它就该播）；正在播时点一下 = 显示 / 隐藏控件
        if (el && el.paused) { setIdle(false); videoRef.current?.toggle(); } else setIdle((v) => !v);
      } else videoRef.current?.toggle();
    }
  };

  useEffect(() => {
    if (!active || controlsLocked) onUp(true);
    // Cancel pending gestures when the page is hidden or controls are locked.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, controlsLocked]);

  useEffect(() => () => {
    if (gesture.current?.timer) window.clearTimeout(gesture.current.timer);
    clearTap();
    gesture.current = null;
    holdRef.current = false;
    lockArmedRef.current = false;
  }, [playKey]);

  /* 进出全屏：iOS 会在这时把播放打断，过渡期多补几次 play() */
  const keepAlive = useCallback(() => {
    for (const t of keepAliveTimers.current) window.clearTimeout(t);
    keepAliveTimers.current = [];
    for (const delay of [50, 150, 300, 500, 800, 1200]) {
      keepAliveTimers.current.push(window.setTimeout(() => {
        const v = videoRef.current?.el();
        if (v && v.paused && !v.ended) videoRef.current?.play(); // 播完了的别又从头播起来（退出全屏时会触发）
      }, delay) as unknown as number);
    }
  }, []);

  const enterFs = useCallback((landscape: boolean) => {
    setClean(false);
    setFs(true);
    wake();
    keepAlive();
    if (!isDesktop) {
      try { void api.setOrientation(landscape); } catch { /* ignore */ }
      if (landscape) {
        try {
          (screen.orientation as unknown as { lock?: (o: string) => Promise<void> })?.lock?.("landscape")?.catch(() => {});
        } catch { /* ignore */ }
      }
    }
  }, [isDesktop, keepAlive, setClean, setFs]);

  const exitFs = useCallback(() => {
    setClean(false);
    setFs(false);
    keepAlive();
    if (!isDesktop) {
      try { void api.setOrientation(false); } catch { /* ignore */ }
      try { screen.orientation?.unlock?.(); } catch { /* ignore */ }
    }
  }, [isDesktop, keepAlive, setClean, setFs]);

  /* 若用户在视频首帧宽高解析出来前已点进全屏，解析出横屏后自动补发横屏方向请求 */
  useEffect(() => {
    if (isDesktop || !fs || !landscapeVideo) return;
    try { void api.setOrientation(true); } catch { /* ignore */ }
    try {
      (screen.orientation as unknown as { lock?: (o: string) => Promise<void> })?.lock?.("landscape")?.catch(() => {});
    } catch { /* ignore */ }
  }, [isDesktop, fs, landscapeVideo]);

  /* 系统真旋转了（iOS 原生请求成功后），CSS 就不再转 90°；
     物理横置手机时自动进入全屏，竖回时自动退出全屏（对齐 LNPANDY 版）。 */
  useEffect(() => {
    if (isDesktop) return undefined;
    const onViewportChange = () => {
      const isLand = window.innerWidth > window.innerHeight;
      setVpLandscape((prev) => {
        if (prev !== isLand && active) {
          setFs(isLand);
          keepAlive();
        }
        return isLand;
      });
    };
    window.addEventListener("resize", onViewportChange);
    window.addEventListener("orientationchange", onViewportChange);
    return () => {
      window.removeEventListener("resize", onViewportChange);
      window.removeEventListener("orientationchange", onViewportChange);
    };
  }, [isDesktop, active, setFs, keepAlive]);

  /* 全屏切换或视口旋转后校准滚动容器 scrollTop：
     - 进入全屏时非当前项已隐藏，当前项位于顶部 scrollTop = 0；
     - 退出全屏回到竖屏列表时，立即把 scrollTop 对齐到 index * clientHeight，
       防止错位到其它视频封面（「横屏播放变成别的剧集」的根因）。 */
  useEffect(() => {
    const el = boxRef.current;
    if (!el) return undefined;
    if (fs) {
      el.scrollTop = 0;
      return undefined;
    }
    const syncScroll = () => {
      const box = boxRef.current;
      if (!box || fs) return;
      box.scrollTop = index * (box.clientHeight || 1);
    };
    syncScroll();
    const raf = requestAnimationFrame(syncScroll);
    const t1 = window.setTimeout(syncScroll, 120);
    const t2 = window.setTimeout(syncScroll, 350);
    return () => {
      cancelAnimationFrame(raf);
      window.clearTimeout(t1);
      window.clearTimeout(t2);
    };
  }, [fs, vpLandscape, index]);

  useEffect(() => () => {
    for (const t of keepAliveTimers.current) window.clearTimeout(t);
    keepAliveTimers.current = [];
  }, []);

  const lockControls = () => { setPanel(null); setControlsLocked(true); toast("已锁定，防止误触。点画面里的小锁解除", "info"); };

  /* 长按倍速期间禁止原生滚动，否则上滑会被列表吃掉、锁不住倍速 */
  useEffect(() => {
    if (isDesktop) return undefined;
    const el = boxRef.current;
    if (!el) return undefined;
    const fn = (e: TouchEvent) => { if (holdRef.current && gesture.current?.mode === "hold") e.preventDefault(); };
    el.addEventListener("touchmove", fn, { passive: false });
    return () => el.removeEventListener("touchmove", fn);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isDesktop, videoIds.length]);

  /* —— 进度条拖动（旋转舞台下按 Y 轴换算） —— */
  const barPctAt = (clientX: number, clientY: number) => {
    const r = barRef.current?.getBoundingClientRect();
    if (!r) return null;
    const span = rotated ? r.height : r.width;
    if (!span) return null;
    const raw = rotated ? (clientY - r.top) / span : (clientX - r.left) / span;
    return Math.max(0, Math.min(1, raw));
  };
  const barSeekTo = (clientX: number, clientY: number) => {
    const pct = barPctAt(clientX, clientY);
    if (pct == null) return null;
    setBarPct(pct);
    return pct;
  };
  const onBarDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.stopPropagation();
    videoRef.current?.trace("seek.input.down", { input: "mobile_bar" });
    barScrub.current = true;
    try { (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId); } catch { /* ignore */ }
    barSeekTo(e.clientX, e.clientY);
  };
  const onBarMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!barScrub.current) return;
    e.stopPropagation();
    videoRef.current?.trace("seek.input.move", { input: "mobile_bar" });
    barSeekTo(e.clientX, e.clientY);
  };
  const onBarUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!barScrub.current) return;
    barScrub.current = false;
    e.stopPropagation();
    const pct = barPctAt(e.clientX, e.clientY);
    if (pct != null && duration) {
      const target = pct * duration;
      videoRef.current?.trace("seek.input.up", { input: "mobile_bar", target });
      videoRef.current?.seek(target, "mobile_bar");
      setTime(target);
    }
    setBarPct(null);
  };

  const requireLogin = () => { if (!user) { setLoginOpen(true); return false; } return true; };

  const onLike = () => {
    if (!curId) return;
    const on = toggleLikeLocal(curId);
    setHeartBurst((n) => n + 1);
    toast(on ? "已加入喜欢" : "已取消喜欢", on ? "heart" : "info");
    if (requireLogin()) { if (kind === "post") api.postLike(curId, on).catch(() => {}); else api.like(curId, curEp, on).catch(() => {}); }
  };

  const onFav = () => {
    if (!curId) return;
    const on = toggleFavLocal(curId);
    toast(on ? "已收藏" : "已取消收藏", on ? "star" : "info");
    if (requireLogin()) { if (kind === "post") api.postCollect(curId, on).catch(() => {}); else api.collect(curId, on).catch(() => {}); }
  };

  const onFollow = () => {
    const uid = meta.authorId > 0 ? meta.authorId : undefined;
    if (!uid) return;
    const on = toggleFollowLocal(uid);
    toast(on ? `已关注 ${detail?.author?.name}` : "已取消关注", on ? "ok" : "info");
    if (requireLogin()) api.follow(uid, on).catch(() => {});
  };

  const pickEp = (ep: number) => {
    setEpMap((m) => ({ ...m, [curId]: ep }));
    setPanel(null);
  };

  const likeCount = useMemo(() => {
    const base = meta.like;
    return base + (isLiked(curId) ? 1 : 0);
  }, [meta.like, curId, isLiked]);

  if (!videoIds.length) {
    return <div className="absolute inset-0 bg-black flex items-center justify-center"><div className="w-9 h-9 spinner" /></div>;
  }

  const nextEp = episodes.length ? nextEpisodeNumber(episodes, curEp) : null;
  const prevEp = episodes.length ? previousEpisodeNumber(episodes, curEp) : null;

  return (
    <div
      className={`hg-player-ui ${rotated ? "fs-landscape" : (!isDesktop && fs ? "fs-immersive" : "absolute inset-0")} overflow-hidden bg-black player-root ${controlsLocked ? "is-locked" : ""} ${isDesktop ? "player-surface" : ""} ${theater ? "is-theater" : ""} ${isDesktop && idle ? "is-idle" : ""}`}
      onPointerMove={() => { if (isDesktop) wake(); }}>
      {/* 手机全屏的控件不自动隐藏、也不在按下时「唤醒」：显示 / 隐藏只由「点一下画面」切换（见 onUp）。
          以前这里按下就 wake()，抬起时又被 onUp 切回隐藏——净效果是点多少次都叫不回控件。 */}
      <div className="absolute inset-0" inert={controlsLocked}>
      {/* 氛围背景 */}
      <div className="absolute inset-0 scale-110 blur-3xl opacity-25 pointer-events-none">
        {posterUrl && <img src={posterUrl} alt="" className="w-full h-full object-cover" />}
      </div>

      {osd && (
        <div className="absolute left-1/2 top-[12%] -translate-x-1/2 z-30 pointer-events-none rounded-full bg-black/65 text-white backdrop-blur px-4 py-2 flex items-center gap-2.5 text-[13px] a-rise" role="status" aria-live="polite">
          {osd.kind === "volume" ? (
            <>
              {(osd.pct ?? 0) === 0 ? <IVolMute size={16} /> : <IVol size={16} />}
              <div className="w-28 h-1.5 rounded-full bg-white/25 overflow-hidden"><div className="h-full bg-white" style={{ width: `${Math.round((osd.pct ?? 0) * 100)}%` }} /></div>
              <span className="tabular-nums min-w-[4.5em] text-right">{osd.text}</span>
            </>
          ) : (
            <>
              <span className="tabular-nums">{osd.text}</span>
              {osd.sub && <span className="tabular-nums text-white/70">{osd.sub}</span>}
            </>
          )}
        </div>
      )}

      <div ref={boxRef} onScroll={onScroll}
        className={`absolute inset-y-0 left-0 no-bar ${fs ? "overflow-hidden" : "overflow-y-scroll snap-y snap-mandatory overscroll-y-contain"}`}
        style={{ right: isDesktop && panel ? 372 : 0, transition: "right .3s cubic-bezier(.2,0,0,1)" }}>
        {videoIds.map((vid, i) => {
          const isActive = i === index;
          return (
            <section key={vid} className={`${fs && !isActive ? "hidden" : "relative w-full h-full"} snap-start snap-always overflow-hidden`}>
              {isActive && playUrl ? (
                <div className="absolute inset-0" style={{ touchAction: swipeEp ? "none" : "pan-y" }}
                  onPointerDown={onDown} onPointerMove={onMove} onPointerUp={(e) => onUp(false, e)} onPointerCancel={(e) => onUp(true, e)} onLostPointerCapture={(e) => onUp(true, e)}>
                <div style={{ position: "absolute", inset: 0, transform: `translate3d(${zoom.x}px, ${zoom.y}px, 0) scale(${zoom.s})`, transformOrigin: "center center", transition: zoom.g ? "none" : "transform .18s ease-out" }}>
                <VideoSurface ref={videoRef} src={playUrl} poster={posterUrl} autoPlay={autoPlayNow} active={active} muted={muted}
                  diagnosticContext={{ active, view: mode, kind, video_id: curId, episode: curEp }}
                  volume={volume} rate={effRate}
                  fit={isDesktop ? "contain" : landscapeVideo ? (fs || vpLandscape ? "contain" : portraitFit) : (vpLandscape ? "contain" : "cover")}
                  onClick={() => { if (isDesktop) videoRef.current?.toggle(); }}
                  onTime={onTimeTick}
                  onDuration={onDurationTick}
                  onSize={(w, h) => setVsize((prev) => (prev.w === w && prev.h === h ? prev : { w, h }))}
                  onPlaying={() => { endedRef.current = ""; setPaused(false); setWaiting(false); setHold(false); }}
                  onPause={() => setPaused(true)}
                  onWaiting={() => setWaiting(true)}
                  onEnded={() => {
                    if (endedRef.current === playKey) return;   // 「ended 事件」和「接近结尾」检测都可能触发：同一次播放只处理一次
                    endedRef.current = playKey;
                    addHistory(curId, curEp, duration || time, duration || time);   // 看完了：历史里记成满格，不留在 0:25 这种半截
                    if (nextEp != null) pickEp(nextEp);
                    else if (store.queue.length) {
                      // 队列里有排着的，播完自动接下一个：首页里直接翻页，其它入口（搜索 / 分类…）回到首页主播放器去播
                      toast(`接着播放队列里的：${store.queue[0].title}`, "info");
                      if (mode === "home") go(1); else store.playInHome(store.queue[0]);
                    } else if (mode !== "home" && index < videoIds.length - 1) {
                      go(1);   // 搜索 / 分类的结果当成一个播放列表：没有排队的就接着放下一部
                    } else {
                      toast("播放完了，点一下画面重播", "info");
                    }
                  }}
                  onError={(m) => {
                    setErr(m);
                    if (preferHevc && hevcUrl) {
                      setPreferHevc(false);
                      toast("高清播不了，已切回标准", "info");
                    }
                  }} />
                </div>
                </div>
              ) : (
                <div className="absolute inset-0">
                  {/* 每一屏用它自己那部的封面（以前这里先取了「当前在播」那部的封面，上下滑时下一屏先露出上一部的画面 = 残影） */}
                  <Img src={details[vid]?.cover || cards[vid]?.cover || posts[vid]?.cover || ""} eager={Math.abs(i - index) <= 1} />
                  <div className="absolute inset-0" style={{ background: "rgba(0,0,0,.25)" }} />
                </div>
              )}

              {/* 图文帖：没有视频就给个正文入口 */}
              {isActive && kind === "post" && !!post && !post.video_url && (
                <div className="absolute inset-0 z-10 flex items-center justify-center">
                  <button type="button" onClick={() => setPanel("article")}
                    className="flex items-center gap-2 h-11 px-5 rounded-full text-[13.5px] font-semibold pressable elev-3"
                    style={{ background: "rgba(255,255,255,.94)", color: "#0b0e15" }}>
                    <IFileText size={17} />查看图文详情
                  </button>
                </div>
              )}

              {/* 只剩极薄一层：给白字垫底用，不再往下压成黑边 */}
              <div className="absolute inset-0 pointer-events-none"
                style={{ background: "linear-gradient(0deg, rgba(8,11,15,.3) 0, rgba(11,14,20,.06) 18%, transparent 36%)" }} />

              {/* 字幕 */}
              {isActive && subDone && subMode !== "off" && (
                <SubtitleLayer cues={subs.cues} mode={subMode} translated={subs.translated} delay={subDelay} getTime={getVideoTime}
                  bottom={!isDesktop ? (fs ? "max(12%, 96px)" : "calc(var(--sab, 0px) + 166px)") : undefined} />
              )}

              {/* 顶部 */}
              {!fs && !clean && mode === "context" ? (
                isDesktop ? (
                  <div className="desktop-context-header">
                    <button onClick={onBack} aria-label="返回"><IBack size={17} /></button>
                    <span>{title}</span>
                    <small>{index + 1} / {videoIds.length}</small>
                  </div>
                ) : (
                  <div className="absolute inset-x-0 z-20 flex items-center gap-2 px-2.5" style={{ top: "calc(var(--sat, 0px) + 8px)", paddingRight: 148 }}>
                    <button onClick={onBack} aria-label="返回" className="hg-chip w-9 h-9 rounded-full flex items-center justify-center pressable elev-1"><IBack size={20} /></button>
                    <span className="text-[14.5px] font-semibold hg-ink hg-ov-shadow truncate">{title}</span>
                    <span className="ml-auto px-2 py-0.5 rounded-full hg-chip text-[11px] font-semibold" style={{ color: "rgba(255,255,255,.9)" }}>{index + 1} / {videoIds.length}</span>
                  </div>
                )
              ) : null}

              {/* 竖屏下的快捷操作（#19）：
                  横版视频 → 保持原样，居中横排一条（画面上下有黑边，居中不压主体）；
                  竖版视频 → 只剩「切集」图标，贴右边缘，避免压住画面正中。
                  显隐用 opacity + 轻微位移过渡（不卸载），净屏/全屏时慢慢淡出。 */}
              {!isDesktop && (
                <div
                  className={landscapeVideo
                    ? "absolute z-20 w-max max-w-[calc(100%-24px)] whitespace-nowrap"
                    : "absolute z-20"}
                  aria-hidden={!(isActive && capsuleOn)}
                  style={{
                    left: landscapeVideo ? "50%" : undefined,
                    right: landscapeVideo ? undefined : 8,
                    top: landscapeVideo ? "64%" : "auto",
                    bottom: landscapeVideo ? undefined : `calc(var(--sab, 0px) + ${bottomInset + 460}px)`,
                    transform: landscapeVideo
                      ? `translate(-50%, ${isActive && capsuleOn ? 0 : 10}px)`
                      : `translateY(${isActive && capsuleOn ? 0 : 10}px)`,
                    opacity: isActive && capsuleOn ? 1 : 0,
                    pointerEvents: isActive && capsuleOn ? "auto" : "none",
                    transition: "opacity .38s cubic-bezier(.4,0,.2,1), transform .38s cubic-bezier(.4,0,.2,1)",
                  }}>
                  <div className={landscapeVideo
                    ? "inline-flex items-center gap-0.5 h-8 px-1 rounded-full backdrop-blur-xl elev-2 whitespace-nowrap"
                    : "flex flex-col items-stretch gap-1 p-1 rounded-[18px] backdrop-blur-xl elev-2"}
                    style={{ background: "rgba(12,15,22,.58)", boxShadow: "inset 0 0 0 1px rgba(255,255,255,.09)" }}>
                    {landscapeVideo && (
                      <>
                        <button type="button" onClick={() => {
                          if (zoom.s > 1.05) { setZoom({ s: 1, x: 0, y: 0, g: false }); setPortraitFit("contain"); }
                          else setPortraitFit((f) => (f === "contain" ? "cover" : "contain"));
                        }} className="whitespace-nowrap flex items-center justify-center gap-1 h-[26px] px-3 rounded-full text-[11px] font-semibold pressable transition-colors duration-150"
                          style={{ color: "rgba(255,255,255,.9)" }}>
                          {zoom.s > 1.05 ? `还原 ${zoom.s.toFixed(1)}x` : portraitFit === "contain" ? "铺满" : "适应"}
                        </button>
                        <button type="button" onClick={() => enterFs(true)}
                          className="whitespace-nowrap flex items-center justify-center gap-1 h-[26px] px-3 rounded-full text-[11px] font-semibold pressable transition-colors duration-150"
                          style={{ color: "rgba(255,255,255,.9)" }}>
                          <IExpand size={13} /><span>横屏</span>
                        </button>
                      </>
                    )}
                    {!landscapeVideo && zoom.s > 1.05 && (
                      <>
                        <button type="button" onClick={() => setZoom({ s: 1, x: 0, y: 0, g: false })}
                          className="whitespace-nowrap flex items-center justify-center gap-1 h-[26px] px-3 rounded-full text-[11px] font-semibold pressable transition-colors duration-150"
                          style={{ color: "rgba(255,255,255,.9)" }}>
                          还原 {zoom.s.toFixed(1)}x
                        </button>
                      </>
                    )}
                  </div>
                </div>
              )}
              {/* 右侧操作栏（移动端）：收藏 / 评论 / 全屏 / 分享
                  颜色写死不跟主题走：浅色主题下这些字必须仍是白色 */}
              {!fs && !clean && !isDesktop && (
                <div className="absolute right-3 z-20 flex flex-col items-center gap-[16px]"
                  style={{ bottom: `calc(var(--sab, 0px) + ${bottomInset + 92}px)` }}>
                  {episodes.length > 1 && (
                    <button type="button" onClick={() => { setSwipeEp(!swipeEp); toast(swipeEp ? "上下划切集已关闭" : "上下划切集已开启"); }}
                      className="flex flex-col items-center gap-1 pressable" aria-pressed={swipeEp} aria-label="上下划切集开关">
                      <IVertSwap size={26} className={swipeEp ? "hg-gold hg-ov-shadow" : "hg-ink hg-ov-shadow"} />
                      <span className="text-[10.5px] hg-ov-shadow" style={{ color: swipeEp ? "#f3c969" : undefined }}>切集</span>
                    </button>
                  )}
                  {hevcUrl && (
                    <button type="button" onClick={() => { setPreferHevc(!preferHevc); toast(preferHevc ? "已切回标准画质" : "已切换高清 HEVC", "ok"); }}
                      className="flex flex-col items-center gap-1 pressable" aria-pressed={preferHevc} aria-label="画质切换">
                      <span className={`flex items-center justify-center h-[22px] min-w-[30px] px-1 rounded-md text-[10.5px] font-bold hg-ov-shadow ${preferHevc ? "bg-primary text-on-primary" : "hg-chip hg-ink-2"}`}>{preferHevc ? "HD" : "标清"}</span>
                      <span className="text-[10.5px] hg-ov-shadow" style={{ color: preferHevc ? "#fff" : undefined }}>{preferHevc ? "高清" : "标清"}</span>
                    </button>
                  )}
                  <button onClick={onFav} className="flex flex-col items-center gap-1 pressable" aria-pressed={isFav(curId)} aria-label="收藏">
                    {isFav(curId) ? <IStarF size={27} className="hg-gold" /> : <IStar size={27} className="hg-ink hg-ov-shadow" />}
                    <span className="text-[10.5px] hg-ink-2 hg-ov-shadow">收藏</span>
                  </button>
                  <button onClick={() => setPanel("comments")} className="flex flex-col items-center gap-1 pressable" aria-label="评论">
                    <ICommentF size={26} className="hg-ink hg-ov-shadow" />
                    <span className="text-[10.5px] hg-ink-2 hg-ov-shadow">评论</span>
                  </button>
                  <button onClick={() => enterFs(isLandscapeCurrent())} className="flex flex-col items-center gap-1 pressable" aria-label="全屏">
                    <IExpand size={26} className="hg-ink hg-ov-shadow" />
                    <span className="text-[10.5px] hg-ink-2 hg-ov-shadow">全屏</span>
                  </button>
                  <button onClick={shareLink} className="flex flex-col items-center gap-1 pressable" aria-label="分享">
                    <ILink size={25} className="hg-ink hg-ov-shadow" />
                    <span className="text-[10.5px] hg-ink-2 hg-ov-shadow">分享</span>
                  </button>
                  {subs.supported && kind === "video" && (
                    <button onClick={() => setSubOpen((v) => !v)} className="flex flex-col items-center gap-1 pressable" aria-label="字幕">
                      <ICaptions size={26} className={subDone && subMode !== "off" ? "hg-gold hg-ov-shadow" : "hg-ink hg-ov-shadow"} />
                      <span className="text-[10.5px] hg-ink-2 hg-ov-shadow">字幕</span>
                    </button>
                  )}
                </div>
              )}

              {/* 右侧操作栏（桌面） */}
              {!fs && !clean && isDesktop && (
              <div className="absolute z-20 flex flex-col items-center desktop-social">
                <div className="desktop-browse-inline">
                  <button onClick={() => stepDir(-1)} disabled={!canStep(-1)} aria-label="上一个" title="上一个 ↑">
                    <IChevronUp size={19} strokeWidth={1.8} />
                  </button>
                  <button onClick={() => stepDir(1)} disabled={!canStep(1)} aria-label="下一个" title="下一个 ↓">
                    <IChevronDown size={19} strokeWidth={1.8} />
                  </button>
                  <small>{String(index + 1).padStart(2, "0")} / {String(videoIds.length).padStart(2, "0")}</small>
                </div>

                {kind === "video" && (
                  <>
                    <button onClick={onLike} className="flex flex-col items-center gap-1 pressable" aria-pressed={isLiked(curId)}>
                      <span key={heartBurst} className={heartBurst ? "a-pop" : ""}>
                        {isLiked(curId) ? <IHeartF size={30} className="text-neon" /> : <IHeart size={30} className="text-white tsh" />}
                      </span>
                      <span className="text-[10.5px] text-white/90 tabular-nums">{fmt(likeCount)}</span>
                    </button>

                    <button onClick={() => setPanel("comments")} className="flex flex-col items-center gap-1 pressable">
                      <ICommentF size={27} className="text-white tsh" />
                      <span className="text-[10.5px] text-white/90 tabular-nums">{fmt(meta.comment)}</span>
                    </button>

                    <button onClick={onFav} className="flex flex-col items-center gap-1 pressable" aria-pressed={isFav(curId)}>
                      {isFav(curId) ? <IStarF size={27} className="hg-gold" /> : <IStar size={27} className="hg-ink hg-ov-shadow" />}
                      <span className="text-[10.5px] text-white/90 tabular-nums">{fmt(meta.collect)}</span>
                    </button>

                    <button onClick={() => setPanel("episodes")} className="flex flex-col items-center gap-1 pressable">
                      <IList size={26} className="text-white tsh" />
                      <span className="text-[10.5px] text-white/90">选集</span>
                    </button>
                  </>
                )}

                <button onClick={shareLink} className="flex flex-col items-center gap-1 pressable">
                  <ILink size={25} className="text-white tsh" />
                  <span className="text-[10.5px] text-white/90">分享</span>
                </button>
              </div>
              )}

              {/* 桌面：左下信息 */}
              {!fs && !clean && isDesktop && (
              <div className="desktop-video-meta">
                <div className="flex items-center gap-2">
                  <span className="text-[15px] font-bold text-white tsh truncate">@{meta.author}</span>
                  {episodes.length > 0 && (
                    <span className="shrink-0 px-1.5 py-px rounded-md text-[10px] font-bold text-white"
                      style={{ background: "rgba(255,255,255,.16)" }}>
                      第 {curEp}/{episodes.length} 集
                    </span>
                  )}
                   {hevcUrl && (
                     <button type="button" aria-pressed={preferHevc}
                       onClick={() => { setPreferHevc(!preferHevc); toast(preferHevc ? "已切回标准画质" : "已切换高清 HEVC", "ok"); }}
                       className={`shrink-0 h-[18px] px-1.5 rounded-md text-[10px] font-bold flex items-center pressable transition-colors ${preferHevc ? "bg-primary text-on-primary" : "text-white border border-white/30"}`}>
                       {preferHevc ? "HD" : "标清"}
                     </button>
                   )}
                   {!!meta.score && (
                  <span className="shrink-0 text-[11px] font-bold hg-gold hg-ov-shadow">{meta.score.toFixed(1)} 分</span>
                  )}
                </div>

                <p className="mt-1 text-[13.5px] leading-snug hg-ink-2 hg-ov-shadow clamp-2">{meta.title}</p>

                {/* 描述（单行，点开展开） */}
                <button onClick={() => setDescOpen((v) => !v)} className="mt-1 text-left w-full pressable group">
                  <p className={`text-[11.5px] leading-relaxed hg-ink-4 ${descOpen ? "" : "clamp-1"}`}>
                    {meta.desc || "暂无简介"}
                  </p>
                  <span className="text-[10.5px] hg-link font-semibold">{descOpen ? "收起" : "展开简介"}</span>
                </button>
              </div>
              )}

              {/* 移动端：标题 + 详情标签 + 进度线
                  不加任何压暗层——黑边彻底去掉，全靠文字阴影保读；
                  进度条轨道几乎不可见，只用白点标播放位置。 */}
              {!fs && !clean && !isDesktop && (
                <div className="absolute inset-x-0 z-20" style={{ bottom: `calc(var(--sab, 0px) + ${bottomInset}px)` }}>
                  <div className="relative px-4 pb-2 flex items-center gap-2">
                    {/* 每一屏显示它自己那部的标题（以前每屏都显示当前在播那部的，上下滑时下一屏先露出上一部的标题） */}
                    <p className="flex-1 min-w-0 text-[14px] font-semibold leading-snug hg-ink-2 hg-ov-shadow-strong clamp-2">{isActive ? meta.title : (details[vid]?.title || cards[vid]?.title || posts[vid]?.title || "")}</p>
                  </div>
                  <div className="relative pt-1.5 pb-2.5">
                    <div className="px-4 flex items-center justify-between">
                      <button onClick={() => setPanel("detail")}
                        className="flex items-center gap-0.5 text-[10.5px] font-medium hg-ink-3 hg-ov-shadow-strong pressable">
                        {isActive && episodes.length > 1 ? `详情 · 第 ${curEp} 集` : "详情"}<IChevR size={11} />
                      </button>
                      {/* 播放时间 / 进度只在当前这一屏渲染并跟着走：以前每一屏都有一份在跟着刷新（30 个进度条一起动画，播放时主线程一直忙，手机发烫） */}
                      {isActive && <span className="text-[11px] font-medium tabular-nums hg-ink-3 hg-ov-shadow-strong" aria-label="播放时间">{fmtTime(barPct != null ? barPct * (duration || 0) : time)} / {fmtTime(duration)}</span>}
                    </div>
                    {/* 两端往里缩：贴着屏幕边缘的拖动会被系统当成「返回」手势，直接退出应用 */}
                    <div ref={isActive ? barRef : undefined} className="mx-7 mt-2 relative" style={{ height: 14, touchAction: "none" }}
                      onPointerDown={isActive ? onBarDown : undefined} onPointerMove={isActive ? onBarMove : undefined} onPointerUp={isActive ? onBarUp : undefined} onPointerCancel={isActive ? onBarUp : undefined}>
                      {/* 轨道：几乎看不见，只暗示可拖动 */}
                      <div className="absolute inset-x-0 top-1/2 -translate-y-1/2 h-[2px] rounded-full overflow-hidden" style={{ background: "rgba(255,255,255,.1)" }}>
                        {/* 用 transform（缩放 / 平移）而不是 width / left：只在 GPU 合成层动，不触发排版 */}
                        <div className="h-full w-full rounded-full"
                          style={{ transform: `scaleX(${isActive ? barProgress : 0})`, transformOrigin: "left center", background: "rgba(255,255,255,.26)", transition: isActive && barPct === null ? "transform .25s linear" : "none" }} />
                      </div>
                      {/* 进度点：整个进度条唯一的实心元素 */}
                      <span className="absolute inset-x-0 top-1/2 h-0 pointer-events-none"
                        style={{ transform: `translateX(${(isActive ? barProgress : 0) * 100}%)`, transition: isActive && barPct === null ? "transform .25s linear" : "none" }}>
                        <span className="absolute left-0 top-0 w-[7px] h-[7px] rounded-full bg-white"
                          style={{ transform: "translate(-50%, -50%)", boxShadow: "0 0 8px rgba(0,0,0,.55)" }} />
                      </span>
                      {isActive && barPct !== null && (
                        <div className="absolute left-1/2 -translate-x-1/2 -top-8 px-2.5 py-1 rounded-md hg-chip-strong backdrop-blur-md text-[12px] font-bold tabular-nums whitespace-nowrap">
                          {fmtTime(barPct * (duration || 0))}
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              )}


              {/* 暂停 / 缓冲 */}
              {isActive && paused && !err && (
                <div className="absolute inset-0 z-10 flex items-center justify-center pointer-events-none">
                  <span className="w-[66px] h-[66px] rounded-full flex items-center justify-center backdrop-blur-md"
                    style={{ background: "rgba(0,0,0,.55)", boxShadow: "inset 0 0 0 1px rgba(255,255,255,.12)" }}>
                    <IPlayF size={28} className="hg-ink ml-0.5" />
                  </span>
                </div>
              )}
              {isActive && waiting && !err && !paused && (
                <div className="absolute inset-0 z-10 flex items-center justify-center pointer-events-none"><div className="w-9 h-9 spinner" /></div>
              )}
              {isActive && err && (
                <div className="absolute inset-0 z-20 flex items-center justify-center">
                  <div className="rounded-xl p-5 flex flex-col items-center gap-3 text-[13px] hg-ink-2" style={{ background: "rgba(0,0,0,.7)" }}>
                    <span>视频暂时无法加载</span>
                    <span className="text-[10.5px] hg-ink-4 max-w-[240px] text-center break-all">{err}</span>
                    <button className="hg-link text-[12.5px]" onClick={() => { autoRetry.current.n = 0; retryLoad(); }}>重试</button>
                  </div>
                </div>
              )}
            </section>
          );
        })}
      </div>

      {/* 桌面控制条 */}
      {isDesktop && (
        <PlayerControls
          paused={paused} time={time} duration={duration} buffered={buffered} rate={rate}
          muted={muted} volume={volume} theater={theater} fullscreen={fs}
          visible={active && !idle}
          seekEnabled={active && !controlsLocked}
          seekKey={playKey}
          prevDisabled={prevEp == null && index <= 0}
          prevTitle={prevEp != null ? "上一集" : "上一部 ↑"}
          nextDisabled={nextEp == null && index >= videoIds.length - 1}
          nextTitle={nextEp != null ? "下一集 E" : "下一部 ↓"}
          subtitle={subs.supported && kind === "video" ? { on: subDone && subMode !== "off", busy: subs.status.state === "queued" || subs.status.state === "running" } : undefined}
          onSubtitle={() => setSubOpen((v) => !v)}
          onToggle={() => videoRef.current?.toggle()}
          onSeek={(t, source) => { videoRef.current?.seek(t, source); setTime(t); }}
          onSeekInteraction={(phase, input, target, pointerTarget) => videoRef.current?.trace(`seek.input.${phase}`, { input, target, pointer_target: pointerTarget })}
          onRate={(r) => { setRate(r); videoRef.current?.rate(r); }}
          onMute={() => setMuted((m) => !m)}
          onVolume={(v) => setVolume(v)}
          onLock={lockControls}
          onTheater={() => setTheater((v) => !v)}
          onFullscreen={toggleFull}
          onPrev={() => {
            if (prevEp != null) pickEp(prevEp);
            else go(-1);
          }}
          onNext={() => {
            if (nextEp != null) pickEp(nextEp);
            else go(1);
          }}
        />
      )}

      {/* 字幕菜单 */}
      {subOpen && subs.caps && (
        <SubtitleMenu caps={subs.caps} status={subs.status} mode={subMode} translated={subs.translated} language={subs.language || subs.status.language || ""}
          count={subs.cues.length || subs.status.count || 0} desktop={isDesktop}
          onMode={(m) => { setSubMode(m); if (!isDesktop) setSubOpen(false); /* 手机上选完就收起，别让面板一直盖着画面 */ }} onStart={(lang, force) => subs.start(lang, force)} onCancel={subs.cancel} onRemove={async () => { await subs.remove(); }}
          onClose={() => setSubOpen(false)} />
      )}

      {/* 移动端：倍速状态 / 锁定提示 */}
      {!isDesktop && (holdSpeed || speedLock || rate !== 1) && (!fs || !idle) && (
        <button
          onClick={() => {
            if (speedLock) { setSpeedLock(false); toast("已解除倍速锁定", "info"); }
            else if (rate !== 1 && !holdSpeed) setRate(1);
          }}
          className={`absolute left-1/2 -translate-x-1/2 z-30 flex items-center gap-1.5 px-3.5 h-8 rounded-full backdrop-blur-md text-[12px] font-bold elev-2 pressable ${speedLock ? "bg-primary text-on-primary" : "hg-chip hg-gold"}`}
          style={{ top: "calc(var(--sat, 0px) + 54px)" }}>
          <IBoltF size={13} />
          {effRate}x {speedLock ? "已锁定 · 点按解除" : holdSpeed ? "倍速中 · 松开恢复" : "倍速"}
        </button>
      )}
      {!isDesktop && holdSpeed && (
        <div
          className={`absolute left-1/2 -translate-x-1/2 z-30 flex items-center gap-2 px-4 h-10 rounded-xl backdrop-blur-md elev-2 ${lockArmed ? "bg-primary text-on-primary" : "hg-chip-strong hg-ink-2"}`}
          style={{ top: "38%" }}>
          <ILockF size={16} />
          <span className="text-[12.5px] font-bold">{lockArmed ? "松开锁定 2.0x" : "上滑到此锁定倍速"}</span>
        </div>
      )}

      {/* 移动端全屏模式下的进度条（普通模式的进度条在底部灰块里） */}
      {!isDesktop && fs && !idle && (
        <div
          className="absolute inset-x-0 z-30 px-4"
          style={{
            bottom: rotated ? 52 : "calc(var(--sab, 0px) + 52px)",
            paddingLeft: rotated ? "calc(var(--sat, 0px) + 16px)" : undefined,
            paddingRight: rotated ? "calc(var(--sab, 0px) + 16px)" : undefined,
            height: 22,
          }}>
          <div ref={barRef} className="relative h-full" style={{ touchAction: "none" }}
            onPointerDown={onBarDown} onPointerMove={onBarMove} onPointerUp={onBarUp} onPointerCancel={onBarUp}>
            <div className="absolute inset-x-0 bottom-[8px] h-[2.5px] rounded-full" style={{ background: "rgba(255,255,255,.3)" }}>
              <div className="h-full rounded-full bg-white" style={{ width: `${barProgress * 100}%` }} />
            </div>
          </div>
        </div>
      )}

      {/* 移动端：沉浸全屏（安卓 WebView 不支持 Fullscreen API，改用应用内沉浸层） */}
      {!isDesktop && fs && !idle && (
        <>
          <button onClick={exitFs} aria-label="退出全屏"
            className="hg-chip-strong absolute z-40 w-9 h-9 rounded-full backdrop-blur-md flex items-center justify-center pressable elev-1"
            style={{
              top: rotated ? 12 : "calc(var(--sat, 0px) + 6px)",
              right: rotated ? "calc(var(--sab, 0px) + 12px)" : 12,
            }}>
            <ICompress size={18} />
          </button>
          <div className="absolute inset-x-0 z-40 flex items-center gap-3 px-4"
            style={{
              bottom: rotated ? 10 : "calc(var(--sab, 0px) + 10px)",
              paddingLeft: rotated ? "calc(var(--sat, 0px) + 16px)" : undefined,
              paddingRight: rotated ? "calc(var(--sab, 0px) + 16px)" : undefined,
            }}>
            <button onClick={() => videoRef.current?.toggle()}
              className="hg-chip shrink-0 w-9 h-9 rounded-full flex items-center justify-center pressable">
              {paused ? <IPlayF size={18} /> : <IPauseF size={17} />}
            </button>
            <span className="shrink-0 text-[11.5px] font-semibold hg-ink-2 tabular-nums">{fmtTime(time)}</span>
            <button
              onClick={() => {
                if (speedLock) { setSpeedLock(false); return; }
                const seq = [1, 1.25, 1.5, 2];
                const i = seq.indexOf(rate);
                setRate(seq[(i + 1) % seq.length]);
              }}
              className={`ml-auto shrink-0 flex items-center gap-1 px-2.5 h-8 rounded-full text-[12px] font-bold pressable ${effRate !== 1 ? "bg-primary text-on-primary" : "hg-chip hg-ink-2"}`}>
              <IBoltF size={12} />{effRate}x
            </button>
            {subs.supported && kind === "video" && (
              <button onClick={() => setSubOpen(true)} aria-label="字幕"
                className={`shrink-0 flex items-center gap-1 px-2.5 h-8 rounded-full text-[12px] font-semibold pressable ${subDone && subMode !== "off" ? "bg-primary text-on-primary" : "hg-chip hg-ink-2"}`}>
                <ICaptions size={14} />字幕
              </button>
            )}
            {nextEp != null && (
              <button onClick={() => pickEp(nextEp)}
                className="shrink-0 flex items-center gap-1 px-2.5 h-8 rounded-full text-[12px] font-semibold hg-chip hg-ink-2 pressable"
                aria-label={`下一集 第${nextEp}集`}>
                <IVertSwap size={12} />下集
              </button>
            )}
            <span className="shrink-0 text-[11.5px] hg-ink-4 tabular-nums">{fmtTime(duration)}</span>
          </div>
        </>
      )}

      {/* 选集 / 评论：桌面停靠在右侧（画面让位），移动端底部弹层 */}
      {isDesktop ? (
        <div className={`desktop-dock-panel ${panel ? "is-open" : ""}`}>
          <div className="desktop-dock-inner">
            {panel === "episodes" ? (
              <EpisodesPanel videoId={curId} episodes={episodes} current={curEp} onPick={pickEp} onClose={() => setPanel(null)} />
            ) : panel === "comments" ? (
              <CommentsPanel videoId={curId} ep={curEp} total={meta.comment} kind={kind} onClose={() => setPanel(null)} />
            ) : null}
          </div>
        </div>
      ) : (
        <>
          {/* 评论：移动端底部弹层（右侧操作栏「评论」入口） */}
          <Sheet open={panel === "comments"} onClose={() => setPanel(null)}>
            <div className="flex flex-col" style={{ height: "72vh" }}>
              <CommentsPanel videoId={curId} ep={curEp} total={meta.comment} kind={kind} onClose={() => setPanel(null)} />
            </div>
          </Sheet>

          {/* 吃瓜图文正文 */}
          <Sheet open={panel === "article"} onClose={() => setPanel(null)}>
            <div className="flex flex-col" style={{ height: "78vh" }}>
              <ArticlePanel title={meta.title} html={articleHtml} cover={meta.cover} hot={post?.hot} onClose={() => setPanel(null)} />
            </div>
          </Sheet>

          <Sheet open={panel === "detail" || panel === "episodes"} onClose={() => setPanel(null)}>
            <div className="flex flex-col" style={{ height: "72vh" }}>
              {/* 双栏抽屉：详情 / 选集 */}
              <div className="shrink-0 flex items-center gap-2 px-4 pb-2">
                <div className="flex flex-1 bg-s3 rounded-(--r-ctl) p-1">
                  {([["detail", "详情"], ["episodes", "选集"]] as const).map(([k, l]) => (
                    <button key={k} onClick={() => setPanel(k)}
                      className={`flex-1 h-8 rounded-(--r-ctl) text-[12px] font-semibold pressable ${panel === k ? "text-on-sec" : "text-mut"}`}
                      style={panel === k ? { background: "var(--p-sec)", color: "var(--p-primary)" } : undefined}>{l}</button>
                  ))}
                </div>
                <button onClick={() => setPanel(null)} aria-label="关闭"
                  className="w-8 h-8 rounded-full bg-s3 flex items-center justify-center text-mut pressable">
                  <IClose size={14} />
                </button>
              </div>

              <div className="flex-1 min-h-0">
                {panel === "episodes" ? (
                  <EpisodesPanel bare videoId={curId} episodes={episodes} current={curEp} onPick={pickEp} onClose={() => setPanel(null)} />
                ) : (
                  <div className="h-full scroll-y px-4 pb-5">
                    {/* 封面 / 标题 / 评分 / 数据 */}
                    <div className="flex gap-3">
                      <div className="relative w-[84px] shrink-0 rounded-(--r-sm) overflow-hidden bg-s3" style={{ aspectRatio: "3 / 4" }}>
                        <Img src={meta.cover} />
                      </div>
                      <div className="flex-1 min-w-0">
                        <div className="text-[13.5px] font-bold text-on leading-snug clamp-2">{meta.title}</div>
                        <div className="flex items-center gap-2 mt-1.5">
                          {!!meta.score && <span className="text-[12px] font-bold text-amber">{meta.score.toFixed(1)} 分</span>}
                          {episodes.length > 0 && <span className="text-[10.5px] text-mut">共 {episodes.length} 集</span>}
                        </div>
                        <div className="flex gap-3 mt-2 text-[10.5px] text-mut">
                          <span>点赞 {fmt(meta.like)}</span>
                          <span>收藏 {fmt(meta.collect)}</span>
                          <span>评论 {fmt(meta.comment)}</span>
                        </div>
                      </div>
                    </div>

                    {/* 作者 + 关注 */}
                    <div className="mt-4 flex items-center gap-2.5 rounded-(--r-md) bg-s2 p-2.5">
                      <button
                        onClick={() => meta.authorId > 0 && store.push({ kind: "user", id: meta.authorId, name: meta.author })}
                        className="flex items-center gap-2.5 flex-1 min-w-0 text-left pressable"
                        disabled={meta.authorId <= 0}>
                        <Avatar size={34} name={meta.author} hue={220} />
                        <div className="flex-1 min-w-0">
                          <div className="text-[12.5px] font-semibold text-on truncate">{meta.author}</div>
                          <div className="text-[10px] text-mut">作者</div>
                        </div>
                      </button>
                      {meta.authorId > 0 && (
                        <button onClick={onFollow}
                          className={`h-7 px-3 rounded-full text-[11px] font-semibold pressable shrink-0 ${store.follows.includes(meta.authorId) ? "bg-s3 text-mut" : "bg-primary text-on-primary"}`}>
                          {store.follows.includes(meta.authorId) ? "已关注" : "+ 关注"}
                        </button>
                      )}
                    </div>

                    {/* 相关推荐 */}
                    {related.length > 0 && (
                      <div className="mt-4">
                        <div className="text-[11px] font-semibold text-dim mb-2">相关推荐</div>
                        <div className="scroll-x flex gap-2.5 snap-x">
                          {related.slice(0, 12).map((v) => (
                            <RowCard key={v.id} v={v} onOpen={() => store.push({ kind: "feed", videoIds: related.map((x) => x.id), index: related.findIndex((x) => x.id === v.id), title: "相关推荐" })} />
                          ))}
                        </div>
                      </div>
                    )}

                    {/* 简介 */}
                    <div className="mt-4">
                      <div className="text-[11px] font-semibold text-dim mb-1.5">简介</div>
                      <p className="text-[11.5px] leading-relaxed text-mut whitespace-pre-wrap">{meta.desc || "暂无简介"}</p>
                    </div>
                  </div>
                )}
              </div>
            </div>
          </Sheet>
        </>
      )}
      </div>
      {!isDesktop && !controlsLocked && active && (!fs || !idle) && (
        <div className={`absolute z-40 flex items-center gap-2 ${fs ? "" : "right-3"}`}
          style={{
            top: rotated ? 12 : "calc(var(--sat, 0px) + 6px)",
            right: fs ? (rotated ? "calc(var(--sab, 0px) + 56px)" : 56) : undefined,
          }}>
          {!fs && !clean && <button onClick={() => setMuted(m => !m)} aria-label={muted ? "取消静音" : "静音"}
            className="hg-chip w-9 h-9 rounded-full flex items-center justify-center pressable elev-1">
            {muted ? <IVolMute size={17} /> : <IVol size={17} />}
          </button>}
          <button onClick={lockControls} aria-label="锁定播放控制" title="锁定播放控制" aria-pressed={false}
            className="hg-chip w-9 h-9 rounded-full flex items-center justify-center pressable elev-1"><ILockF size={17} /></button>
          {!fs && !clean && <button onClick={() => store.setTab("search")} aria-label="搜索"
            className="hg-chip w-9 h-9 rounded-full flex items-center justify-center pressable elev-1"><ISearch size={18} /></button>}
        </div>
      )}
      {controlsLocked && <PlaybackLock active={active} onUnlock={() => { setControlsLocked(false); wake(); }} />}
    </div>
  );
}
