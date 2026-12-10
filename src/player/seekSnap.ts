/** 转码片（HLS）跳转时的落点：跳到没缓冲的地方就对齐到所在分片开头（见 engine.ts 的 seek）。
 *  单独成文件、不依赖 hls.js，方便单元测试。 */
type Frag = { start: number; duration: number };
export type HlsLike = { levels?: Array<{ details?: { fragments?: Frag[] } | null }>; currentLevel: number; loadLevel: number };

/** time 是否落在已经缓冲好的范围里 */
export function isBuffered(video: Pick<HTMLVideoElement, "buffered">, time: number): boolean {
  const b = video.buffered;
  for (let i = 0; i < b.length; i++) if (time >= b.start(i) && time < b.end(i) - 0.3) return true;
  return false;
}

/** time 所在分片的起点（取不到就返回 null）；稍微往后挪一点，避免落在上一片的尾巴上 */
export function fragmentStart(hls: HlsLike, time: number): number | null {
  const level = hls.levels?.[hls.currentLevel >= 0 ? hls.currentLevel : hls.loadLevel] ?? hls.levels?.[0];
  const frags = level?.details?.fragments;
  if (!frags?.length) return null;
  const f = frags.find((x) => time >= x.start && time < x.start + x.duration);
  return f ? f.start + 0.05 : null;
}

