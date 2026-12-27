import { forwardRef, useEffect, useImperativeHandle, useRef, useState, type PointerEvent as RPointerEvent, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createPortal } from "react-dom";
import { fileToBase64 } from "@hatch/space-sdk/client";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import type { Actions } from "../../server/src/actions";
import { api, type ApiResponse } from "./api";

const FIELDS = actionFields<typeof Actions>();

type State = ApiResponse<typeof api, "getState">;
type NodeT = State["nodes"][number];
type TaskT = State["tasks"][number];
type NodeType = NodeT["type"];

const TYPE_META: Record<NodeType, { label: string; short: string; placeholder: string }> = {
  text: { label: "文本", short: "文本", placeholder: "写提示词或文本；输入 @ 可引用上游节点产出物，执行时自动展开为全文…" },
  image: { label: "图片", short: "图片", placeholder: "" },
  image_gen: { label: "生图", short: "生图", placeholder: "描述想生成的图片；输入 @ 引用上游参考图 / 提示词，执行时自动带入…" },
  video: { label: "视频", short: "视频", placeholder: "描述视频画面、动作、时长、比例；输入 @ 引用上游首帧图 / 提示词…" },
  skill: { label: "技能", short: "技能", placeholder: "这次要技能做什么；输入 @ 可引用上游产出物…" },
  result: { label: "结果", short: "结果", placeholder: "" },
};
// 结果只显示在生成节点自己的卡片上，不再单独建结果节点。
const NODE_ORDER: NodeType[] = ["text", "image", "image_gen", "video", "skill"];
// Skill choices for skill nodes. Add your own Muse skills here:
// { value: "my-skill", label: "我的技能" } — value is the skill name
// Muse should run; empty means "decide from the node content".
const SKILLS = [
  { value: "", label: "不指定，按内容判断" },
];
const SOURCE_META: Record<string, string> = {
  upload: "上传图片", outfit: "穿搭库", background: "背景库", pose: "姿势库",
};
const DEFAULT_DESC: Record<NodeType, string> = {
  text: "", image: "", image_gen: "", video: "", skill: "", result: "",
};
const STATUS_META: Record<string, { label: string; color: string }> = {
  idle: { label: "待执行", color: "#8a8a8e" },
  pending: { label: "排队中", color: "#f5b544" },
  running: { label: "Muse 执行中", color: "#f5b544" },
  done: { label: "已完成", color: "#4ade80" },
  failed: { label: "失败", color: "#f87171" },
};
const PORT_Y = 172;
const nodeW = (n: NodeT) => Math.max(n.width, 320);

/* ---------- 线性图标（细线条） ---------- */
const PATHS: Record<string, ReactNode> = {
  text: <><path d="M5 6V4h14v2" /><path d="M12 4v16" /><path d="M9 20h6" /></>,
  image: <><rect x="3" y="4" width="18" height="16" rx="2" /><circle cx="9" cy="10" r="1.6" /><path d="m4 18 5-5 3 3 3.5-3.5L20 17" /></>,
  image_gen: <><path d="M12 3l1.7 4.6L18 9l-4.3 1.4L12 15l-1.7-4.6L6 9l4.3-1.4Z" /><path d="M18.5 15.5l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8Z" /></>,
  video: <><rect x="3" y="5" width="18" height="14" rx="2" /><path d="m10.5 9.5 4.5 2.5-4.5 2.5Z" /></>,
  skill: <><rect x="4" y="4" width="7" height="7" rx="1.5" /><rect x="13" y="4" width="7" height="7" rx="1.5" /><rect x="4" y="13" width="7" height="7" rx="1.5" /><path d="M16.5 13v7M13 16.5h7" /></>,
  result: <><rect x="4" y="4" width="16" height="16" rx="2" /><path d="m8.5 12.5 2.5 2.5 4.5-5" /></>,
  upload: <><path d="M12 16V5" /><path d="m7 9.5 5-5 5 5" /><path d="M4 20h16" /></>,
  folder: <><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z" /></>,
  assets: <><rect x="3" y="4" width="8" height="8" rx="1.5" /><rect x="13" y="4" width="8" height="8" rx="1.5" /><rect x="3" y="14" width="8" height="8" rx="1.5" /><rect x="13" y="14" width="8" height="8" rx="1.5" /></>,
  chevron: <path d="m6 9 6 6 6-6" />,
  fit: <><path d="M4 9V5a1 1 0 0 1 1-1h4M15 4h4a1 1 0 0 1 1 1v4M20 15v4a1 1 0 0 1-1 1h-4M9 20H5a1 1 0 0 1-1-1v-4" /></>,
  play: <path d="m8 5 11 7-11 7Z" />,
  arrowUp: <><path d="M12 19V5" /><path d="m5 12 7-7 7 7" /></>,
  stop: <rect x="6" y="6" width="12" height="12" rx="2" />,
  edit: <path d="m14.5 5.5 4 4L8 20H4v-4Z" />,
  trash: <><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13" /></>,
  download: <><path d="M12 4v11" /><path d="m7 11 5 5 5-5" /><path d="M4 20h16" /></>,
  copy: <><rect x="9" y="9" width="11" height="11" rx="2" /><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" /></>,
  check: <path d="m5 12.5 4.5 4.5L19 7.5" />,
  plus: <path d="M12 5v14M5 12h14" />,
  eye: <><path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z" /><circle cx="12" cy="12" r="3" /></>,
  close: <path d="m6 6 12 12M18 6 6 18" />,
  chevronLeft: <path d="m14.5 5.5-6.5 6.5 6.5 6.5" />,
  chevronRight: <path d="m9.5 5.5 6.5 6.5-6.5 6.5" />,
  home: <><path d="m4 11 8-7 8 7" /><path d="M6 9.5V20h12V9.5" /><path d="M10 20v-5h4v5" /></>,
  search: <><circle cx="11" cy="11" r="7" /><path d="m20.5 20.5-4.6-4.6" /></>,
  layers: <><path d="m12 3 9 5-9 5-9-5Z" /><path d="m3 13 9 5 9-5" /></>,
  more: <><circle cx="5" cy="12" r="1.4" fill="currentColor" stroke="none" /><circle cx="12" cy="12" r="1.4" fill="currentColor" stroke="none" /><circle cx="19" cy="12" r="1.4" fill="currentColor" stroke="none" /></>,
  imagePlus: <><rect x="3" y="4" width="18" height="16" rx="2" /><circle cx="9" cy="10" r="1.6" /><path d="m4 18 5-5 3 3 2.5-2.5" /><path d="M17.5 14.5v5M15 17h5" /></>,
};
function Icon({ name, size = 19 }: { name: string; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {PATHS[name] ?? PATHS.plus}
    </svg>
  );
}

async function copyTextToClipboard(text: string): Promise<boolean> {
  // 空文本绝不写剪贴板：writeText("") 会把剪贴板清成空的，
  // 粘贴出来就是「复制的是空的」。
  if (!text) return false;
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall through to the legacy path (clipboard API can be blocked in iframes).
  }
  const ta = document.createElement("textarea");
  ta.value = text;
  ta.setAttribute("readonly", "");
  ta.style.position = "fixed";
  ta.style.opacity = "0";
  document.body.appendChild(ta);
  ta.select();
  try {
    return document.execCommand("copy");
  } catch {
    return false;
  } finally {
    ta.remove();
  }
}

type CopyOutcome = "copied" | "downloaded" | "failed";

function downloadMedia(url: string, filename: string) {
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
}

/** 取图片并转成 PNG（剪贴板对 image/png 支持最广，jpeg/webp 常被拒）。
 *  体积必须受控：生成图转 PNG 动辄几 MB，再叠一份 data URL 的
 *  text/html，粘贴端（别的 AI / 微信等）会拿到空的。长边从 1536
 *  起、PNG 超过约 1.8MB 就逐档缩小，直到粘贴端能正常接住；
 *  作为首帧传给别的 AI，这个尺寸足够。原图下载不受影响。 */
async function fetchImageAsPng(url: string): Promise<Blob> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`fetch image failed: ${res.status}`);
  const blob = await res.blob();
  if (!blob.type.startsWith("image/")) throw new Error(`not an image: ${blob.type}`);
  const bitmap = await createImageBitmap(blob);
  try {
    const longEdge = Math.max(bitmap.width, bitmap.height);
    for (const cap of [1536, 1280, 1080, 900]) {
      const scale = Math.min(1, cap / longEdge);
      if (blob.type === "image/png" && scale === 1 && blob.size <= 1_800_000) return blob;
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      const ctx2d = canvas.getContext("2d");
      if (!ctx2d) throw new Error("no 2d context");
      ctx2d.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const png = await new Promise<Blob>((resolve, reject) => {
        canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("toBlob failed"))), "image/png");
      });
      if (png.size <= 1_800_000 || cap === 900) return png;
    }
    throw new Error("png encode failed");
  } finally {
    bitmap.close();
  }
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.onerror = () => reject(new Error("read blob failed"));
    reader.readAsDataURL(blob);
  });
}

// 图片结果的 PNG 预取缓存：节点渲染时就 fetch blob 转好 PNG，
// 点复制时同步就能写剪贴板、不被取图/转码拖过用户手势激活窗口
//（拖过会被浏览器拒绝）。
const pngCopyCache = new Map<string, Promise<Blob>>();
const pngCopyReady = new Map<string, Blob>();
function fetchImageAsPngCached(url: string): Promise<Blob> {
  let cached = pngCopyCache.get(url);
  if (!cached) {
    cached = (async () => {
      const blob = await fetchImageAsPng(url);
      pngCopyReady.set(url, blob);
      return blob;
    })();
    pngCopyCache.set(url, cached);
    cached.catch(() => pngCopyCache.delete(url));
  }
  return cached;
}

/** 旧式选图复制兜底（仅剪贴板 API 不可用/被拒时）：把图片以
 *  data URL 嵌进可编辑区选中复制。绝不能在 clipboard.write 已成功
 *  后再跑它——会把写好的图片覆盖成只有网页格式、粘贴为空。 */
async function legacyCopyImage(dataUrl: string): Promise<boolean> {
  const holder = document.createElement("div");
  holder.contentEditable = "true";
  holder.style.position = "fixed";
  holder.style.left = "0";
  holder.style.bottom = "0";
  holder.style.opacity = "0.01";
  holder.style.pointerEvents = "none";
  holder.style.zIndex = "-1";
  const img = document.createElement("img");
  img.src = dataUrl;
  holder.appendChild(img);
  document.body.appendChild(holder);
  try {
    await img.decode().catch(() => undefined);
    const range = document.createRange();
    range.selectNodeContents(holder);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    const ok = document.execCommand("copy");
    selection?.removeAllRanges();
    return ok;
  } catch {
    return false;
  } finally {
    holder.remove();
  }
}

/** 复制图片本身到剪贴板：只写 image/png 一份，和浏览器右键
 *  「复制图片」一致，粘贴到别的 AI / 微信拿到的是图片文件本身。
 *  旧版同时写几 MB 的 text/html data URL、写完还回读验证，
 *  回读不到图片就用旧式选图覆盖——粘贴出来就是空的。
 *  write 成功即算成功，不回读、不覆盖。只复制、绝不自动下载。 */
async function copyImageToClipboard(url: string): Promise<boolean> {
  if (navigator.clipboard?.write && typeof ClipboardItem !== "undefined") {
    try {
      const ready = pngCopyReady.get(url);
      // 预取已就绪就同步写；没就绪用 Promise<Blob> 保住手势激活。
      await navigator.clipboard.write([
        new ClipboardItem({ "image/png": ready ?? fetchImageAsPngCached(url) }),
      ]);
      return true;
    } catch { /* 剪贴板 API 被拒时走旧式兜底 */ }
  }
  try {
    const blob = await fetchImageAsPngCached(url);
    return await legacyCopyImage(await blobToDataUrl(blob));
  } catch {
    return false;
  }
}

/** 尝试把文件本身（视频等）写进剪贴板；多数浏览器不支持视频类型，失败返回 false 走下载降级。 */
async function copyFileToClipboard(url: string, mime: string): Promise<boolean> {
  if (!navigator.clipboard?.write || typeof ClipboardItem === "undefined" || !mime) return false;
  try {
    const blobPromise = fetch(url).then(async (res) => {
      if (!res.ok) throw new Error(`fetch file failed: ${res.status}`);
      return res.blob();
    });
    await navigator.clipboard.write([new ClipboardItem({ [mime]: blobPromise })]);
    return true;
  } catch {
    return false;
  }
}

/**
 * 复制节点卡片目前的结果（右击节点卡片菜单里触发，不再放编辑框内）：
 * 图片真复制图片本身到剪贴板，失败只提示、不自动下载；视频尝试复制
 * 文件，失败降级下载；文本复制卡片上显示的最终文本全文（不是编辑框
 * 里的模板原文）。
 */
function nodeCopyText(node: NodeT): string {
  return node.resultText || (node.type === "text" ? node.content : "");
}
function nodeCopyLabel(node: NodeT): string {
  if (node.mediaUrl && node.mediaMime?.startsWith("video/")) return "复制视频";
  if (node.mediaUrl) return "复制图片";
  return "复制最终文本";
}
async function copyNodeResult(node: NodeT): Promise<CopyOutcome> {
  const isVideoMedia = !!node.mediaUrl && !!node.mediaMime?.startsWith("video/");
  if (node.mediaUrl && !isVideoMedia) {
    return (await copyImageToClipboard(node.mediaUrl)) ? "copied" : "failed";
  }
  if (node.mediaUrl && isVideoMedia) {
    if (await copyFileToClipboard(node.mediaUrl, node.mediaMime ?? "")) return "copied";
    const ext = (node.mediaMime ?? "").split("/")[1]?.split(";")[0] || "bin";
    downloadMedia(node.mediaUrl, `${node.title.replace(/[\\/:*?"<>|]/g, "_") || "结果"}.${ext}`);
    return "downloaded";
  }
  return (await copyTextToClipboard(nodeCopyText(node))) ? "copied" : "failed";
}
function nodeExecutable(node: NodeT): boolean {
  return node.type === "image_gen" || node.type === "video" ||
    node.type === "skill" || node.type === "text";
}

const CANVAS_STORAGE_KEY = "muse-canvas:canvasId";
// 首页/画布屏：新打开先到首页（管理画布）；同一会话里已进入画布时
// 页面被外壳刷新要直接回到画布（执行中刷新不能被甩回首页）。
const SCREEN_SESSION_KEY = "muse-canvas:inCanvas";
function storedInCanvas(): boolean {
  try { return sessionStorage.getItem(SCREEN_SESSION_KEY) === "1"; } catch { return false; }
}
function storedCanvasId(): number | undefined {
  try {
    const n = Number(localStorage.getItem(CANVAS_STORAGE_KEY));
    return Number.isInteger(n) && n > 0 ? n : undefined;
  } catch { return undefined; }
}

export function App() {
  const queryClient = useQueryClient();
  // Current canvas must survive a page reload (the shell reloads the page
  // while a workflow executes): restore it from local storage, and the
  // server also remembers the last opened canvas as a fallback. Without
  // this, a reload mid-execution landed back on the first canvas.
  const [canvasId, setCanvasIdState] = useState<number | undefined>(storedCanvasId);
  const setCanvasId = (id: number | undefined) => {
    setCanvasIdState(id);
    try {
      if (id) localStorage.setItem(CANVAS_STORAGE_KEY, String(id));
      else localStorage.removeItem(CANVAS_STORAGE_KEY);
    } catch { /* storage unavailable: server-side last-opened still applies */ }
  };
  const state = useQuery({
    queryKey: ["canvas-state", canvasId ?? "default"],
    queryFn: () => api.getState(canvasId ? { canvasId } : {}),
    // Transient failures (cold start, brief network drop) must self-heal:
    // retry a few times with backoff, then keep auto-retrying while errored.
    retry: 3,
    retryDelay: (attempt) => Math.min(1000 * 2 ** attempt, 8000),
    refetchInterval: (q) => {
      if (q.state.status === "error") return 4000;
      const tasks = q.state.data?.tasks ?? [];
      const wfRunning = q.state.data?.workflow?.status === "running";
      return wfRunning || tasks.some((t) => t.status === "pending" || t.status === "running") ? 3000 : 15000;
    },
  });
  const data = state.data;
  const invalidate = () => queryClient.invalidateQueries({ queryKey: ["canvas-state"] });
  // Pin the canvas the server actually opened (last-opened fallback after a
  // reload) so polling stays on it; also self-heal a stale/deleted stored id.
  useEffect(() => {
    if (!data) return;
    if (canvasId === undefined || !data.canvases.some((c) => c.id === canvasId)) {
      if (canvasId !== data.canvasId) setCanvasId(data.canvasId);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data?.canvasId, data?.canvases, canvasId]);
  const [notice, setNotice] = useState("");
  const [connectFrom, setConnectFrom] = useState<number | null>(null);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  // Shift+拖拽框选的多选集合：整体挪动、Backspace 一起删。
  // 单选时它就是 [selectedId]；多选时下方编辑面板不打开。
  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const [marquee, setMarquee] = useState<{ sx: number; sy: number; cx: number; cy: number } | null>(null);
  const [selectedEdgeId, setSelectedEdgeId] = useState<number | null>(null);
  // 节点层级：按最近选中顺序排，选中的节点升到最上层，取消选中后也保持在上面，
  // 不再被后建/后渲染的节点压住。zIndex = 在此列表中的位置 + 1（未选过为 0，按渲染顺序）。
  const [zOrder, setZOrder] = useState<number[]>([]);
  const selectNode = (id: number) => {
    setSelectedId(id);
    // 点已框选组里的节点保留整组（方便整体拖动）；点组外节点回到单选。
    setSelectedIds((prev) => (prev.includes(id) ? prev : [id]));
    setZOrder((prev) => (prev[prev.length - 1] === id ? prev : [...prev.filter((x) => x !== id), id]));
  };
  const clearSelection = () => { setSelectedId(null); setSelectedIds([]); };
  const toggleSelectNode = (id: number) => {
    setSelectedIds((prev) => {
      const next = prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id];
      setSelectedId(next.length ? id : null);
      return next;
    });
    setZOrder((prev) => [...prev.filter((x) => x !== id), id]);
  };
  const nodeZ = (id: number) => zOrder.indexOf(id) + 1;
  const [dragLink, setDragLink] = useState<{
    anchorId: number; dir: "out" | "in"; x: number; y: number;
    hoverId: number | null; startClientX: number; startClientY: number; moved: boolean;
  } | null>(null);
  const [selectedTask, setSelectedTask] = useState<TaskT | null>(null);
  const [libraryTarget, setLibraryTarget] = useState<{ nodeId?: number; x?: number; y?: number } | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [confirmDeleteCanvas, setConfirmDeleteCanvas] = useState(false);
  const [projectMenu, setProjectMenu] = useState(false);
  const [ctxMenu, setCtxMenu] = useState<{ sx: number; sy: number; wx: number; wy: number } | null>(null);
  // 右击节点卡片菜单（复制/下载/编辑最终文本/执行/删除都在这里，
  // 不再塞进下方编辑框）。sx/sy 是画布容器内坐标，不随画布缩放。
  const [nodeMenu, setNodeMenu] = useState<{ nodeId: number; sx: number; sy: number } | null>(null);
  const [nodeMenuCopy, setNodeMenuCopy] = useState<"idle" | "copying" | CopyOutcome>("idle");
  const [nodeMenuConfirmDelete, setNodeMenuConfirmDelete] = useState(false);
  const nodeMenuTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // 右键菜单点「编辑最终文本」时让对应文本节点进入卡片内双击编辑态。
  const [inlineEditId, setInlineEditId] = useState<number | null>(null);
  // 每张卡片实测的连接点纵坐标（相对节点顶部）与卡片总高：连接点
  // 永远在卡片垂直中点，连线端点与它对齐，短卡片不再悬空、长卡片不压字。
  const [nodeMetrics, setNodeMetrics] = useState<Record<number, { port: number; height: number }>>({});
  const [winSize, setWinSize] = useState(() => ({ w: window.innerWidth, h: window.innerHeight }));
  useEffect(() => {
    const onResize = () => setWinSize({ w: window.innerWidth, h: window.innerHeight });
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  const [view, setView] = useState<{ x: number; y: number; scale: number } | null>(null);
  const [fitNonce, setFitNonce] = useState(0);
  const [screen, setScreen] = useState<"home" | "canvas">(() => (storedInCanvas() ? "canvas" : "home"));
  // 用户主动回首页后，本会话内不再因「有任务在跑」被自动带进画布。
  const explicitHome = useRef(false);
  const enterCanvas = (id?: number) => {
    explicitHome.current = false;
    try { sessionStorage.setItem(SCREEN_SESSION_KEY, "1"); } catch { /* ignore */ }
    if (id !== undefined) {
      setCanvasId(id);
      api.openCanvas({ canvasId: id }).catch(() => {});
    }
    setView(null);
    setScreen("canvas");
  };
  const goHome = () => {
    explicitHome.current = true;
    try { sessionStorage.removeItem(SCREEN_SESSION_KEY); } catch { /* ignore */ }
    setProjectMenu(false);
    setLibraryTarget(null);
    clearSelection();
    setScreen("home");
  };
  // 新打开默认停在首页；但当前画布有工作流/任务在执行时直接进画布
  // 看进度（执行中被外壳刷新也不能停在首页）。用户主动回首页后不再自动带入。
  const autoEntered = useRef(false);
  useEffect(() => {
    if (!data || autoEntered.current || explicitHome.current || screen !== "home") return;
    const running = data.workflow?.status === "running" ||
      data.tasks.some((t) => t.status === "pending" || t.status === "running");
    if (running) {
      autoEntered.current = true;
      enterCanvas(data.canvasId);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data?.canvasId, data?.workflow?.status, data?.tasks, screen]);
  const [posOverride, setPosOverride] = useState<Record<number, { x: number; y: number }>>({});
  const containerRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const importFileRef = useRef<HTMLInputElement>(null);
  const uploadTarget = useRef<{ nodeId?: number; x?: number; y?: number }>({});
  const viewSaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const dragBase = useRef<Map<number, { x: number; y: number }> | null>(null);
  const pinchDist = useRef(0);

  const currentCanvas = data?.canvases.find((c) => c.id === data.canvasId);
  const lastFitNonce = useRef(0);
  useEffect(() => {
    if (!currentCanvas || view || !data) return;
    const rect = containerRef.current?.getBoundingClientRect();
    const viewW = rect?.width || window.innerWidth;
    const viewH = rect?.height || window.innerHeight;
    const saved = { x: currentCanvas.viewportX, y: currentCanvas.viewportY, scale: currentCanvas.viewportScale || 1 };
    if (data.nodes.length === 0) { setView({ x: 72, y: 96, scale: 1 }); return; }
    const minX = Math.min(...data.nodes.map((n) => n.x));
    const minY = Math.min(...data.nodes.map((n) => n.y));
    const maxX = Math.max(...data.nodes.map((n) => n.x + nodeW(n)));
    const maxY = Math.max(...data.nodes.map((n) => n.y + (n.mediaUrl ? 620 : 460)));
    const fitScale = Math.min(1, (viewW - 110) / Math.max(1, maxX - minX), (viewH - 170) / Math.max(1, maxY - minY));
    // Restore where the user left this canvas (reload mid-execution must not
    // jump the view); only the explicit fit button forces fit-all. A saved
    // zoom far above this window's fit zoom was saved on a bigger screen —
    // restoring it here would push most nodes off-screen, so fit instead.
    const forceFit = fitNonce !== lastFitNonce.current;
    if (forceFit) lastFitNonce.current = fitNonce;
    const hasSaved = saved.x !== 0 || saved.y !== 0 || saved.scale !== 1;
    if (!forceFit && hasSaved && saved.scale <= Math.max(0.05, fitScale) * 1.6) {
      // Clamp so the node bounds stay inside the window when they fit at
      // this zoom (generous height estimate: text nodes run tall).
      const estMaxY = Math.max(...data.nodes.map((n) => n.y + 780));
      let { x, y } = saved;
      if ((maxX - minX) * saved.scale <= viewW - 40) {
        x = Math.min(Math.max(x, viewW - 20 - maxX * saved.scale), 20 - minX * saved.scale);
      }
      if ((estMaxY - minY) * saved.scale <= viewH - 40) {
        y = Math.min(Math.max(y, viewH - 20 - estMaxY * saved.scale), 84 - minY * saved.scale);
      }
      setView({ x, y, scale: saved.scale });
      return;
    }
    const scale = Math.max(0.05, fitScale);
    setView({ scale, x: 76 - minX * scale, y: 84 - minY * scale });
    // `view` is a dep so setView(null) (switch/reopen same canvas) re-fits
    // instead of leaving the canvas stuck on the loading screen.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentCanvas?.id, data?.nodes.length, fitNonce, view]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { setCtxMenu(null); setNodeMenu(null); setProjectMenu(false); setConnectFrom(null); setSelectedEdgeId(null); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const mutate = <T,>(fn: (v: T) => Promise<unknown>, okMsg?: string) => ({
    mutationFn: fn,
    onSuccess: () => { invalidate(); if (okMsg) setNotice(okMsg); },
    onError: (e: unknown) => setNotice(e instanceof Error ? e.message : "操作失败"),
  });
  const saveNodeM = useMutation(mutate((v: Parameters<typeof api.saveNode>[0]) => api.saveNode(v)));
  const deleteNodeM = useMutation(mutate((id: number) => api.deleteNode({ id }), "节点已删除"));
  const addEdgeM = useMutation(mutate((v: Parameters<typeof api.addEdge>[0]) => api.addEdge(v), "已连线"));
  const deleteEdgeM = useMutation(mutate((id: number) => api.deleteEdge({ id }), "连线已删除"));
  const submitM = useMutation({
    mutationFn: (nodeId: number) => api.submitTask({ nodeId }),
    onSuccess: (r) => {
      invalidate();
      setNotice(r.status === "failed" ? "派任务失败，看右下角任务里的原因" : `任务 #${r.taskId} 已交给 Muse 执行，结果会显示在节点卡片上`);
    },
    onError: (e: unknown) => setNotice(e instanceof Error ? e.message : "提交失败"),
  });
  const [confirmRestart, setConfirmRestart] = useState(false);
  useEffect(() => {
    if (!confirmRestart) return;
    const timer = setTimeout(() => setConfirmRestart(false), 4000);
    return () => clearTimeout(timer);
  }, [confirmRestart]);
  const runWorkflowM = useMutation({
    mutationFn: (v: { canvasId: number; fromStart?: boolean }) => api.runWorkflow(v),
    onSuccess: (r) => { invalidate(); setNotice(r.message); },
    onError: (e: unknown) => setNotice(e instanceof Error ? e.message : "启动工作流失败"),
  });
  const cancelWorkflowM = useMutation({
    mutationFn: (canvasId: number) => api.cancelWorkflow({ canvasId }),
    onSuccess: (r) => { invalidate(); setNotice(r.message); },
    onError: (e: unknown) => setNotice(e instanceof Error ? e.message : "停止工作流失败"),
  });
  const uploadM = useMutation(mutate((v: Parameters<typeof api.uploadImage>[0]) => api.uploadImage(v), "图片已上传"));
  const createCanvasM = useMutation({
    mutationFn: (name: string) => api.createCanvas({ name }),
    onSuccess: (r) => { setProjectMenu(false); invalidate(); enterCanvas(r.id); },
    onError: (e: unknown) => setNotice(e instanceof Error ? e.message : "新建画布失败"),
  });
  const renameCanvasM = useMutation(mutate((v: { id: number; name: string }) => api.renameCanvas(v), "已重命名"));
  const exportWorkflowM = useMutation({
    mutationFn: (canvasId: number) => api.exportWorkflow({ canvasId }),
    onSuccess: (r) => {
      const url = URL.createObjectURL(new Blob([r.json], { type: "application/json" }));
      downloadMedia(url, r.filename);
      setTimeout(() => URL.revokeObjectURL(url), 4000);
      setProjectMenu(false);
      setNotice(`工作流已导出：${r.nodeCount} 个节点、${r.edgeCount} 条连线（资源库图片按编号引用，导入时自动恢复）`);
    },
    onError: (e: unknown) => setNotice(e instanceof Error ? e.message : "导出工作流失败"),
  });
  const importWorkflowM = useMutation({
    mutationFn: (json: string) => api.importWorkflow({ json }),
    onSuccess: (r) => {
      setProjectMenu(false); invalidate(); enterCanvas(r.id);
      setNotice(`工作流已导入为「${r.name}」：${r.nodeCount} 个节点、${r.edgeCount} 条连线，恢复资源图 ${r.restoredResources} 张${r.missingResources ? `，${r.missingResources} 张资源没找到需重新选图` : ""}`);
    },
    onError: (e: unknown) => setNotice(e instanceof Error ? e.message : "导入工作流失败"),
  });
  const onPickImportFile = async (file: File | undefined) => {
    if (!file) return;
    try {
      importWorkflowM.mutate(await file.text());
    } catch {
      setNotice("导入失败：读不到这个文件");
    }
  };
  const deleteCanvasM = useMutation({
    mutationFn: (id: number) => api.deleteCanvas({ id }),
    onSuccess: (_r, id) => {
      setProjectMenu(false); invalidate(); setNotice("画布已删除");
      // 删的是正在看的画布：回首页选下一张；删别的画布不打扰当前画布。
      if (id === data?.canvasId) { setCanvasId(undefined); setView(null); goHome(); }
    },
    onError: (e: unknown) => setNotice(e instanceof Error ? e.message : "删除失败"),
  });

  const deleteNodesByIds = async (ids: number[]) => {
    if (!ids.length) return;
    try {
      await Promise.all(ids.map((id) => api.deleteNode({ id })));
      invalidate();
      setNotice(ids.length > 1 ? `已删除 ${ids.length} 个节点` : "节点已删除");
    } catch (e) {
      invalidate();
      setNotice(e instanceof Error ? e.message : "删除失败");
    }
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Delete" && e.key !== "Backspace") return;
      const t = e.target as HTMLElement | null;
      if (t?.closest("input,textarea,select,[contenteditable='true']")) return;
      if (selectedEdgeId !== null) {
        e.preventDefault();
        deleteEdgeM.mutate(selectedEdgeId);
        setSelectedEdgeId(null);
      } else if (selectedIds.length) {
        // Backspace / Delete 删除全部选中节点（框选多选一起删）。
        e.preventDefault();
        const ids = [...selectedIds];
        clearSelection();
        setNodeMenu(null);
        void deleteNodesByIds(ids);
      } else if (selectedId !== null) {
        e.preventDefault();
        deleteNodeM.mutate(selectedId);
        setSelectedId(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedEdgeId, selectedId, selectedIds]);

  // Full-screen error only when nothing has loaded yet. Once the canvas is
  // on screen, a failed background poll must never replace it (that was the
  // "偶尔画布加载失败、重试也回不来" bug): keep rendering the loaded canvas
  // and show a reconnect banner instead; polling auto-retries every 4s.
  if (!data && state.error) {
    return (
      <div className="flex h-dvh flex-col items-center justify-center gap-3 bg-[#0a0a0a] px-6 text-center">
        <p>画布加载失败</p>
        <p className="max-w-sm text-sm text-neutral-500">
          {state.error instanceof Error ? state.error.message : "网络或服务暂时不可用"}
          ，正在自动重试…
        </p>
        <button type="button" disabled={state.isFetching}
          className="rounded-full bg-white px-4 py-2 text-sm font-medium text-black disabled:opacity-50"
          onClick={() => state.refetch()}>
          {state.isFetching ? "重连中…" : "立即重试"}
        </button>
      </div>
    );
  }
  if (state.isPending || !data || !view) {
    return <div className="flex h-dvh items-center justify-center bg-[#0a0a0a] text-sm text-neutral-500">画布加载中…</div>;
  }

  const nodes = data.nodes.map((n) => ({ ...n, ...(posOverride[n.id] ?? {}) }));
  const nodeById = new Map(nodes.map((n) => [n.id, n]));
  const activeTasks = data.tasks.filter((t) => t.status === "pending" || t.status === "running");

  const scheduleViewSave = (v: { x: number; y: number; scale: number }) => {
    if (viewSaveTimer.current) clearTimeout(viewSaveTimer.current);
    viewSaveTimer.current = setTimeout(() => {
      api.saveViewport({ canvasId: data.canvasId, x: v.x, y: v.y, scale: v.scale }).catch(() => {});
    }, 600);
  };
  const setViewAndSave = (v: { x: number; y: number; scale: number }) => { setView(v); scheduleViewSave(v); };

  const centerWorld = () => {
    const rect = containerRef.current?.getBoundingClientRect();
    const w = rect?.width ?? 800; const h = rect?.height ?? 600;
    return { x: ((w + 56) / 2 - view.x) / view.scale - 170, y: (h / 2 - view.y) / view.scale - 190 };
  };

  const addNode = (type: NodeType, pos?: { x: number; y: number }) => {
    const c = pos ?? centerWorld();
    const jitter = pos ? 0 : (data.nodes.length % 5) * 26;
    const count = data.nodes.filter((n) => n.type === type).length + 1;
    saveNodeM.mutate({
      canvasId: data.canvasId, type,
      title: `${TYPE_META[type].short} ${count}`, description: DEFAULT_DESC[type], content: "",
      skill: "",
      x: c.x + jitter, y: c.y + jitter, width: 340,
    });
    setCtxMenu(null);
    setProjectMenu(false);
  };

  const startUpload = (target: { nodeId?: number; x?: number; y?: number }) => {
    uploadTarget.current = target;
    setCtxMenu(null);
    setProjectMenu(false);
    fileRef.current?.click();
  };
  const onPickFile = async (file: File | undefined) => {
    if (!file) return;
    try {
      const { dataBase64, mimeType } = await fileToBase64(file);
      const c = centerWorld();
      uploadM.mutate({
        canvasId: data.canvasId, nodeId: uploadTarget.current.nodeId,
        title: file.name.replace(/\.[^.]+$/, "") || "图片",
        x: uploadTarget.current.x ?? c.x, y: uploadTarget.current.y ?? c.y, dataBase64, mimeType,
      });
    } catch {
      setNotice("图片读取失败，换一张试试");
    }
  };

  /* --- 平移 / 双指缩放（空白处）；Shift+拖拽框选多节点 --- */
  const marqueeSelect = (m: { sx: number; sy: number; cx: number; cy: number }) => {
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect) return [] as number[];
    const toWorld = (sx: number, sy: number) => ({
      x: (sx - view.x) / view.scale, y: (sy - view.y) / view.scale,
    });
    const a = toWorld(Math.min(m.sx, m.cx), Math.min(m.sy, m.cy));
    const b = toWorld(Math.max(m.sx, m.cx), Math.max(m.sy, m.cy));
    return nodes.filter((n) => {
      const h = nodeMetrics[n.id]?.height ?? (n.mediaUrl ? 500 : 372);
      return n.x < b.x && n.x + nodeW(n) > a.x && n.y < b.y && n.y + h > a.y;
    }).map((n) => n.id);
  };
  const onBgPointerDown = (e: RPointerEvent) => {
    if ((e.target as HTMLElement).closest("[data-node], [data-canvas-overlay]")) return;
    if (e.pointerType === "mouse" && e.button !== 0) return;
    setCtxMenu(null);
    setNodeMenu(null);
    setSelectedEdgeId(null);
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    if (e.shiftKey) {
      // Shift+拖拽：框选，不平移画布。
      const rect = containerRef.current?.getBoundingClientRect();
      const sx = e.clientX - (rect?.left ?? 0); const sy = e.clientY - (rect?.top ?? 0);
      setMarquee({ sx, sy, cx: sx, cy: sy });
      setSelectedId(null);
      setSelectedIds([]);
      return;
    }
    clearSelection();
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()];
      if (a && b) pinchDist.current = Math.hypot(a.x - b.x, a.y - b.y);
    }
  };
  const onBgPointerMove = (e: RPointerEvent) => {
    if (marquee) {
      const rect = containerRef.current?.getBoundingClientRect();
      const next = { ...marquee, cx: e.clientX - (rect?.left ?? 0), cy: e.clientY - (rect?.top ?? 0) };
      setMarquee(next);
      setSelectedIds(marqueeSelect(next));
      return;
    }
    const prev = pointers.current.get(e.pointerId);
    if (!prev) return;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()];
      if (a && b && pinchDist.current > 0) {
        const d = Math.hypot(a.x - b.x, a.y - b.y);
        const scale = Math.min(2.5, Math.max(0.05, view.scale * (d / pinchDist.current)));
        pinchDist.current = d;
        setViewAndSave({ ...view, scale });
      }
      return;
    }
    setViewAndSave({ ...view, x: view.x + (e.clientX - prev.x), y: view.y + (e.clientY - prev.y) });
  };
  const onBgPointerUp = (e: RPointerEvent) => {
    pointers.current.delete(e.pointerId);
    if (marquee) {
      const ids = marqueeSelect(marquee);
      setMarquee(null);
      setSelectedIds(ids);
      // 只框到一个就当单选打开编辑面板；多个保持整组（整体拖动/删除）。
      setSelectedId(ids.length === 1 ? (ids[0] ?? null) : null);
      if (ids.length > 1) {
        setZOrder((prev) => [...prev.filter((x) => !ids.includes(x)), ...ids]);
      }
    }
  };

  const zoomTo = (scaleRaw: number) => {
    const rect = containerRef.current?.getBoundingClientRect();
    const cx = (rect?.width ?? 800) / 2; const cy = (rect?.height ?? 600) / 2;
    const scale = Math.min(2.5, Math.max(0.05, scaleRaw));
    const k = scale / view.scale;
    setViewAndSave({ scale, x: cx - (cx - view.x) * k, y: cy - (cy - view.y) * k });
  };
  const zoomBy = (factor: number) => zoomTo(view.scale * factor);

  /* --- 拖拽连线：从连接点拖出，吸附到目标节点松开完成 --- */
  const worldFromClient = (clientX: number, clientY: number) => {
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect) return { x: 0, y: 0 };
    return { x: (clientX - rect.left - view.x) / view.scale, y: (clientY - rect.top - view.y) / view.scale };
  };
  const hoverNodeAt = (wx: number, wy: number, anchorId: number) =>
    // 重叠时吸附最上层的节点，和眼睛看到的层级一致
    [...nodes].sort((a, b) => nodeZ(b.id) - nodeZ(a.id)).find((n) => n.id !== anchorId &&
      wx >= n.x - 28 && wx <= n.x + nodeW(n) + 28 && wy >= n.y - 12 && wy <= n.y + 480)?.id ?? null;
  const onPortPointerDown = (node: NodeT, dir: "out" | "in", e: RPointerEvent) => {
    // 右击连接点走节点右键菜单，不启动拖线。
    if (e.pointerType === "mouse" && e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    selectNode(node.id);
    setSelectedEdgeId(null);
    const w = worldFromClient(e.clientX, e.clientY);
    setDragLink({
      anchorId: node.id, dir, x: w.x, y: w.y, hoverId: null,
      startClientX: e.clientX, startClientY: e.clientY, moved: false,
    });
  };
  const onPortPointerMove = (e: RPointerEvent) => {
    if (!dragLink) return;
    const w = worldFromClient(e.clientX, e.clientY);
    const moved = dragLink.moved ||
      Math.hypot(e.clientX - dragLink.startClientX, e.clientY - dragLink.startClientY) > 6;
    setDragLink({ ...dragLink, x: w.x, y: w.y, moved, hoverId: hoverNodeAt(w.x, w.y, dragLink.anchorId) });
  };
  const onPortPointerUp = () => {
    if (!dragLink) return;
    const { anchorId, dir, hoverId, moved } = dragLink;
    setDragLink(null);
    if (!moved) {
      // 没拖动 = 点击：保留点选连线方式
      if (dir === "out") setConnectFrom(anchorId);
      else if (connectFrom !== null && connectFrom !== anchorId) {
        addEdgeM.mutate({ canvasId: data.canvasId, fromNodeId: connectFrom, toNodeId: anchorId });
        setConnectFrom(null);
      } else setNotice("从节点右侧 ＋ 拖到另一节点即可连线");
      return;
    }
    if (hoverId !== null) {
      addEdgeM.mutate(dir === "out"
        ? { canvasId: data.canvasId, fromNodeId: anchorId, toNodeId: hoverId }
        : { canvasId: data.canvasId, fromNodeId: hoverId, toNodeId: anchorId });
      setConnectFrom(null);
    }
  };

  /* --- 右击 / 双击空白：添加节点菜单 --- */
  const openCtxMenu = (clientX: number, clientY: number) => {
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect) return;
    setNodeMenu(null);
    const sx = clientX - rect.left; const sy = clientY - rect.top;
    setCtxMenu({
      sx: Math.min(sx, Math.max(8, rect.width - 228)),
      sy: Math.max(68, Math.min(sy, Math.max(68, rect.height - 392))),
      wx: (sx - view.x) / view.scale,
      wy: (sy - view.y) / view.scale,
    });
  };

  /* --- 右击节点卡片：复制/删除等操作菜单 --- */
  const openNodeMenu = (node: NodeT, clientX: number, clientY: number) => {
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect) return;
    if (nodeMenuTimer.current) clearTimeout(nodeMenuTimer.current);
    selectNode(node.id);
    setSelectedEdgeId(null);
    setCtxMenu(null);
    setProjectMenu(false);
    setNodeMenuCopy("idle");
    setNodeMenuConfirmDelete(false);
    setNodeMenu({
      nodeId: node.id,
      sx: Math.max(8, Math.min(clientX - rect.left, rect.width - 232)),
      sy: Math.max(68, Math.min(clientY - rect.top, rect.height - 300)),
    });
  };
  const portY = (n: NodeT) => n.y + (nodeMetrics[n.id]?.port ?? PORT_Y);
  // 下方编辑面板靠边时横向收进屏幕、靠底时翻到卡片上方，不再出屏被裁。
  const panelPlacement = (n: NodeT) => {
    const panelScreenW = Math.min(560, Math.max(280, winSize.w - 24)) * view.scale;
    const centerScreen = view.x + (n.x + nodeW(n) / 2) * view.scale;
    const half = panelScreenW / 2;
    const clamped = panelScreenW >= winSize.w - 16
      ? winSize.w / 2
      : Math.min(Math.max(centerScreen, 8 + half), winSize.w - 8 - half);
    const cardH = nodeMetrics[n.id]?.height ?? 372;
    const bottomScreen = view.y + (n.y + cardH) * view.scale;
    const topScreen = view.y + n.y * view.scale;
    const panelScreenH = 660 * view.scale;
    const flip = bottomScreen + 12 * view.scale + panelScreenH > winSize.h - 8 &&
      topScreen - panelScreenH > 8;
    return { flip, shiftX: (clamped - centerScreen) / view.scale };
  };

  const newCanvasName = () => {
    const names = new Set(data.canvases.map((c) => c.name));
    if (!names.has("未命名画布")) return "未命名画布";
    let i = 2;
    while (names.has(`未命名画布 ${i}`)) i += 1;
    return `未命名画布 ${i}`;
  };

  // 首页：管理全部画布（新建/打开/改名/导出/导入/删除）——
  // 大标题、宽幅新建卡、最近画布封面卡片网格。
  if (screen === "home") {
    return (
      <CanvasHome
        canvases={data.canvases}
        currentId={data.canvasId}
        notice={notice}
        onDismissNotice={() => setNotice("")}
        creating={createCanvasM.isPending}
        importing={importWorkflowM.isPending}
        exporting={exportWorkflowM.isPending}
        onCreate={() => createCanvasM.mutate(newCanvasName())}
        onOpen={(id) => enterCanvas(id)}
        onRename={(id, name) => renameCanvasM.mutate({ id, name })}
        onDelete={(id) => deleteCanvasM.mutate(id)}
        onExport={(id) => exportWorkflowM.mutate(id)}
        onImportFile={(file) => void onPickImportFile(file)}
      />
    );
  }

  return (
    <div className="relative h-dvh overflow-hidden bg-[#0a0a0a] text-neutral-100">
      {state.error && (
        <div role="alert" className="absolute left-1/2 top-16 z-50 flex -translate-x-1/2 items-center gap-3 rounded-full border border-neutral-700 bg-neutral-900/95 py-1.5 pl-4 pr-1.5 text-sm shadow-lg">
          <span className="whitespace-nowrap">连接中断，画布内容还在，正在自动重连…</span>
          <button type="button" disabled={state.isFetching} aria-label="立即重试连接"
            className="rounded-full bg-white px-3 py-1 text-sm font-medium text-black disabled:opacity-50"
            onClick={() => state.refetch()}>
            {state.isFetching ? "重连中…" : "立即重试"}
          </button>
        </div>
      )}
      {/* 画布 */}
      <div
        ref={containerRef}
        className="canvas-grid absolute inset-0 touch-none overflow-hidden"
        style={{ backgroundPosition: `${view.x}px ${view.y}px`, backgroundSize: `${22 * view.scale}px ${22 * view.scale}px` }}
        onPointerDown={onBgPointerDown}
        onPointerMove={onBgPointerMove}
        onPointerUp={onBgPointerUp}
        onPointerCancel={onBgPointerUp}
        onWheel={(e) => {
          // 节点内（文本/结果滚动区）滚轮只滚动该区域，不冒泡成画布缩放；
          // 只有指针在画布空白处时滚轮才缩放。
          if ((e.target as HTMLElement).closest("[data-node], [data-canvas-overlay]")) return;
          setNodeMenu(null);
          zoomBy(e.deltaY < 0 ? 1.08 : 0.92);
        }}
        onContextMenu={(e) => {
          // 编辑框/输入框内保留浏览器原生右键菜单（粘贴、拼写等）。
          if ((e.target as HTMLElement).closest("[data-node-panel], input, textarea, select, [contenteditable='true']")) return;
          e.preventDefault();
          if ((e.target as HTMLElement).closest("[data-node]")) return;
          openCtxMenu(e.clientX, e.clientY);
        }}
        onDoubleClick={(e) => {
          if ((e.target as HTMLElement).closest("[data-node]")) return;
          openCtxMenu(e.clientX, e.clientY);
        }}
      >
        <div className="absolute left-0 top-0 origin-top-left"
          style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})` }}>
          <svg className="pointer-events-none absolute left-0 top-0 overflow-visible" width="1" height="1" aria-hidden="true">
            {data.edges.map((edge) => {
              const a = nodeById.get(edge.fromNodeId); const b = nodeById.get(edge.toNodeId);
              if (!a || !b) return null;
              const x1 = a.x + nodeW(a); const y1 = portY(a);
              const x2 = b.x; const y2 = portY(b);
              const dx = Math.max(60, Math.abs(x2 - x1) / 2);
              const d = `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
              const selected = selectedEdgeId === edge.id;
              const flowing = b.status === "running" || b.status === "pending";
              return (
                <g key={edge.id}>
                  {flowing && (
                    <>
                      <path d={d} fill="none" stroke="#3b82f6" strokeOpacity={0.22} strokeWidth={7}
                        strokeLinecap="round" />
                      <path d={d} fill="none" stroke="#2563eb" strokeWidth={2.4} strokeLinecap="round" />
                      <path className="edge-flow" d={d} fill="none" stroke="#93c5fd" strokeWidth={2.4}
                        strokeLinecap="round" strokeDasharray="10 14" />
                      <path className="edge-flow-dots" d={d} fill="none" stroke="#dbeafe" strokeWidth={4}
                        strokeLinecap="round" strokeDasharray="0.1 24" />
                    </>
                  )}
                  <path d={d} fill="none"
                    stroke={selected ? "#ffffff" : flowing ? "transparent" : "#5c5c60"}
                    strokeWidth={selected ? 2.6 : 1.6} />
                  <path d={d} fill="none" stroke="transparent" strokeWidth={18}
                    style={{ pointerEvents: "stroke", cursor: "pointer" }}
                    onPointerDown={(e) => { e.stopPropagation(); setSelectedEdgeId(edge.id); clearSelection(); }}
                  >
                    <title>{`连线 ${a.title} 到 ${b.title}，点击选中后可删除`}</title>
                  </path>
                </g>
              );
            })}
            {dragLink && (() => {
              const a = nodeById.get(dragLink.anchorId);
              if (!a) return null;
              const x1 = dragLink.dir === "out" ? a.x + nodeW(a) : a.x;
              const y1 = portY(a);
              const hover = dragLink.hoverId !== null ? nodeById.get(dragLink.hoverId) : undefined;
              const x2 = hover ? (dragLink.dir === "out" ? hover.x : hover.x + nodeW(hover)) : dragLink.x;
              const y2 = hover ? portY(hover) : dragLink.y;
              const dirSign = dragLink.dir === "out" ? 1 : -1;
              const dx = Math.max(60, Math.abs(x2 - x1) / 2) * dirSign;
              return (
                <g>
                  <path d={`M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`}
                    fill="none" stroke={hover ? "#4ade80" : "#a3a3a8"} strokeWidth={2} strokeDasharray="6 4" />
                  <circle cx={x2} cy={y2} r={hover ? 7 : 4} fill={hover ? "#4ade80" : "#a3a3a8"} />
                </g>
              );
            })()}
          </svg>
          {data.edges.map((edge) => {
            if (selectedEdgeId !== edge.id) return null;
            const a = nodeById.get(edge.fromNodeId); const b = nodeById.get(edge.toNodeId);
            if (!a || !b) return null;
            const mx = (a.x + nodeW(a) + b.x) / 2; const my = (portY(a) + portY(b)) / 2;
            return (
              <button key={`x-${edge.id}`} type="button" aria-label={`删除连线 ${a.title} 到 ${b.title}`}
                title="删除这条连线（Delete）"
                className="absolute grid h-6 min-h-0 w-6 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full border border-[#4a4a4d] bg-[#232325] text-sm leading-none text-neutral-300 shadow-xl hover:border-red-500 hover:bg-red-600 hover:text-white"
                style={{ left: mx, top: my, zIndex: 10000 }}
                onPointerDown={(e) => e.stopPropagation()}
                onClick={() => { deleteEdgeM.mutate(edge.id); setSelectedEdgeId(null); }}>×</button>
            );
          })}
          {nodes.map((node) => (
            <NodeCard
              key={`${node.id}-${node.libraryItemId ?? 0}-${node.mediaUrl ?? "none"}`}
              node={node}
              scale={view.scale}
              selected={selectedId === node.id && selectedIds.length <= 1}
              groupSelected={selectedIds.length > 1 && selectedIds.includes(node.id)}
              zIndex={nodeZ(node.id)}
              linkHover={dragLink?.hoverId === node.id}
              connectFrom={connectFrom}
              executing={submitM.isPending}
              panelFlip={panelPlacement(node).flip}
              panelShiftX={panelPlacement(node).shiftX}
              drawerPanel={winSize.w < 640}
              onClosePanel={clearSelection}
              inlineEditRequested={inlineEditId === node.id}
              onInlineEditDone={() => setInlineEditId(null)}
              onMetrics={(port, height) => setNodeMetrics((prev) => {
                const old = prev[node.id];
                if (old && Math.abs(old.port - port) < 1 && Math.abs(old.height - height) < 1) return prev;
                return { ...prev, [node.id]: { port, height } };
              })}
              onSelect={(shift) => (shift ? toggleSelectNode(node.id) : selectNode(node.id))}
              onSelectSingle={() => { setSelectedIds([node.id]); selectNode(node.id); }}
              onContextMenu={(e) => openNodeMenu(node, e.clientX, e.clientY)}
              onMove={(dx, dy) => {
                const ids = selectedIds.length > 1 && selectedIds.includes(node.id) ? selectedIds : [node.id];
                if (!dragBase.current) {
                  dragBase.current = new Map(ids.flatMap((id) => {
                    const n = nodeById.get(id);
                    return n ? [[id, { x: n.x, y: n.y }] as const] : [];
                  }));
                }
                const base = dragBase.current;
                setPosOverride((p) => {
                  const next = { ...p };
                  base.forEach((pos, id) => { next[id] = { x: pos.x + dx, y: pos.y + dy }; });
                  return next;
                });
              }}
              onMoveEnd={(dx, dy) => {
                const base = dragBase.current;
                dragBase.current = null;
                const positions = base
                  ? [...base.entries()].map(([id, pos]) => ({ id, x: pos.x + dx, y: pos.y + dy }))
                  : [{ id: node.id, x: node.x + dx, y: node.y + dy }];
                api.moveNodes({ positions })
                  .then(() => invalidate())
                  .catch(() => setNotice("位置保存失败"));
              }}
              onSave={(title, description, content, skill, resultText) => saveNodeM.mutate({
                id: node.id, canvasId: node.canvasId, type: node.type, title, description, content, skill,
                ...(resultText !== undefined ? { resultText } : {}),
                x: node.x, y: node.y, width: node.width,
              })}
              onExecute={() => submitM.mutate(node.id)}
              onPortPointerDown={(dir, e) => onPortPointerDown(node, dir, e)}
              onPortPointerMove={onPortPointerMove}
              onPortPointerUp={onPortPointerUp}
              upstream={data.edges.filter((e) => e.toNodeId === node.id)
                .flatMap((e) => { const u = nodeById.get(e.fromNodeId); return u ? [u] : []; })}
              allNodes={nodes}
              onConnectFrom={(fromId) => addEdgeM.mutate({ canvasId: data.canvasId, fromNodeId: fromId, toNodeId: node.id })}
              onUpload={() => startUpload({ nodeId: node.id })}
              onLibrary={() => { setProjectMenu(false); setLibraryTarget({ nodeId: node.id }); }}
            />
          ))}
          {nodes.length === 0 && (
            <div className="absolute left-6 top-6 w-72 text-sm leading-6 text-neutral-500">
              空画布。点左侧工具栏添加节点，或右击空白处选择添加；左侧「资源库」可上传穿搭/背景/姿势图并选图进节点，拖动节点两侧 ＋ 连线，点开节点在下方写提示词、点 ↑ 执行，结果直接显示在节点卡片上。右击节点卡片复制/删除，文本节点双击编辑最终文本，Shift+拖拽框选多节点整体挪动、Backspace 删除选中。
            </div>
          )}
        </div>

        {/* 右击添加节点菜单 */}
        {ctxMenu && (
          <div
            data-canvas-overlay="true"
            role="menu" aria-label="添加节点菜单"
            className="absolute z-40 w-[216px] overflow-hidden rounded-xl border border-[#3a3a3c] bg-[#232325]/97 py-1.5 shadow-2xl backdrop-blur"
            style={{ left: ctxMenu.sx, top: ctxMenu.sy }}
            onPointerDown={(e) => e.stopPropagation()}
            onContextMenu={(e) => e.preventDefault()}
          >
            <p className="px-3.5 pb-1 pt-1.5 text-xs text-neutral-500">添加节点</p>
            {NODE_ORDER.map((t) => (
              <button key={t} type="button" role="menuitem" aria-label={`在此添加${TYPE_META[t].label}节点`}
                className="flex w-full items-center gap-2.5 px-3.5 py-2 text-left text-sm text-neutral-200 hover:bg-white/8"
                onClick={() => addNode(t, { x: ctxMenu.wx, y: ctxMenu.wy })}>
                <span className="text-neutral-400"><Icon name={t} size={17} /></span>
                {TYPE_META[t].label}节点
              </button>
            ))}
          </div>
        )}

        {/* Shift+拖拽框选框 */}
        {marquee && (
          <div aria-hidden="true" className="pointer-events-none absolute z-40 rounded-sm border border-blue-400 bg-blue-500/15"
            style={{
              left: Math.min(marquee.sx, marquee.cx), top: Math.min(marquee.sy, marquee.cy),
              width: Math.abs(marquee.cx - marquee.sx), height: Math.abs(marquee.cy - marquee.sy),
            }} />
        )}

        {/* 右击节点卡片菜单：复制/删除等操作都在这里，不进编辑框 */}
        {nodeMenu && (() => {
          const menuNode = nodeById.get(nodeMenu.nodeId);
          if (!menuNode) return null;
          const copyable = !!menuNode.mediaUrl || !!nodeCopyText(menuNode);
          const groupCount = selectedIds.length > 1 && selectedIds.includes(menuNode.id) ? selectedIds.length : 0;
          const itemCls = "flex w-full items-center gap-2.5 px-3.5 py-2 text-left text-sm text-neutral-200 hover:bg-white/8 disabled:cursor-not-allowed disabled:text-neutral-600 disabled:hover:bg-transparent";
          return (
            <div
              data-canvas-overlay="true"
              role="menu" aria-label={`节点菜单 ${menuNode.title}`}
              className="absolute z-50 w-[224px] overflow-hidden rounded-xl border border-[#3a3a3c] bg-[#232325]/97 py-1.5 shadow-2xl backdrop-blur"
              style={{ left: nodeMenu.sx, top: nodeMenu.sy }}
              onPointerDown={(e) => e.stopPropagation()}
              onContextMenu={(e) => e.preventDefault()}
            >
              <p className="truncate px-3.5 pb-1 pt-1.5 text-xs text-neutral-500">
                {TYPE_META[menuNode.type].label}节点 · {menuNode.title}
                {groupCount ? ` · 已框选 ${groupCount} 个` : ""}
              </p>
              <button type="button" role="menuitem" disabled={!copyable || nodeMenuCopy === "copying"}
                aria-label={copyable ? `${nodeCopyLabel(menuNode)} ${menuNode.title}` : `${menuNode.title} 暂无可复制的结果`}
                className={itemCls}
                onClick={() => {
                  setNodeMenuCopy("copying");
                  void copyNodeResult(menuNode)
                    .then((outcome) => {
                      setNodeMenuCopy(outcome);
                      if (outcome !== "failed") {
                        nodeMenuTimer.current = setTimeout(() => setNodeMenu(null), 1100);
                      }
                    })
                    .catch(() => setNodeMenuCopy("failed"));
                }}>
                <span className={nodeMenuCopy === "copied" || nodeMenuCopy === "downloaded" ? "text-green-300" : "text-neutral-400"}>
                  <Icon name={nodeMenuCopy === "copied" || nodeMenuCopy === "downloaded" ? "check" : "copy"} size={16} />
                </span>
                {nodeMenuCopy === "copying" ? "复制中…"
                  : nodeMenuCopy === "copied" ? (menuNode.mediaUrl && !menuNode.mediaMime?.startsWith("video/") ? "已复制图片，去粘贴" : "已复制，去粘贴")
                  : nodeMenuCopy === "downloaded" ? "复制不支持，已改为下载"
                  : nodeMenuCopy === "failed" ? "复制失败，请用下载"
                  : copyable ? nodeCopyLabel(menuNode) : "暂无可复制的结果"}
              </button>
              {menuNode.mediaUrl && (
                <a href={menuNode.mediaUrl} download role="menuitem"
                  aria-label={`下载 ${menuNode.title} 的${menuNode.mediaMime?.startsWith("video/") ? "视频" : "图片"}`}
                  className={itemCls} onClick={() => setNodeMenu(null)}>
                  <span className="text-neutral-400"><Icon name="download" size={16} /></span>
                  下载{menuNode.mediaMime?.startsWith("video/") ? "视频" : "图片"}
                </a>
              )}
              {menuNode.type === "text" && (
                <button type="button" role="menuitem" aria-label={`编辑最终文本 ${menuNode.title}`}
                  className={itemCls}
                  onClick={() => { setNodeMenu(null); setSelectedIds([menuNode.id]); selectNode(menuNode.id); setInlineEditId(menuNode.id); }}>
                  <span className="text-neutral-400"><Icon name="edit" size={16} /></span>
                  编辑最终文本
                  <span className="ml-auto text-xs text-neutral-600">双击卡片</span>
                </button>
              )}
              {nodeExecutable(menuNode) && (
                <button type="button" role="menuitem" aria-label={`执行节点 ${menuNode.title}`}
                  disabled={submitM.isPending || menuNode.status === "running" || menuNode.status === "pending"}
                  className={itemCls}
                  onClick={() => { setNodeMenu(null); submitM.mutate(menuNode.id); }}>
                  <span className="text-neutral-400"><Icon name="play" size={16} /></span>
                  {menuNode.status === "running" || menuNode.status === "pending" ? "执行中…" : "执行节点"}
                </button>
              )}
              <div className="mx-3 my-1.5 h-px bg-[#3a3a3c]" />
              {nodeMenuConfirmDelete ? (
                <div className="flex items-center gap-1.5 px-2.5 py-1">
                  <button type="button" role="menuitem"
                    aria-label={groupCount ? `确认删除选中的 ${groupCount} 个节点` : `确认删除节点 ${menuNode.title}`}
                    className="flex-1 rounded-lg bg-red-600 px-2.5 py-1.5 text-sm font-medium text-white hover:bg-red-500"
                    onClick={() => {
                      const ids = groupCount ? [...selectedIds] : [menuNode.id];
                      setNodeMenu(null);
                      clearSelection();
                      void deleteNodesByIds(ids);
                    }}>
                    {groupCount ? `删除 ${groupCount} 个节点` : "确认删除"}
                  </button>
                  <button type="button" aria-label="取消删除"
                    className="rounded-lg px-2.5 py-1.5 text-sm text-neutral-400 hover:bg-white/8"
                    onClick={() => setNodeMenuConfirmDelete(false)}>取消</button>
                </div>
              ) : (
                <button type="button" role="menuitem"
                  aria-label={groupCount ? `删除选中的 ${groupCount} 个节点` : `删除节点 ${menuNode.title}`}
                  className="flex w-full items-center gap-2.5 px-3.5 py-2 text-left text-sm text-red-300 hover:bg-red-500/10"
                  onClick={() => setNodeMenuConfirmDelete(true)}>
                  <span><Icon name="trash" size={16} /></span>
                  {groupCount ? `删除选中的 ${groupCount} 个节点` : "删除节点"}
                  <span className="ml-auto text-xs text-neutral-600">Backspace</span>
                </button>
              )}
            </div>
          );
        })()}
      </div>

      {/* 顶部标题栏：整条不透明底栏压在画布之上，节点平移到顶部
          时被标题栏挡住、不再盖住项目名与状态文字；适配全部节点
          时顶部也预留了标题栏高度，画布内容避让标题栏。 */}
      <div className="absolute inset-x-0 top-0 z-40 border-b border-white/5 bg-[#0a0a0a]/92 pt-safe backdrop-blur">
        <div className="flex items-center gap-2.5 px-3.5 py-2.5 text-sm sm:px-4">
          <button type="button" aria-label="回到首页管理画布" title="首页"
            className="grid h-8 w-8 shrink-0 place-items-center rounded-lg text-neutral-300 hover:bg-white/10 hover:text-white"
            onClick={goHome}>
            <Icon name="home" size={17} />
          </button>
          <div className="relative">
            <button type="button" aria-label="项目菜单，切换或管理画布" aria-expanded={projectMenu}
              className="flex items-center gap-1.5 font-medium text-neutral-100"
              onClick={() => setProjectMenu((v) => !v)}>
              <span className="max-w-36 truncate sm:max-w-52">{currentCanvas?.name ?? "未命名项目"}</span>
              <span className="text-neutral-500"><Icon name="chevron" size={15} /></span>
            </button>
            {projectMenu && (
              <div className="absolute left-0 top-full z-40 mt-2 w-60 overflow-hidden rounded-xl border border-[#3a3a3c] bg-[#232325]/97 py-1.5 shadow-2xl backdrop-blur"
                role="menu" aria-label="画布列表">
                {data.canvases.map((c) => (
                  <button key={c.id} type="button" role="menuitem" aria-label={`打开画布 ${c.name}`}
                    className={`flex w-full items-center justify-between px-3.5 py-2 text-left text-sm hover:bg-white/8 ${c.id === data.canvasId ? "text-white" : "text-neutral-300"}`}
                    onClick={() => { setProjectMenu(false); enterCanvas(c.id); }}>
                    <span className="truncate">{c.name}</span>
                    {c.id === data.canvasId && <span className="text-xs text-neutral-500">当前</span>}
                  </button>
                ))}
                <div className="mx-3 my-1.5 h-px bg-[#3a3a3c]" />
                <button type="button" aria-label="回到首页管理画布"
                  className="flex w-full items-center gap-2 px-3.5 py-2 text-left text-sm text-neutral-200 hover:bg-white/8"
                  onClick={goHome}>
                  <Icon name="home" size={15} /> 首页（管理画布）
                </button>
                <button type="button" aria-label="导出当前工作流为 JSON 文件" disabled={exportWorkflowM.isPending}
                  className="flex w-full items-center gap-2 px-3.5 py-2 text-left text-sm text-neutral-200 hover:bg-white/8 disabled:opacity-50"
                  onClick={() => exportWorkflowM.mutate(data.canvasId)}>
                  <Icon name="download" size={15} /> {exportWorkflowM.isPending ? "导出中…" : "导出工作流 JSON"}
                </button>
                <button type="button" aria-label="导入工作流 JSON 文件新建画布" disabled={importWorkflowM.isPending}
                  className="flex w-full items-center gap-2 px-3.5 py-2 text-left text-sm text-neutral-200 hover:bg-white/8 disabled:opacity-50"
                  onClick={() => importFileRef.current?.click()}>
                  <Icon name="upload" size={15} /> {importWorkflowM.isPending ? "导入中…" : "导入工作流 JSON"}
                </button>
                <button type="button" aria-label="新建画布"
                  className="flex w-full items-center gap-2 px-3.5 py-2 text-left text-sm text-neutral-200 hover:bg-white/8"
                  onClick={() => createCanvasM.mutate(newCanvasName())}>
                  <Icon name="plus" size={15} /> 新建画布
                </button>
                {renaming !== null ? (
                  <div className="flex items-center gap-1.5 px-3 py-1.5">
                    <input {...FIELDS.renameCanvas.name} aria-label="画布新名称" value={renaming} autoFocus
                      className="min-w-0 flex-1 rounded-md border border-[#3a3a3c] bg-[#1a1a1c] px-2 py-1.5 text-sm outline-none"
                      onChange={(e) => setRenaming(e.target.value)} />
                    <button type="button" aria-label="确认改名" className="shrink-0 rounded-md bg-white px-2.5 py-1.5 text-sm font-medium text-black"
                      onClick={() => { if (!renaming.trim()) { setNotice("画布名称不能为空"); return; } renameCanvasM.mutate({ id: data.canvasId, name: renaming.trim() }); setRenaming(null); }}>确认</button>
                    <button type="button" aria-label="取消改名" className="shrink-0 px-1.5 py-1.5 text-sm text-neutral-400"
                      onClick={() => setRenaming(null)}>取消</button>
                  </div>
                ) : (
                  <button type="button" aria-label="重命名画布"
                    className="flex w-full items-center gap-2 px-3.5 py-2 text-left text-sm text-neutral-200 hover:bg-white/8"
                    onClick={() => setRenaming(currentCanvas?.name ?? "")}>
                    <Icon name="edit" size={15} /> 重命名
                  </button>
                )}
                {confirmDeleteCanvas ? (
                  <div className="flex items-center gap-1.5 px-3 py-1.5">
                    <button type="button" aria-label="确认删除画布" className="rounded-md bg-red-600 px-2.5 py-1.5 text-sm text-white"
                      onClick={() => { setConfirmDeleteCanvas(false); deleteCanvasM.mutate(data.canvasId); }}>确认删除</button>
                    <button type="button" aria-label="取消删除画布" className="px-1.5 py-1.5 text-sm text-neutral-400"
                      onClick={() => setConfirmDeleteCanvas(false)}>取消</button>
                  </div>
                ) : (
                  <button type="button" aria-label="删除画布"
                    className="flex w-full items-center gap-2 px-3.5 py-2 text-left text-sm text-red-300/90 hover:bg-white/8"
                    onClick={() => setConfirmDeleteCanvas(true)}>
                    <Icon name="trash" size={15} /> 删除画布
                  </button>
                )}
              </div>
            )}
          </div>
          <span className="text-xs text-neutral-500">
            节点 {nodes.length} · {data.workflow?.status === "running"
              ? `工作流按顺序执行中（还剩 ${data.workflow.remaining} 个）`
              : data.workflow?.status === "paused"
                ? "工作流已停在视频节点前，等确认"
                : data.workflow?.status === "failed"
                  ? "工作流已停下（有节点失败）"
                  : activeTasks.length ? `${activeTasks.length} 个执行中` : "已保存"}
          </span>
        </div>
      </div>

      {/* 左侧竖排节点工具栏 */}
      <nav aria-label="添加节点工具栏"
        className="absolute left-2.5 top-1/2 z-30 flex -translate-y-1/2 flex-col gap-0.5 rounded-2xl border border-[#2e2e30] bg-[#1c1c1e]/95 p-1.5 shadow-xl backdrop-blur sm:left-3.5">
        {NODE_ORDER.map((t) => (
          <button key={t} type="button" aria-label={`添加${TYPE_META[t].label}节点`} title={`${TYPE_META[t].label}节点`}
            className="tool-btn grid h-10 w-10 place-items-center rounded-xl text-neutral-300 hover:bg-white/10 hover:text-white"
            onClick={() => addNode(t)}>
            <Icon name={t} />
            <span className="tool-tip">{TYPE_META[t].label}节点</span>
          </button>
        ))}
        <div className="mx-1.5 my-1 h-px bg-[#333335]" />
        <button type="button" aria-label="打开资源库，上传或选择穿搭背景姿势图" title="资源库"
          className="tool-btn grid h-10 w-10 place-items-center rounded-xl text-neutral-300 hover:bg-white/10 hover:text-white"
          onClick={() => setLibraryTarget({})}>
          <Icon name="assets" />
          <span className="tool-tip">资源库（上传/选图）</span>
        </button>
      </nav>
      <input ref={fileRef} type="file" accept="image/*" aria-label="选择图片文件" className="hidden"
        onChange={(e) => { void onPickFile(e.target.files?.[0]); e.target.value = ""; }} />
      <input ref={importFileRef} type="file" accept=".json,application/json" aria-label="选择工作流 JSON 文件" className="hidden"
        onChange={(e) => { void onPickImportFile(e.target.files?.[0]); e.target.value = ""; }} />

      {/* 顶部提示 */}
      {(connectFrom !== null || notice) && (
        <div className="absolute left-1/2 top-16 z-30 w-max max-w-[92vw] -translate-x-1/2">
          {connectFrom !== null ? (
            <div className="flex items-center gap-3 rounded-full border border-[#3a3a3c] bg-[#232325]/97 px-4 py-2 text-sm shadow-xl">
              <span>连线中：点目标节点左侧的 ＋ 完成，或直接拖动 ＋ 连线</span>
              <button type="button" aria-label="取消连线" className="text-neutral-400 hover:text-white" onClick={() => setConnectFrom(null)}>取消</button>
            </div>
          ) : (
            <div role="status" className="flex items-center gap-3 rounded-full border border-[#3a3a3c] bg-[#232325]/97 px-4 py-2 text-sm shadow-xl">
              <span className="line-clamp-2">{notice}</span>
              <button type="button" aria-label="关闭提示" className="shrink-0 text-neutral-400 hover:text-white" onClick={() => setNotice("")}>✕</button>
            </div>
          )}
        </div>
      )}

      {/* 框选多选提示 */}
      {selectedIds.length > 1 && !marquee && (
        <div className="absolute left-1/2 top-16 z-30 w-max max-w-[92vw] -translate-x-1/2">
          <div role="status" className="flex items-center gap-3 rounded-full border border-blue-500/50 bg-[#1c2436]/97 px-4 py-2 text-sm shadow-xl">
            <span>已框选 {selectedIds.length} 个节点 · 拖动任一节点整体挪动 · Backspace 删除</span>
            <button type="button" aria-label="取消多选" className="shrink-0 text-neutral-400 hover:text-white"
              onClick={clearSelection}>取消选择</button>
          </div>
        </div>
      )}

      {/* 左下角缩放 */}
      <div className="absolute bottom-0 left-0 z-30 pb-safe">
        <div className="mb-3 ml-3 flex items-center gap-0.5 rounded-xl border border-[#2e2e30] bg-[#1c1c1e]/95 p-1 shadow-xl backdrop-blur">
          {data.workflow?.status === "running" ? (
            <button type="button" aria-label="停止工作流" title="停止工作流（当前节点跑完后不再接下一个）"
              disabled={cancelWorkflowM.isPending}
              className="flex h-8 items-center gap-1.5 rounded-lg bg-blue-600 px-2.5 text-xs font-medium text-white hover:bg-blue-500 disabled:opacity-50"
              onClick={() => cancelWorkflowM.mutate(data.canvasId)}>
              <Icon name="stop" size={13} /> 停止
            </button>
          ) : (
            <>
              <button type="button"
                aria-label={data.workflow?.status === "paused" ? "继续运行工作流" : "按顺序运行整条工作流"}
                title="按连线顺序依次执行整条工作流（跳过已完成与资源节点）"
                disabled={runWorkflowM.isPending}
                className="flex h-8 items-center gap-1.5 rounded-lg bg-white/10 px-2.5 text-xs font-medium text-neutral-100 hover:bg-white/20 disabled:opacity-50"
                onClick={() => { setConfirmRestart(false); runWorkflowM.mutate({ canvasId: data.canvasId }); }}>
                <Icon name="play" size={13} />
                {data.workflow?.status === "paused" ? "继续运行" : "运行工作流"}
              </button>
              <button type="button"
                aria-label={confirmRestart ? "确认从头重跑整条工作流" : "从头运行整条工作流"}
                title="从第一个节点开始全部重跑（含已完成的节点，旧结果跑到时才覆盖；跑到视频前仍停下等确认预览）"
                disabled={runWorkflowM.isPending}
                className={`flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium disabled:opacity-50 ${confirmRestart ? "bg-blue-600 text-white hover:bg-blue-500" : "text-neutral-300 hover:bg-white/10"}`}
                onClick={() => {
                  if (!confirmRestart) { setConfirmRestart(true); return; }
                  setConfirmRestart(false);
                  runWorkflowM.mutate({ canvasId: data.canvasId, fromStart: true });
                }}>
                <Icon name="play" size={13} />
                {confirmRestart ? "确认重跑" : "从头运行"}
              </button>
            </>
          )}
          <button type="button" aria-label="适配全部节点" title="适配全部"
            className="grid h-8 w-8 place-items-center rounded-lg text-neutral-300 hover:bg-white/10"
            onClick={() => { setView(null); setFitNonce((n) => n + 1); }}>
            <Icon name="fit" size={16} />
          </button>
          <button type="button" aria-label="缩小" className="grid h-8 w-8 place-items-center rounded-lg text-base text-neutral-300 hover:bg-white/10"
            onClick={() => zoomBy(0.8)}>−</button>
          <button type="button" aria-label="缩放回到 100%" title="回到 100%"
            className="min-w-12 rounded-lg px-1 py-1.5 text-center text-xs text-neutral-300 hover:bg-white/10"
            onClick={() => zoomTo(1)}>{Math.round(view.scale * 100)}%</button>
          <button type="button" aria-label="放大" className="grid h-8 w-8 place-items-center rounded-lg text-base text-neutral-300 hover:bg-white/10"
            onClick={() => zoomBy(1.25)}>＋</button>
        </div>
      </div>

      <p className="pointer-events-none absolute bottom-4 left-1/2 z-20 hidden -translate-x-1/2 whitespace-nowrap pl-40 text-[11px] text-neutral-600 xl:block">
        右击卡片复制/删除 · 文本双击编辑最终文本 · Shift+拖拽框选，Backspace 删除
      </p>

      {/* 右下角任务 */}
      {data.tasks.length > 0 && (
        <div className="absolute bottom-0 right-0 z-30 max-w-[62vw] pb-safe">
          <div className="mb-16 mr-3 flex items-center gap-1.5 overflow-x-auto rounded-xl border border-[#2e2e30] bg-[#1c1c1e]/95 p-1.5 shadow-xl backdrop-blur sm:mb-3">
            {data.tasks.slice(0, 8).map((t) => {
              const meta = STATUS_META[t.status] ?? STATUS_META.idle!;
              const node = nodeById.get(t.nodeId);
              return (
                <button key={t.id} type="button" aria-label={`任务 ${t.id} ${meta.label}`}
                  className="flex shrink-0 items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs text-neutral-300 hover:bg-white/10"
                  onClick={() => setSelectedTask(t)}>
                  <span className={`h-1.5 w-1.5 rounded-full ${t.status === "running" || t.status === "pending" ? "pulse-dot" : ""}`}
                    style={{ background: meta.color }} />
                  #{t.id} {node?.title ?? t.kind}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* 资源库 Portal 到 body：手机交互框抽屉也是 body 上的 Portal，
          资源库留在应用根节点里会被根层级困住、压在抽屉下面。 */}
      {libraryTarget && createPortal(
        <LibraryPicker
          canvasId={data.canvasId}
          nodeId={libraryTarget.nodeId}
          center={libraryTarget.x !== undefined && libraryTarget.y !== undefined
            ? { x: libraryTarget.x, y: libraryTarget.y } : centerWorld()}
          onClose={() => setLibraryTarget(null)}
          onDone={(msg) => { setLibraryTarget(null); invalidate(); setNotice(msg); }}
          onError={(msg) => setNotice(msg)}
        />,
        document.body,
      )}

      {selectedTask && createPortal(
        <div className="fixed inset-0 z-[80] flex items-end bg-black/70 sm:items-center sm:justify-center" role="dialog" aria-label={`任务 ${selectedTask.id} 详情`}>
          <div className="max-h-[85dvh] w-full overflow-y-auto rounded-t-2xl border border-[#333335] bg-[#1e1e20] p-4 pb-safe sm:max-w-lg sm:rounded-2xl">
            <div className="mb-2 flex items-center justify-between">
              <h2 className="font-medium">任务 #{selectedTask.id} · {STATUS_META[selectedTask.status]?.label}</h2>
              <button type="button" aria-label="关闭任务详情" className="rounded-lg border border-[#3a3a3c] px-2.5 py-1 text-sm" onClick={() => setSelectedTask(null)}>关闭</button>
            </div>
            {selectedTask.mediaUrl && (selectedTask.mediaMime?.startsWith("video/")
              ? <video src={selectedTask.mediaUrl} controls className="mb-3 w-full rounded-xl" />
              : <img src={selectedTask.mediaUrl} alt="任务结果图" className="mb-3 w-full rounded-xl" />)}
            {selectedTask.error && <p className="mb-2 text-sm text-red-300">{selectedTask.error}</p>}
            {selectedTask.resultText && (
              <pre className="mb-2 whitespace-pre-wrap break-words text-sm leading-6">{selectedTask.resultText}</pre>
            )}
            <p className="text-xs text-neutral-500">提交内容：{selectedTask.prompt || "（以上游节点为准）"}</p>
            <p className="mt-1 text-xs text-neutral-500">{new Date(selectedTask.createdAt).toLocaleString()}</p>
          </div>
        </div>,
        document.body,
      )}
    </div>
  );
}

/* ---------- 首页：管理画布 ----------
 * 大标题 + 宽幅点阵「新建画布」卡 + 搜索 + 最近画布封面卡片网格。
 * 卡片点开进入画布；右上角菜单改名/导出/删除；导入工作流在搜索行右侧。 */
type CanvasCard = State["canvases"][number];

function canvasTimeLabel(iso: string): string {
  const d = new Date(iso);
  const now = new Date();
  const sameDay = d.toDateString() === now.toDateString();
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  const hm = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  if (sameDay) return `今天 ${hm}`;
  if (d.toDateString() === yesterday.toDateString()) return `昨天 ${hm}`;
  return `${d.getMonth() + 1}月${d.getDate()}日 ${hm}`;
}

function CanvasHome(props: {
  canvases: CanvasCard[];
  currentId: number;
  notice: string;
  onDismissNotice: () => void;
  creating: boolean;
  importing: boolean;
  exporting: boolean;
  onCreate: () => void;
  onOpen: (id: number) => void;
  onRename: (id: number, name: string) => void;
  onDelete: (id: number) => void;
  onExport: (id: number) => void;
  onImportFile: (file: File | undefined) => void;
}) {
  const [query, setQuery] = useState("");
  const [menuId, setMenuId] = useState<number | null>(null);
  const [renamingId, setRenamingId] = useState<number | null>(null);
  const [renameText, setRenameText] = useState("");
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);
  const importRef = useRef<HTMLInputElement>(null);
  const sorted = [...props.canvases].sort((a, b) =>
    (b.lastOpenedAt ?? b.updatedAt).localeCompare(a.lastOpenedAt ?? a.updatedAt));
  const q = query.trim().toLowerCase();
  const visible = q ? sorted.filter((c) => c.name.toLowerCase().includes(q)) : sorted;
  const commitRename = (id: number) => {
    const name = renameText.trim();
    if (!name) return;
    props.onRename(id, name);
    setRenamingId(null);
  };
  return (
    <div className="h-dvh overflow-y-auto bg-[#0a0a0a] text-neutral-100">
      <div className="mx-auto w-full max-w-6xl px-4 pb-16 pt-safe sm:px-6">
        <div className="flex items-center justify-end gap-2 pt-4">
          <button type="button" aria-label="导入工作流 JSON 文件新建画布" disabled={props.importing}
            className="flex items-center gap-1.5 rounded-full border border-[#333335] bg-[#1c1c1e] px-3.5 py-2 text-sm text-neutral-200 hover:bg-white/10 disabled:opacity-50"
            onClick={() => importRef.current?.click()}>
            <Icon name="upload" size={15} />
            {props.importing ? "导入中…" : "导入工作流"}
          </button>
          <input ref={importRef} type="file" accept=".json,application/json" aria-label="选择工作流 JSON 文件" className="hidden"
            onChange={(e) => { props.onImportFile(e.target.files?.[0]); e.target.value = ""; }} />
        </div>

        <h1 className="pb-7 pt-6 text-center text-[26px] font-semibold tracking-wide sm:pt-10 sm:text-3xl">
          用画布，把想法做出来
        </h1>

        <button type="button" aria-label="新建画布" disabled={props.creating}
          className="canvas-grid flex h-36 w-full flex-col items-center justify-center gap-2.5 rounded-3xl border border-[#262628] bg-[#141415] text-neutral-200 transition-colors hover:border-[#3a3a3c] hover:text-white disabled:opacity-50 sm:h-44"
          onClick={props.onCreate}>
          <span className="grid h-10 w-10 place-items-center rounded-xl bg-white text-black">
            <Icon name="plus" size={20} />
          </span>
          <span className="text-sm">{props.creating ? "创建中…" : "新建画布"}</span>
        </button>

        <div className="relative mx-auto mt-5 max-w-2xl">
          <span className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-neutral-500">
            <Icon name="search" size={17} />
          </span>
          <input aria-label="搜索画布" value={query} placeholder="搜索画布名称"
            className="node-input w-full rounded-2xl border border-[#262628] bg-[#1a1a1c] py-3.5 pl-11 pr-4 text-[15px] outline-none placeholder:text-neutral-600 focus:border-[#3a3a3c]"
            onChange={(e) => setQuery(e.target.value)} />
        </div>

        {props.notice && (
          <div role="status" className="mx-auto mt-4 flex max-w-2xl items-center gap-3 rounded-2xl border border-[#333335] bg-[#1c1c1e] px-4 py-2.5 text-sm">
            <span className="min-w-0 flex-1">{props.notice}</span>
            <button type="button" aria-label="关闭提示" className="shrink-0 text-neutral-400 hover:text-white"
              onClick={props.onDismissNotice}>✕</button>
          </div>
        )}

        <h2 className="pb-3 pt-9 text-[15px] font-medium text-neutral-200">
          {q ? `搜索结果 ${visible.length}` : "最近画布"}
        </h2>
        {visible.length === 0 ? (
          <p className="rounded-2xl border border-dashed border-[#333335] px-4 py-10 text-center text-sm text-neutral-500">
            {q ? `没有叫「${query.trim()}」的画布，换个关键词试试。` : "还没有画布，点上方新建画布开始。"}
          </p>
        ) : (
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4 lg:grid-cols-4">
            {visible.map((c) => (
              <div key={c.id} className="group relative">
                <button type="button" aria-label={`打开画布 ${c.name}`}
                  className="relative block aspect-[4/3] w-full overflow-hidden rounded-2xl border border-[#262628] bg-[#171719] text-left outline-none transition-colors hover:border-[#3a3a3c] focus-visible:border-neutral-400"
                  onClick={() => props.onOpen(c.id)}>
                  {c.coverUrl ? (
                    <img src={c.coverUrl} alt="" loading="lazy" draggable={false}
                      className="absolute inset-0 h-full w-full object-cover" />
                  ) : (
                    <span className="canvas-grid absolute inset-0 grid place-items-center text-neutral-600">
                      <Icon name="assets" size={30} />
                    </span>
                  )}
                  <span aria-hidden="true" className="absolute inset-x-0 bottom-0 h-16 bg-gradient-to-t from-black/85 to-transparent" />
                  <span className="absolute inset-x-0 bottom-0 px-3 pb-2.5">
                    <span className="block truncate text-sm font-medium text-white">{c.name}</span>
                    <span className="mt-0.5 block text-xs text-neutral-400">
                      {c.nodeCount} 个节点 · {canvasTimeLabel(c.lastOpenedAt ?? c.updatedAt)}
                    </span>
                  </span>
                  {c.id === props.currentId && (
                    <span className="absolute left-2.5 top-2.5 rounded-full bg-black/65 px-2 py-0.5 text-[11px] text-neutral-200">当前画布</span>
                  )}
                  {c.runningCount > 0 && (
                    <span className="absolute bottom-2.5 right-3 flex items-center gap-1.5 text-xs text-amber-300">
                      <span className="pulse-dot h-1.5 w-1.5 rounded-full bg-amber-300" />
                      执行中
                    </span>
                  )}
                </button>

                <button type="button" aria-label={`画布操作 ${c.name}`} aria-expanded={menuId === c.id}
                  className="absolute right-2 top-2 grid h-8 w-8 place-items-center rounded-full bg-black/55 text-neutral-100 hover:bg-black/80"
                  onClick={() => { setMenuId(menuId === c.id ? null : c.id); setConfirmDeleteId(null); }}>
                  <Icon name="more" size={17} />
                </button>
                {menuId === c.id && (
                  <div role="menu" aria-label={`画布菜单 ${c.name}`}
                    className="absolute right-2 top-11 z-20 w-44 overflow-hidden rounded-xl border border-[#3a3a3c] bg-[#232325]/97 py-1.5 shadow-2xl backdrop-blur">
                    <button type="button" role="menuitem" aria-label={`重命名画布 ${c.name}`}
                      className="flex w-full items-center gap-2.5 px-3.5 py-2 text-left text-sm text-neutral-200 hover:bg-white/8"
                      onClick={() => { setMenuId(null); setRenamingId(c.id); setRenameText(c.name); }}>
                      <Icon name="edit" size={15} /> 重命名
                    </button>
                    <button type="button" role="menuitem" aria-label={`导出画布 ${c.name} 为工作流 JSON`}
                      disabled={props.exporting}
                      className="flex w-full items-center gap-2.5 px-3.5 py-2 text-left text-sm text-neutral-200 hover:bg-white/8 disabled:opacity-50"
                      onClick={() => { setMenuId(null); props.onExport(c.id); }}>
                      <Icon name="download" size={15} /> 导出工作流
                    </button>
                    {confirmDeleteId === c.id ? (
                      <div className="flex items-center gap-1.5 px-2.5 py-1">
                        <button type="button" role="menuitem" aria-label={`确认删除画布 ${c.name}`}
                          className="flex-1 rounded-lg bg-red-600 px-2.5 py-1.5 text-sm font-medium text-white hover:bg-red-500"
                          onClick={() => { setMenuId(null); setConfirmDeleteId(null); props.onDelete(c.id); }}>
                          确认删除
                        </button>
                        <button type="button" aria-label="取消删除画布"
                          className="rounded-lg px-2.5 py-1.5 text-sm text-neutral-400 hover:bg-white/8"
                          onClick={() => setConfirmDeleteId(null)}>取消</button>
                      </div>
                    ) : (
                      <button type="button" role="menuitem" aria-label={`删除画布 ${c.name}`}
                        className="flex w-full items-center gap-2.5 px-3.5 py-2 text-left text-sm text-red-300 hover:bg-red-500/10"
                        onClick={() => setConfirmDeleteId(c.id)}>
                        <Icon name="trash" size={15} /> 删除画布
                      </button>
                    )}
                  </div>
                )}

                {renamingId === c.id && (
                  <div className="absolute inset-x-0 bottom-0 z-20 flex items-center gap-1.5 rounded-b-2xl bg-[#1c1c1e]/97 p-2 backdrop-blur">
                    <input {...FIELDS.renameCanvas.name} aria-label={`画布新名称 ${c.name}`} value={renameText} autoFocus
                      className="node-input min-w-0 flex-1 rounded-lg border border-[#3a3a3c] bg-[#262628] px-2.5 py-1.5 text-sm outline-none"
                      onChange={(e) => setRenameText(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") commitRename(c.id);
                        if (e.key === "Escape") setRenamingId(null);
                      }} />
                    <button type="button" aria-label="确认改名" title="确认改名"
                      className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-white text-black disabled:opacity-40"
                      disabled={!renameText.trim()}
                      onClick={() => commitRename(c.id)}>
                      <Icon name="check" size={16} />
                    </button>
                    <button type="button" aria-label="取消改名" title="取消改名"
                      className="grid h-9 w-9 shrink-0 place-items-center rounded-full border border-[#4a4a4d] text-neutral-300 hover:bg-white/8"
                      onClick={() => setRenamingId(null)}>
                      <Icon name="close" size={15} />
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
        <p className="pt-8 text-center text-xs text-neutral-600">
          共 {props.canvases.length} 张画布 · 点卡片进入，右上角菜单改名、导出、删除
        </p>
      </div>
    </div>
  );
}

/* ---------- 行内引用编辑器 ----------
 * 内容里存的仍是 @[节点名] 原文（执行时服务端展开），编辑框里格式化
 * 成带缩略图的小标签：点上方产出物标签或输入 @
 * 选节点，标签插入到当前光标位置；退格整块删除标签。 */
type RefEditorHandle = { insertRef: (n: NodeT) => void };

function buildRefChip(name: string, target: NodeT | undefined): HTMLSpanElement {
  const chip = document.createElement("span");
  chip.className = "ref-chip";
  chip.dataset.ref = name;
  chip.contentEditable = "false";
  chip.title = `@${name}`;
  if (target?.mediaUrl && target.mediaMime?.startsWith("image/")) {
    const img = document.createElement("img");
    img.src = target.mediaUrl;
    img.alt = "";
    img.className = "ref-chip-img";
    chip.appendChild(img);
  }
  const label = document.createElement("span");
  label.textContent = `@${name}`;
  chip.appendChild(label);
  return chip;
}

function serializeRefEditor(root: HTMLElement): string {
  let out = "";
  const walk = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      out += node.textContent ?? "";
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const el = node as HTMLElement;
    if (el.dataset.ref) {
      out += `@[${el.dataset.ref}]`;
      return;
    }
    if (el.tagName === "BR") {
      out += "\n";
      return;
    }
    const block = el.tagName === "DIV" || el.tagName === "P";
    if (block && out && !out.endsWith("\n")) out += "\n";
    el.childNodes.forEach(walk);
    if (block && !out.endsWith("\n")) out += "\n";
  };
  root.childNodes.forEach(walk);
  return out.replace(/\n{3,}/g, "\n\n");
}

function renderRefEditor(root: HTMLElement, value: string, byTitle: Map<string, NodeT>) {
  root.textContent = "";
  const parts = value.split(/(@\[[^\]]{1,80}\])/g);
  for (const part of parts) {
    const m = /^@\[([^\]]{1,80})\]$/.exec(part);
    if (m?.[1]) {
      root.appendChild(buildRefChip(m[1].trim(), byTitle.get(m[1].trim())));
    } else if (part) {
      root.appendChild(document.createTextNode(part));
    }
  }
}

const RefEditor = forwardRef<RefEditorHandle, {
  value: string;
  ariaLabel: string;
  placeholder: string;
  candidates: NodeT[];
  upstreamIds: Set<number>;
  byTitle: Map<string, NodeT>;
  onChange: (value: string) => void;
  onConnectFrom: (fromId: number) => void;
  onBlurSave: () => void;
  tall?: boolean;
}>(function RefEditor(props, ref) {
  const editorRef = useRef<HTMLDivElement>(null);
  const savedRange = useRef<Range | null>(null);
  const [picker, setPicker] = useState<{ query: string; index: number } | null>(null);
  const [focused, setFocused] = useState(false);
  const pickerRange = useRef<Range | null>(null);

  const saveSelection = () => {
    const sel = window.getSelection();
    const editor = editorRef.current;
    if (!sel || sel.rangeCount === 0 || !editor) return;
    const range = sel.getRangeAt(0);
    if (editor.contains(range.commonAncestorContainer)) {
      savedRange.current = range.cloneRange();
    }
  };

  // 外部内容变化（模板同步/拼接填入/服务端回填）且没在编辑时重渲染标签；
  // 正在输入时绝不覆盖光标与已打内容。
  useEffect(() => {
    const editor = editorRef.current;
    if (!editor || document.activeElement === editor) return;
    if (serializeRefEditor(editor) !== props.value) {
      renderRefEditor(editor, props.value, props.byTitle);
    }
  }, [props.value, props.byTitle]);

  const emit = () => {
    const editor = editorRef.current;
    if (editor) props.onChange(serializeRefEditor(editor));
  };

  const insertChip = (n: NodeT, replace?: Range | null) => {
    const editor = editorRef.current;
    if (!editor) return;
    if (!props.upstreamIds.has(n.id)) props.onConnectFrom(n.id);
    editor.focus();
    const sel = window.getSelection();
    let range: Range;
    if (replace && editor.contains(replace.commonAncestorContainer)) {
      range = replace;
    } else if (savedRange.current && editor.contains(savedRange.current.commonAncestorContainer)) {
      range = savedRange.current;
    } else {
      range = document.createRange();
      range.selectNodeContents(editor);
      range.collapse(false);
    }
    range.deleteContents();
    const chip = buildRefChip(n.title, n);
    const space = document.createTextNode(" ");
    range.insertNode(space);
    range.insertNode(chip);
    const after = document.createRange();
    after.setStartAfter(space);
    after.collapse(true);
    sel?.removeAllRanges();
    sel?.addRange(after);
    savedRange.current = after.cloneRange();
    pickerRange.current = null;
    setPicker(null);
    emit();
  };

  useImperativeHandle(ref, () => ({
    insertRef: (n: NodeT) => insertChip(n),
  }));

  const onInput = () => {
    emit();
    saveSelection();
    const sel = window.getSelection();
    const anchor = sel?.anchorNode;
    if (!anchor || anchor.nodeType !== Node.TEXT_NODE) {
      setPicker(null);
      pickerRange.current = null;
      return;
    }
    const offset = sel.anchorOffset;
    const before = (anchor.textContent ?? "").slice(0, offset);
    const match = /@([^\s@\[\]]*)$/.exec(before);
    if (!match) {
      setPicker(null);
      pickerRange.current = null;
      return;
    }
    const range = document.createRange();
    range.setStart(anchor, offset - match[0].length);
    range.setEnd(anchor, offset);
    pickerRange.current = range;
    setPicker({ query: match[1] ?? "", index: 0 });
  };

  const filtered = props.candidates.filter(
    (n) => !picker || n.title.toLowerCase().includes(picker.query.toLowerCase()),
  );

  return (
    <div>
      <div
        ref={editorRef}
        role="textbox"
        aria-multiline="true"
        aria-label={props.ariaLabel}
        contentEditable
        suppressContentEditableWarning
        data-placeholder={props.placeholder}
        className={`ref-editor w-full overflow-y-auto whitespace-pre-wrap break-words rounded-xl bg-[#262628] px-3.5 py-3 leading-7 text-neutral-100 outline-none focus:ring-1 focus:ring-[#4a4a4d] ${props.tall ? "max-h-[52dvh] min-h-[300px] text-base" : "max-h-[340px] min-h-[170px] text-[15px]"} ${!props.value.trim() && !focused ? "ref-editor-empty" : ""}`}
        onInput={onInput}
        onFocus={() => { setFocused(true); saveSelection(); }}
        onKeyUp={saveSelection}
        onMouseUp={saveSelection}
        onBlur={() => {
          setFocused(false);
          saveSelection();
          setTimeout(() => setPicker(null), 150);
          props.onBlurSave();
        }}
        onPaste={(e) => {
          e.preventDefault();
          const text = e.clipboardData.getData("text/plain");
          if (text) document.execCommand("insertText", false, text);
        }}
        onKeyDown={(e) => {
          if (!picker || filtered.length === 0) return;
          if (e.key === "ArrowDown") {
            e.preventDefault();
            setPicker({ ...picker, index: Math.min(picker.index + 1, Math.min(filtered.length, 8) - 1) });
          } else if (e.key === "ArrowUp") {
            e.preventDefault();
            setPicker({ ...picker, index: Math.max(picker.index - 1, 0) });
          } else if (e.key === "Enter") {
            const picked = filtered[picker.index];
            if (picked) {
              e.preventDefault();
              insertChip(picked, pickerRange.current);
            }
          } else if (e.key === "Escape") {
            setPicker(null);
            pickerRange.current = null;
          }
        }}
      />
      {picker && (
        <div data-scroll-area="true" className="mt-1.5 max-h-48 overflow-y-auto rounded-xl border border-[#3a3a3c] bg-[#1e1e20] py-1"
          role="listbox" aria-label="引用上游节点">
          <p className="px-3 pb-1 pt-1.5 text-xs text-neutral-500">引用产出物（↑↓ 选择，Enter 插入到光标处）</p>
          {filtered.slice(0, 8).map((n, i) => (
            <button key={n.id} type="button" role="option" aria-selected={i === picker.index}
              aria-label={`引用节点 ${n.title}${props.upstreamIds.has(n.id) ? "" : "，将自动连线"}`}
              className={`flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm text-neutral-200 ${i === picker.index ? "bg-white/10" : "hover:bg-white/10"}`}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => insertChip(n, pickerRange.current)}>
              {n.mediaUrl && n.mediaMime?.startsWith("image/")
                ? <img src={n.mediaUrl} alt="" className="h-6 w-6 rounded object-cover" />
                : <span className="text-neutral-500"><Icon name={n.type} size={15} /></span>}
              <span className="min-w-0 flex-1 truncate">@{n.title}</span>
              <span className="shrink-0 text-xs text-neutral-500">
                {TYPE_META[n.type].label}{props.upstreamIds.has(n.id) ? "" : " · 自动连线"}
              </span>
            </button>
          ))}
          {filtered.length === 0 && (
            <p className="px-3 py-2 text-sm text-neutral-500">没有匹配的节点，先连线或点上方产出物标签。</p>
          )}
        </div>
      )}
    </div>
  );
});

/* 生成中卡片：点阵呼吸动画 + 「生成中」徽标（不编造百分比） */
function GeneratingOverlay() {
  return (
    <div className="pointer-events-none absolute inset-0 overflow-hidden rounded-[18px]" aria-hidden="true">
      <div className="gen-dots absolute inset-0" />
      <span className="absolute left-3 top-3 flex items-center gap-1.5 rounded-md bg-black/55 px-2 py-1 text-xs text-neutral-200">
        生成中
        <span className="flex gap-0.5">
          <span className="gen-dot" />
          <span className="gen-dot" style={{ animationDelay: "0.18s" }} />
          <span className="gen-dot" style={{ animationDelay: "0.36s" }} />
        </span>
      </span>
    </div>
  );
}

function NodeCard(props: {
  node: NodeT;
  scale: number;
  selected: boolean;
  groupSelected: boolean;
  zIndex: number;
  linkHover: boolean;
  connectFrom: number | null;
  executing: boolean;
  panelFlip: boolean;
  panelShiftX: number;
  drawerPanel: boolean;
  onClosePanel: () => void;
  inlineEditRequested: boolean;
  onInlineEditDone: () => void;
  onMetrics: (port: number, height: number) => void;
  onSelect: (shift: boolean) => void;
  onSelectSingle: () => void;
  onContextMenu: (e: { clientX: number; clientY: number }) => void;
  onMove: (dx: number, dy: number) => void;
  onMoveEnd: (dx: number, dy: number) => void;
  onSave: (title: string, description: string, content: string, skill: string, resultText?: string) => void;
  onExecute: () => void;
  onPortPointerDown: (dir: "out" | "in", e: RPointerEvent) => void;
  onPortPointerMove: (e: RPointerEvent) => void;
  onPortPointerUp: () => void;
  upstream: NodeT[];
  allNodes: NodeT[];
  onConnectFrom: (fromId: number) => void;
  onUpload: () => void;
  onLibrary: () => void;
}) {
  const { node } = props;
  const meta = TYPE_META[node.type];
  const status = STATUS_META[node.status] ?? STATUS_META.idle!;
  const generating = node.status === "running" || node.status === "pending";
  const [title, setTitle] = useState(node.title);
  const [description, setDescription] = useState(node.description);
  const [content, setContent] = useState(node.content);
  const [skill, setSkill] = useState(node.skill);
  const [addRefOpen, setAddRefOpen] = useState(false);
  const [spliceOpen, setSpliceOpen] = useState(false);
  const [spliceText, setSpliceText] = useState("");
  const editorRef = useRef<RefEditorHandle>(null);
  const drag = useRef<{ startX: number; startY: number; moved: boolean } | null>(null);
  const headerRef = useRef<HTMLDivElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const metricsCb = useRef(props.onMetrics);
  metricsCb.current = props.onMetrics;
  // 实测卡片高：连接点在卡片垂直中点，连线端点与框选范围都按实测走。
  useEffect(() => {
    const card = cardRef.current; const header = headerRef.current;
    if (!card || !header) return;
    const report = () => metricsCb.current(
      header.offsetHeight + card.offsetHeight / 2,
      header.offsetHeight + card.offsetHeight,
    );
    report();
    const ro = new ResizeObserver(report);
    ro.observe(card); ro.observe(header);
    return () => ro.disconnect();
  }, []);
  // 服务端内容变化（模板升级、执行回填）时同步本地编辑态，但不覆盖正在输入的改动。
  const prevServer = useRef({ title: node.title, description: node.description, content: node.content, skill: node.skill });
  useEffect(() => {
    const prev = prevServer.current;
    if (node.title !== prev.title && title === prev.title) setTitle(node.title);
    if (node.description !== prev.description && description === prev.description) setDescription(node.description);
    if (node.content !== prev.content && content === prev.content) setContent(node.content);
    if (node.skill !== prev.skill && skill === prev.skill) setSkill(node.skill);
    prevServer.current = { title: node.title, description: node.description, content: node.content, skill: node.skill };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [node.title, node.description, node.content, node.skill]);
  const executable = nodeExecutable(node);
  const hasEditor = node.type !== "image" && node.type !== "result";
  const dirty = title !== node.title || description !== node.description ||
    content !== node.content || skill !== node.skill;
  const save = () => { if (dirty && title.trim()) props.onSave(title.trim(), description, content, skill); };
  const isVideoMedia = !!node.mediaUrl && !!node.mediaMime?.startsWith("video/");
  const isImageMedia = !!node.mediaUrl && !isVideoMedia;
  const [mediaFailedUrl, setMediaFailedUrl] = useState<string | null>(null);
  const mediaFailed = !!node.mediaUrl && mediaFailedUrl === node.mediaUrl;
  const [mediaRetry, setMediaRetry] = useState(0);
  const mediaSrc = node.mediaUrl
    ? (mediaRetry ? `${node.mediaUrl}${node.mediaUrl.includes("?") ? "&" : "?"}retry=${mediaRetry}` : node.mediaUrl)
    : null;
  // 图片先把 PNG 取好缓存，右键菜单点复制时直接写剪贴板、不拖过手势窗口。
  useEffect(() => {
    if (isImageMedia && node.mediaUrl) {
      void fetchImageAsPngCached(node.mediaUrl).catch(() => undefined);
    }
  }, [isImageMedia, node.mediaUrl]);

  /* --- 上游产出物标签：点击插入到编辑框当前光标位置 --- */
  const referencedNames = new Set(
    [...content.matchAll(/@\[([^\]]{1,80})\]/g)].map((m) => (m[1] ?? "").trim()),
  );
  const upstreamIds = new Set(props.upstream.map((u) => u.id));
  const refCandidates = [
    ...props.upstream,
    ...props.allNodes.filter((n) => n.id !== node.id && !upstreamIds.has(n.id)),
  ];
  const byTitle = new Map(props.allNodes.map((n) => [n.title, n]));
  const insertRefAtCaret = (n: NodeT) => {
    editorRef.current?.insertRef(n);
    setAddRefOpen(false);
  };
  /* --- 拼接预览：自动收集上游文本段按连线顺序拼接 --- */
  const spliceUpstream = props.upstream.filter((u) => u.type === "text");
  const producedSplice = spliceUpstream.filter((u) => u.resultText.trim());
  const collectedSplice = producedSplice
    .map((u) => `【${u.title}】\n${u.resultText.trim()}`)
    .join("\n\n");

  const dragHandlers = {
    onPointerDown: (e: RPointerEvent) => {
      if ((e.target as HTMLElement).closest("input,textarea,select,button,a,[contenteditable='true']")) return;
      // 右击走节点菜单、Shift+点击切换多选，都不拖动节点。
      if (e.pointerType === "mouse" && e.button !== 0) return;
      if (e.shiftKey) return;
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
      drag.current = { startX: e.clientX, startY: e.clientY, moved: false };
    },
    onPointerMove: (e: RPointerEvent) => {
      const d = drag.current;
      if (!d) return;
      const dx = (e.clientX - d.startX) / props.scale;
      const dy = (e.clientY - d.startY) / props.scale;
      if (Math.abs(dx) + Math.abs(dy) > 2) d.moved = true;
      if (d.moved) props.onMove(dx, dy);
    },
    onPointerUp: (e: RPointerEvent) => {
      const d = drag.current;
      drag.current = null;
      if (d?.moved) {
        props.onMoveEnd(
          (e.clientX - d.startX) / props.scale,
          (e.clientY - d.startY) / props.scale,
        );
      }
    },
    onPointerCancel: (e: RPointerEvent) => {
      const d = drag.current;
      drag.current = null;
      if (d?.moved) {
        props.onMoveEnd(
          (e.clientX - d.startX) / props.scale,
          (e.clientY - d.startY) / props.scale,
        );
      }
    },
  };

  // 卡片只展示目前的结果：媒体优先，其次结果文本；文本节点没产出时
  // 显示它现在的文本（固定提示词/待产出模板带徽标区分）。
  const displayText = node.resultText || (node.type === "text" ? content : "");
  const emptyMinH = node.type === "video" ? "min-h-[420px]"
    : node.type === "image_gen" || node.type === "image" ? "min-h-[300px]"
    : node.type === "text" ? "min-h-[240px]"
    : "min-h-[180px]";

  /* --- 文本节点双击编辑最终文本（卡片内直接改，失焦保存、Esc 取消） ---
   * 改的是卡片上展示的最终文本：已有产出且与模板不同时只改产出
   * （resultText）、模板原文不动；没产出时改的即节点文本本身。 */
  const [editingFinal, setEditingFinal] = useState(false);
  const [finalDraft, setFinalDraft] = useState("");
  const finalRef = useRef<HTMLTextAreaElement>(null);
  const finalCancel = useRef(false);
  const startInlineEdit = () => {
    if (node.type !== "text" || generating) return;
    finalCancel.current = false;
    setFinalDraft(displayText);
    setEditingFinal(true);
    props.onSelectSingle();
  };
  useEffect(() => {
    if (props.inlineEditRequested) {
      startInlineEdit();
      props.onInlineEditDone();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.inlineEditRequested]);
  useEffect(() => {
    if (!editingFinal) return;
    const ta = finalRef.current;
    if (ta) {
      ta.focus();
      ta.setSelectionRange(ta.value.length, ta.value.length);
      ta.scrollTop = 0;
    }
  }, [editingFinal]);
  const commitInlineEdit = () => {
    setEditingFinal(false);
    if (finalCancel.current || finalDraft === displayText) return;
    const t = title.trim() || node.title;
    if (node.resultText && node.resultText !== node.content) {
      props.onSave(t, description, content, skill, finalDraft);
    } else if (node.resultText) {
      setContent(finalDraft);
      props.onSave(t, description, finalDraft, skill, finalDraft);
    } else {
      setContent(finalDraft);
      props.onSave(t, description, finalDraft, skill);
    }
  };

  // 选中节点编辑面板：桌面端在卡片下方（随画布缩放）；手机端
  // （<640px）抽到屏幕底部大抽屉——面板在缩放层里时 30% 缩放
  // 只剩小框还得手动放大，抽屉用 Portal 脱离画布 transform、
  // 全宽不缩放、编辑区加高，底部操作行吸底可达。
  const panel = props.selected && !editingFinal ? (
    <div
      data-node-panel="true"
      role={props.drawerPanel ? "dialog" : undefined}
      aria-label={props.drawerPanel ? `节点编辑面板 ${node.title}` : undefined}
      className={props.drawerPanel
        ? "fixed inset-x-0 bottom-0 z-[70] flex h-[72dvh] max-h-[88dvh] w-full flex-col overflow-hidden rounded-t-[24px] border-t border-[#3a3a3c] bg-[#1c1c1e] px-4 pt-1.5 shadow-2xl"
        : `node-scroll absolute left-1/2 z-50 max-h-[720px] w-[600px] max-w-[calc(100vw-24px)] overflow-y-auto rounded-[20px] border border-[#3a3a3c] bg-[#1c1c1e] p-4 shadow-2xl ${props.panelFlip ? "bottom-[calc(100%+12px)]" : "top-[calc(100%+12px)]"}`}
      style={props.drawerPanel ? undefined : { transform: `translateX(calc(-50% + ${props.panelShiftX}px))` }}
      onPointerDown={(e) => e.stopPropagation()}
    >
      {props.drawerPanel && (
        <div className="flex items-center pb-1 pt-1">
          <span aria-hidden="true" className="mx-auto h-1 w-10 rounded-full bg-[#4a4a4d]" />
          <button type="button" aria-label="关闭节点编辑面板"
            className="-mr-1 grid h-9 w-9 shrink-0 place-items-center rounded-full text-neutral-400 hover:bg-white/10 hover:text-white"
            onClick={() => { save(); props.onClosePanel(); }}>
            <Icon name="close" size={17} />
          </button>
        </div>
      )}
      <div className="flex items-center gap-1 pb-1">
        <span className="text-[15px] text-neutral-500">@</span>
        <input {...FIELDS.saveNode.title} aria-label={`节点名称 ${node.title}`} value={title}
          placeholder="节点名称"
          className={`node-input min-w-0 flex-1 bg-transparent py-0.5 font-medium text-neutral-100 outline-none ${props.drawerPanel ? "text-base" : "text-[15px]"}`}
          onChange={(e) => setTitle(e.target.value)} onBlur={save} />
        <span className="flex shrink-0 items-center gap-1.5 text-xs" style={{ color: status.color }}>
          <span className={`h-1.5 w-1.5 rounded-full ${generating ? "pulse-dot" : ""}`} style={{ background: status.color }} />
          {status.label}
        </span>
      </div>
      <textarea {...FIELDS.saveNode.description} aria-label={`节点描述 ${node.title}`} value={description} rows={props.drawerPanel || description.length > 52 ? 2 : 1}
        placeholder="添加描述…"
        className={`node-area w-full resize-none bg-transparent py-0.5 leading-5 text-neutral-400 outline-none ${props.drawerPanel ? "text-[15px]" : "text-sm"}`}
        onChange={(e) => setDescription(e.target.value)} onBlur={save} />
      {node.sourceKind && (
        <p className="truncate pb-1 text-xs text-neutral-500" title={node.sourceRef}>
          {SOURCE_META[node.sourceKind] ?? node.sourceKind}
          {node.sourceRef ? ` · ${node.sourceRef.split("｜")[0]}` : ""}
        </p>
      )}

      {/* 中间区：手机抽屉里占满剩余高度滚动，底部操作行始终可达 */}
      <div className={props.drawerPanel ? "node-scroll min-h-0 flex-1 overflow-y-auto" : undefined}>
      {!hasEditor && props.drawerPanel && (
        node.mediaUrl && mediaSrc && !mediaFailed ? (
          isVideoMedia
            ? <video src={mediaSrc} controls className="h-full max-h-full w-full rounded-xl object-contain" />
            : <img src={mediaSrc} alt={`${node.title} 的图片`} className="h-full max-h-full w-full rounded-xl object-contain" />
        ) : (
          <div className="grid h-full place-items-center rounded-xl border border-dashed border-[#3a3a3c] text-neutral-600">
            <span className="flex flex-col items-center gap-2 text-sm">
              <Icon name="image" size={30} />
              还没有图片，点下方图标上传或从资源库选
            </span>
          </div>
        )
      )}
      {hasEditor && (
        <>
          {/* 上游产出物标签：点击插入到编辑框当前光标位置 */}
          <div className="flex flex-wrap items-start gap-2 pb-2.5 pt-1">
            {props.upstream.map((u) => {
              const active = referencedNames.has(u.title);
              return (
                <button key={u.id} type="button" aria-pressed={active}
                  aria-label={`在光标处引用上游产出物 ${u.title}`}
                  title={active ? "已引用，再点在光标处再插入一次" : "点击在光标处引用这个产出物"}
                  className="group flex w-14 flex-col items-center gap-1"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => insertRefAtCaret(u)}>
                  {u.mediaUrl && u.mediaMime?.startsWith("image/")
                    ? <img src={u.mediaUrl} alt="" className={`h-11 w-11 rounded-lg object-cover ring-2 ${active ? "ring-blue-500" : "ring-transparent group-hover:ring-[#4a4a4d]"}`} />
                    : <span className={`grid h-11 w-11 place-items-center rounded-lg bg-[#262628] text-neutral-400 ring-2 ${active ? "ring-blue-500" : "ring-transparent group-hover:ring-[#4a4a4d]"}`}><Icon name={u.type} size={18} /></span>}
                  <span className={`w-full truncate text-center text-xs ${active ? "text-blue-300" : "text-neutral-400"}`}>@{u.title}</span>
                </button>
              );
            })}
            <button type="button" aria-expanded={addRefOpen} aria-label={`添加引用到 ${node.title}`}
              title="引用其他节点（自动连线）"
              className="flex w-14 flex-col items-center gap-1"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => setAddRefOpen((v) => !v)}>
              <span className="grid h-11 w-11 place-items-center rounded-lg border border-dashed border-[#4a4a4d] text-neutral-300 hover:bg-white/10">
                <Icon name="plus" size={18} />
              </span>
              <span className="text-xs text-neutral-400">引用</span>
            </button>
          </div>
          {addRefOpen && (
            <div data-scroll-area="true" className="mb-2 max-h-48 overflow-y-auto rounded-xl border border-[#3a3a3c] bg-[#262628] py-1"
              role="listbox" aria-label="选择要引用的节点">
              {refCandidates.map((n) => (
                <button key={n.id} type="button" role="option" aria-selected={referencedNames.has(n.title)}
                  aria-label={`在光标处引用节点 ${n.title}${upstreamIds.has(n.id) ? "" : "，将自动连线"}`}
                  className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm text-neutral-200 hover:bg-white/10"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => insertRefAtCaret(n)}>
                  {n.mediaUrl && n.mediaMime?.startsWith("image/")
                    ? <img src={n.mediaUrl} alt="" className="h-6 w-6 rounded object-cover" />
                    : <span className="text-neutral-500"><Icon name={n.type} size={15} /></span>}
                  <span className="min-w-0 flex-1 truncate">@{n.title}</span>
                  <span className="shrink-0 text-xs text-neutral-500">
                    {TYPE_META[n.type].label}{upstreamIds.has(n.id) ? "" : " · 自动连线"}
                  </span>
                </button>
              ))}
              {refCandidates.length === 0 && (
                <p className="px-3 py-2 text-sm text-neutral-500">画布上还没有其他节点可引用。</p>
              )}
            </div>
          )}
          <RefEditor
            ref={editorRef}
            value={content}
            ariaLabel={`节点内容 ${node.title}`}
            placeholder={meta.placeholder}
            candidates={refCandidates}
            upstreamIds={upstreamIds}
            byTitle={byTitle}
            onChange={setContent}
            onConnectFrom={props.onConnectFrom}
            onBlurSave={save}
            tall={props.drawerPanel}
          />
          {spliceUpstream.length >= 2 && (
            <div className="pt-2.5">
              <div className="flex items-center gap-2 rounded-xl border border-[#3a3a3c] bg-[#262628] py-1.5 pl-3 pr-1.5">
                <span className="min-w-0 flex-1 truncate text-sm text-neutral-300">
                  拼接预览 · 已产出 {producedSplice.length}/{spliceUpstream.length} 段 · 共 {collectedSplice.length} 字
                </span>
                <button type="button" aria-expanded={spliceOpen} aria-label={`拼接预览 ${node.title}`}
                  title={spliceOpen ? "收起拼接预览" : "展开拼接预览"}
                  className="grid h-9 w-9 shrink-0 place-items-center rounded-full text-neutral-200 hover:bg-white/10"
                  onClick={() => {
                    if (!spliceOpen) { setSpliceText(collectedSplice); }
                    setSpliceOpen((v) => !v);
                  }}>
                  <Icon name="layers" size={18} />
                </button>
              </div>
              {spliceOpen && (
                <div className="pt-2">
                  <p className="pb-1.5 text-xs leading-5 text-neutral-500">
                    {spliceUpstream.map((u) => `${u.title}${u.resultText.trim() ? " ✓已产出" : "（待产出，先执行该节点）"}`).join(" · ")}
                    {producedSplice.length === 0 && "。上游段都还没产出，拼接文本为空。"}
                  </p>
                  <textarea aria-label={`拼接文本 ${node.title}`} value={spliceText} rows={8}
                    className="node-area w-full resize-y rounded-xl border border-[#3a3a3c] bg-[#262628] p-3 text-sm leading-6 text-neutral-100 outline-none"
                    onChange={(e) => setSpliceText(e.target.value)} />
                  <div className="flex items-center gap-1.5 pt-2">
                    <span className="text-xs text-neutral-500">{spliceText.length} 字</span>
                    <span className="flex-1" />
                    <button type="button" aria-label={`把拼接文本填入节点内容 ${node.title}`} title="填入节点内容"
                      className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-white text-black"
                      onClick={() => {
                        setContent(spliceText);
                        props.onSave(title.trim() || node.title, description, spliceText, skill);
                      }}>
                      <Icon name="check" size={18} />
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
        </>
      )}
      </div>

      {/* 面板底部操作行：全图标按钮（左类型/技能，右保存/换图/资源库/执行↑；
          复制/下载/删除在右击卡片菜单） */}
      <div className={`flex items-center gap-2 pt-3 ${props.drawerPanel ? "pb-safe" : ""}`}>
        <span className="flex items-center gap-1.5 text-sm text-neutral-300">
          <Icon name={node.type} size={16} />
          {meta.label}节点
        </span>
        {node.type === "skill" && (
          <select aria-label="选择技能" value={skill}
            className="min-w-0 max-w-44 rounded-lg border border-[#3a3a3c] bg-[#262628] px-2 py-1.5 text-sm text-neutral-200 outline-none"
            onChange={(e) => { setSkill(e.target.value); props.onSave(title.trim() || node.title, description, content, e.target.value); }}>
            {SKILLS.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
            {!SKILLS.some((s) => s.value === skill) && skill && <option value={skill}>{skill}</option>}
          </select>
        )}
        <span className="flex-1" />
        {dirty && (
          <button type="button" aria-label={`保存节点 ${node.title}`} title="保存"
            className="grid h-10 w-10 shrink-0 place-items-center rounded-full border border-[#4a4a4d] text-neutral-200 hover:bg-white/8" onClick={save}>
            <Icon name="check" size={18} />
          </button>
        )}
        {node.type === "image" && (
          <>
            <button type="button" aria-label={`上传图片到 ${node.title}`}
              title={node.mediaUrl ? "换图（上传图片）" : "上传图片"}
              className="grid h-10 w-10 shrink-0 place-items-center rounded-full border border-[#4a4a4d] text-neutral-200 hover:bg-white/8" onClick={props.onUpload}>
              <Icon name="imagePlus" size={19} />
            </button>
            <button type="button" aria-label={`从资源库选择图片到 ${node.title}`} title="资源库"
              className="grid h-10 w-10 shrink-0 place-items-center rounded-full border border-[#4a4a4d] text-neutral-200 hover:bg-white/8" onClick={props.onLibrary}>
              <Icon name="assets" size={19} />
            </button>
          </>
        )}
        {executable && (
          <button type="button" aria-label={`执行节点 ${node.title}`}
            title={generating ? "生成中" : "执行"}
            disabled={props.executing || generating}
            className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-white text-black disabled:opacity-40"
            onClick={() => { save(); props.onExecute(); }}>
            <Icon name="arrowUp" size={17} />
          </button>
        )}
      </div>
    </div>
  ) : null;

  return (
    <article
      data-node="true"
      aria-label={`${meta.label}节点 ${node.title}`}
      className="absolute"
      style={{ left: node.x, top: node.y, width: nodeW(node), zIndex: props.zIndex + (props.selected || props.groupSelected ? 1000 : 0) }}
      onPointerDown={(e) => {
        if ((e.target as HTMLElement).closest("[data-node-panel]")) return;
        props.onSelect(e.shiftKey);
      }}
      onFocus={() => props.onSelect(false)}
      onContextMenu={(e) => {
        // 编辑框内保留原生右键（粘贴等）；卡片上右击出节点菜单。
        if ((e.target as HTMLElement).closest("[data-node-panel], input, textarea, select, [contenteditable='true']")) return;
        e.preventDefault();
        e.stopPropagation();
        props.onContextMenu(e);
      }}
    >
      {/* 卡片上方外侧小字节点名（拖拽把手） */}
      <div ref={headerRef} role="button" tabIndex={0}
        aria-label={`选中节点 ${node.title}`}
        className="flex cursor-grab touch-none items-center gap-1.5 px-1 pb-1.5 text-[13px] text-neutral-400 outline-none active:cursor-grabbing"
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            props.onSelect(e.shiftKey);
          }
        }}
        {...dragHandlers}>
        <Icon name={node.type} size={14} />
        <span className="truncate">{title || meta.label}</span>
        {(generating || node.status === "failed") && (
          <span className="ml-auto flex shrink-0 items-center gap-1 text-xs" style={{ color: status.color }}>
            <span className={`h-1.5 w-1.5 rounded-full ${generating ? "pulse-dot" : ""}`} style={{ background: status.color }} />
            {status.label}
          </span>
        )}
      </div>

      {/* 结果卡片：只展示目前的结果，生成中点阵加载动画。
          连接点在裁剪层外侧、卡片垂直中点，不再被 overflow-hidden
          裁掉一半压在文字上。 */}
      <div className="relative">
      <div
        ref={cardRef}
        className={`relative overflow-hidden rounded-[18px] border bg-[#1e1e20] shadow-2xl ${editingFinal ? "" : "cursor-grab active:cursor-grabbing"} ${props.groupSelected ? "ring-2 ring-blue-500/70" : ""}`}
        style={{
          borderColor: props.linkHover ? "#4ade80"
            : generating ? "#3b82f6"
            : props.connectFrom === node.id ? "#3b82f6"
            : props.groupSelected ? "#3b82f6"
            : props.selected ? "#8a8a8e" : "#333335",
        }}
        title={node.type === "text" && !editingFinal ? "双击编辑最终文本 · 右击复制/删除" : "右击复制/删除"}
        onDoubleClick={(e) => {
          if (node.type !== "text") return;
          e.stopPropagation();
          startInlineEdit();
        }}
        {...dragHandlers}
      >
        {node.mediaUrl && mediaSrc && !mediaFailed ? (
          node.mediaMime?.startsWith("video/")
            ? <video key={mediaSrc} src={mediaSrc} controls className="max-h-[460px] min-h-[240px] w-full object-contain"
                onError={() => setMediaFailedUrl(node.mediaUrl)} />
            : <img key={mediaSrc} src={mediaSrc} alt={`${node.title} 的图片`} className="max-h-[460px] min-h-[240px] w-full object-cover"
                draggable={false}
                onError={() => {
                  // 回填刚完成时图片可能还没就绪，先自动重试两次再报错。
                  if (mediaRetry < 2) {
                    setTimeout(() => setMediaRetry((n) => n + 1), 1200);
                  } else {
                    setMediaFailedUrl(node.mediaUrl);
                  }
                }} />
        ) : node.mediaUrl && mediaFailed ? (
          <div className={`flex ${emptyMinH} flex-col items-center justify-center gap-2 px-4 py-8 text-center`}>
            <p className="text-sm text-red-300">图片已回填但加载失败，点重新加载或下载试试，或重新执行本节点。</p>
            <div className="flex gap-1.5">
              <button type="button" aria-label={`重新加载 ${node.title} 的图片`}
                className="rounded-lg bg-white px-3 py-1.5 text-sm font-medium text-black"
                onClick={() => { setMediaFailedUrl(null); setMediaRetry((n) => n + 1); }}>重新加载</button>
              <a href={node.mediaUrl} download aria-label={`下载 ${node.title} 的图片`}
                className="rounded-lg border border-[#4a4a4d] px-3 py-1.5 text-sm text-neutral-200">下载图片</a>
            </div>
          </div>
        ) : editingFinal ? (
          <div className="relative bg-[#262628]">
            <span className="absolute left-3 top-3 z-10 rounded-md bg-blue-500/20 px-2 py-0.5 text-xs text-blue-200">
              编辑最终文本
            </span>
            <textarea
              ref={finalRef}
              aria-label={`编辑最终文本 ${node.title}`}
              value={finalDraft}
              placeholder="输入最终文本…"
              data-scroll-area="true"
              className="node-scroll block max-h-[380px] min-h-[240px] w-full resize-none overflow-y-auto whitespace-pre-wrap break-words bg-transparent px-4 pb-9 pt-10 text-sm leading-6 text-neutral-100 outline-none"
              onChange={(e) => setFinalDraft(e.target.value)}
              onPointerDown={(e) => e.stopPropagation()}
              onDoubleClick={(e) => e.stopPropagation()}
              onBlur={commitInlineEdit}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  e.preventDefault();
                  e.stopPropagation();
                  finalCancel.current = true;
                  setEditingFinal(false);
                } else if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                  e.preventDefault();
                  (e.target as HTMLTextAreaElement).blur();
                }
              }}
            />
            <span className="pointer-events-none absolute bottom-2.5 right-3 rounded-md bg-black/50 px-2 py-0.5 text-xs text-neutral-400">
              失焦保存 · Esc 取消
            </span>
          </div>
        ) : displayText ? (
          <div className="relative">
            {((node.resultText && node.resultText !== content) || (executable && node.type === "text" && !node.resultText)) && (
              <span className={`absolute left-3 top-3 z-10 rounded-md px-2 py-0.5 text-xs ${node.resultText && node.resultText !== content ? "bg-green-500/20 text-green-300" : "bg-white/10 text-neutral-400"}`}>
                {node.resultText && node.resultText !== content ? "结果" : "待产出 · 模板"}
              </span>
            )}
            <pre data-scroll-area="true"
              className={`node-scroll max-h-[380px] overflow-y-auto whitespace-pre-wrap break-words pb-4 pl-4 pr-5 text-sm leading-6 ${node.status === "failed" ? "text-red-200" : "text-neutral-100"} ${((node.resultText && node.resultText !== content) || (executable && node.type === "text" && !node.resultText)) ? "pt-10" : "pt-4"}`}>
              {displayText}
            </pre>
          </div>
        ) : (
          <div className={`flex ${emptyMinH} flex-col items-center justify-center gap-2 bg-[#171719] px-4 text-center`}>
            {node.type === "text" && !generating ? (
              <>
                <span className="text-sm text-neutral-500">双击编辑文本</span>
                <span className="text-xs text-neutral-600">或点开在下方写提示词，点 ↑ 执行产出</span>
              </>
            ) : (
              <>
                <span className="text-neutral-600"><Icon name={node.type} size={28} /></span>
                <span className="text-xs text-neutral-600">
                  {node.type === "image" ? "点开选择图片"
                    : generating ? "正在生成…"
                    : props.selected ? "在下方写提示词，点 ↑ 执行"
                    : "点开编辑提示词"}
                </span>
              </>
            )}
          </div>
        )}
        {generating && <GeneratingOverlay />}
      </div>
        {/* 两侧圆形 ＋ 连接点：拖出连线到另一节点松开完成，也可点选 */}
        <button type="button" aria-label={`连线入口 ${node.title}，拖到另一节点连线`}
          title="拖到另一节点连线"
          className="absolute -left-[13px] top-1/2 z-20 shadow-lg grid h-[26px] min-h-0 w-[26px] -translate-y-1/2 touch-none place-items-center rounded-full border bg-[#1e1e20] text-[15px] leading-none"
          style={{
            borderColor: props.linkHover ? "#4ade80" : props.connectFrom !== null && props.connectFrom !== node.id ? "#4ade80" : "#4a4a4d",
            color: props.linkHover || (props.connectFrom !== null && props.connectFrom !== node.id) ? "#4ade80" : "#8a8a8e",
          }}
          onPointerDown={(e) => props.onPortPointerDown("in", e)}
          onPointerMove={props.onPortPointerMove}
          onPointerUp={props.onPortPointerUp}
          onPointerCancel={props.onPortPointerUp}>＋</button>
        <button type="button" aria-label={`连线出口 ${node.title}，拖到另一节点连线`}
          title="拖到另一节点连线"
          className="absolute -right-[13px] top-1/2 z-20 shadow-lg grid h-[26px] min-h-0 w-[26px] -translate-y-1/2 touch-none place-items-center rounded-full border bg-[#1e1e20] text-[15px] leading-none"
          style={{
            borderColor: props.linkHover ? "#4ade80" : props.connectFrom === node.id ? "#4ade80" : "#4a4a4d",
            color: props.linkHover || props.connectFrom === node.id ? "#4ade80" : "#8a8a8e",
          }}
          onPointerDown={(e) => props.onPortPointerDown("out", e)}
          onPointerMove={props.onPortPointerMove}
          onPointerUp={props.onPortPointerUp}
          onPointerCancel={props.onPortPointerUp}>＋</button>

      </div>

      {panel && (props.drawerPanel ? createPortal(panel, document.body) : panel)}
    </article>
  );
}

type LibraryCategory = "outfit" | "background" | "pose";
type LibraryItem = ApiResponse<typeof api, "getLibrary">["items"][number];
const LIBRARY_TABS: Array<{ value: LibraryCategory; label: string }> = [
  { value: "outfit", label: "穿搭库" },
  { value: "background", label: "背景库" },
  { value: "pose", label: "姿势库" },
];

/** 上传进资源库时在浏览器里压一张 420px 缩略图，原图原样入库。 */
async function makeLibraryThumb(file: File): Promise<string> {
  try {
    const bmp = await createImageBitmap(file);
    const scale = Math.min(1, 420 / Math.max(bmp.width, bmp.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bmp.width * scale));
    canvas.height = Math.max(1, Math.round(bmp.height * scale));
    const g = canvas.getContext("2d");
    if (!g) return "";
    g.drawImage(bmp, 0, 0, canvas.width, canvas.height);
    bmp.close();
    return canvas.toDataURL("image/jpeg", 0.82).split(",")[1] ?? "";
  } catch {
    return "";
  }
}

function LibraryPicker(props: {
  canvasId: number;
  nodeId?: number;
  center: { x: number; y: number };
  onClose: () => void;
  onDone: (msg: string) => void;
  onError: (msg: string) => void;
}) {
  const queryClient = useQueryClient();
  const [category, setCategory] = useState<LibraryCategory>("outfit");
  const [query, setQuery] = useState("");
  const [uploading, setUploading] = useState("");
  const [editing, setEditing] = useState<LibraryItem | null>(null);
  const [editCategory, setEditCategory] = useState<LibraryCategory>("outfit");
  const [editCode, setEditCode] = useState("");
  const [editTitle, setEditTitle] = useState("");
  const [editDesc, setEditDesc] = useState("");
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);
  const [preview, setPreview] = useState<LibraryItem | null>(null);
  const [libMsg, setLibMsg] = useState("");
  // 上传弹窗：先选目标库，再点击选择 / 拖入 / 粘贴图片，确认后批量上传。
  const [uploadOpen, setUploadOpen] = useState(false);
  const [uploadCategory, setUploadCategory] = useState<LibraryCategory>("outfit");
  const [pendingFiles, setPendingFiles] = useState<Array<{ id: number; file: File; url: string }>>([]);
  const [dragOver, setDragOver] = useState(false);
  const [uploadError, setUploadError] = useState("");
  const pendingIdRef = useRef(0);
  const uploadRef = useRef<HTMLInputElement>(null);
  const library = useQuery({
    queryKey: ["library", category, query],
    queryFn: () => api.getLibrary({ category, query }),
  });
  const refreshLibrary = () => queryClient.invalidateQueries({ queryKey: ["library"] });
  const selectM = useMutation({
    mutationFn: (item: LibraryItem) =>
      api.selectLibraryItem({
        canvasId: props.canvasId, nodeId: props.nodeId, libraryItemId: item.id,
        x: props.center.x, y: props.center.y,
      }).then(() => item),
    onSuccess: (item) => props.onDone(`已选入图片节点：${item.code} ${item.title}`),
    onError: (e: unknown) => setLibMsg(e instanceof Error ? e.message : "选图失败"),
  });
  const updateM = useMutation({
    mutationFn: () => api.updateLibraryItem({
      id: editing?.id ?? 0, category: editCategory, code: editCode.trim(),
      title: editTitle.trim(), description: editDesc,
    }),
    onSuccess: () => {
      setEditing(null);
      refreshLibrary();
      setLibMsg("资源库条目已保存");
    },
    onError: (e: unknown) => setLibMsg(e instanceof Error ? e.message : "保存失败"),
  });
  const deleteM = useMutation({
    mutationFn: (item: LibraryItem) => api.deleteLibraryItem({ id: item.id }).then(() => item),
    onSuccess: (item) => {
      setConfirmDeleteId(null);
      if (editing?.id === item.id) setEditing(null);
      refreshLibrary();
      setLibMsg(`已从资源库删除：${item.code} ${item.title}（已选入节点的图片保留）`);
    },
    onError: (e: unknown) => setLibMsg(e instanceof Error ? e.message : "删除失败"),
  });
  const counts = library.data?.counts;
  const items = library.data?.items ?? [];
  const tabLabel = LIBRARY_TABS.find((t) => t.value === category)?.label ?? "资源库";
  const previewIndex = preview ? items.findIndex((i) => i.id === preview.id) : -1;
  const stepPreview = (delta: number) => {
    if (!items.length || previewIndex < 0) return;
    const next = items[(previewIndex + delta + items.length) % items.length];
    if (next) setPreview(next);
  };
  useEffect(() => {
    if (!preview) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setPreview(null);
      else if (e.key === "ArrowLeft") stepPreview(-1);
      else if (e.key === "ArrowRight") stepPreview(1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const addPendingFiles = (files: FileList | File[]) => {
    const list = Array.from(files).filter((f) => f.type.startsWith("image/"));
    if (!list.length) { setUploadError("没拿到图片，只支持图片文件"); return; }
    setUploadError("");
    setPendingFiles((prev) => [
      ...prev,
      ...list.map((file) => ({ id: ++pendingIdRef.current, file, url: URL.createObjectURL(file) })),
    ]);
  };

  const openUpload = (files?: FileList | File[]) => {
    setUploadCategory(category);
    setUploadError("");
    setDragOver(false);
    setUploadOpen(true);
    if (files?.length) addPendingFiles(files);
  };

  const closeUpload = () => {
    if (uploading) return;
    pendingFiles.forEach((p) => URL.revokeObjectURL(p.url));
    setPendingFiles([]);
    setUploadError("");
    setDragOver(false);
    setUploadOpen(false);
  };

  const removePending = (id: number) => {
    setPendingFiles((prev) => {
      prev.filter((p) => p.id === id).forEach((p) => URL.revokeObjectURL(p.url));
      return prev.filter((p) => p.id !== id);
    });
  };

  // 上传弹窗打开时：Ctrl+V / 长按粘贴图片直接进待上传列表，Esc 关闭。
  useEffect(() => {
    if (!uploadOpen) return;
    const onPaste = (e: ClipboardEvent) => {
      const files = Array.from(e.clipboardData?.files ?? []).filter((f) => f.type.startsWith("image/"));
      if (!files.length) return;
      e.preventDefault();
      addPendingFiles(files);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") closeUpload(); };
    window.addEventListener("paste", onPaste);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("paste", onPaste);
      window.removeEventListener("keydown", onKey);
    };
  });

  const pasteFromClipboard = async () => {
    try {
      if (!navigator.clipboard?.read) throw new Error("unsupported");
      const entries = await navigator.clipboard.read();
      const files: File[] = [];
      for (const entry of entries) {
        const type = entry.types.find((t) => t.startsWith("image/"));
        if (!type) continue;
        const blob = await entry.getType(type);
        files.push(new File([blob], `粘贴图片.${type.split("/")[1] ?? "png"}`, { type }));
      }
      if (!files.length) { setUploadError("剪贴板里没有图片，先复制一张图再粘贴"); return; }
      addPendingFiles(files);
    } catch {
      setUploadError("读不到剪贴板图片，试试直接按 Ctrl+V 粘贴，或点击上方区域选择图片");
    }
  };

  const submitUpload = async () => {
    if (!pendingFiles.length || uploading) return;
    const target = uploadCategory;
    const targetLabel = LIBRARY_TABS.find((t) => t.value === target)?.label ?? "资源库";
    const queue = [...pendingFiles];
    let done = 0;
    const failed: string[] = [];
    const succeeded = new Set<number>();
    for (const pending of queue) {
      const { file } = pending;
      setUploading(`上传到${targetLabel} ${done + failed.length + 1}/${queue.length}：${file.name || "粘贴图片"}`);
      try {
        const { dataBase64, mimeType } = await fileToBase64(file);
        const thumbDataBase64 = await makeLibraryThumb(file);
        const baseName = file.name.replace(/\.[^.]+$/, "").trim();
        await api.uploadLibraryItem({
          category: target, code: "",
          title: (!baseName || baseName.toLowerCase() === "image" ? "粘贴图片" : baseName).slice(0, 80),
          description: "", dataBase64, mimeType, thumbDataBase64,
        });
        done += 1;
        succeeded.add(pending.id);
      } catch (e) {
        failed.push(`${file.name || "粘贴图片"}（${e instanceof Error ? e.message : "上传失败"}）`);
      }
    }
    setUploading("");
    refreshLibrary();
    if (done > 0) { setCategory(target); setQuery(""); }
    setPendingFiles((prev) => {
      prev.filter((p) => succeeded.has(p.id)).forEach((p) => URL.revokeObjectURL(p.url));
      return prev.filter((p) => !succeeded.has(p.id));
    });
    if (failed.length) {
      setUploadError(`已上传 ${done} 张到${targetLabel}，失败 ${failed.length} 张留在列表里可重试：${failed.join("；")}`);
    } else {
      setUploadOpen(false);
      setLibMsg(`已上传 ${done} 张到${targetLabel}，点卡片即可选入节点，点图片右下角小眼睛看大图，点铅笔可改编号/名称/描述`);
    }
  };

  const startEdit = (item: LibraryItem) => {
    setEditing(item);
    setEditCategory(item.category);
    setEditCode(item.code);
    setEditTitle(item.title);
    setEditDesc(item.description);
    setConfirmDeleteId(null);
  };

  return (
    <div className="fixed inset-0 z-[90] flex items-end bg-black/70 sm:items-center sm:justify-center" role="dialog" aria-label="画布内置资源库">
      <div className="flex max-h-[92dvh] w-full flex-col rounded-t-2xl border border-[#333335] bg-[#1e1e20] pb-safe sm:max-w-3xl sm:rounded-2xl"
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => { e.preventDefault(); if (!uploadOpen) openUpload(e.dataTransfer.files); }}>
        <div className="flex items-center justify-between gap-2 px-4 pb-2 pt-4">
          <h2 className="font-medium">资源库</h2>
          <div className="flex gap-1.5">
            <button type="button" aria-label="打开上传图片弹窗" disabled={!!uploading}
              className="flex items-center gap-1 rounded-full bg-white px-3.5 py-1.5 text-sm font-medium text-black disabled:opacity-50"
              onClick={() => openUpload()}>
              <Icon name="upload" size={14} />{uploading ? "上传中…" : "上传图片"}
            </button>
            <button type="button" aria-label="关闭资源库" className="rounded-full border border-[#4a4a4d] px-3 py-1.5 text-sm text-neutral-200" onClick={props.onClose}>关闭</button>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-1.5 px-4 pb-3">
          {LIBRARY_TABS.map((t) => (
            <button key={t.value} type="button" aria-label={`查看${t.label}`}
              aria-pressed={category === t.value}
              className={`rounded-full px-3.5 py-1.5 text-sm ${category === t.value ? "bg-white font-medium text-black" : "border border-[#4a4a4d] text-neutral-300"}`}
              onClick={() => { setCategory(t.value); setEditing(null); setConfirmDeleteId(null); }}>
              {t.label}{counts ? ` ${counts[t.value]}` : ""}
            </button>
          ))}
          <input {...FIELDS.getLibrary.query} aria-label="搜索资源库" value={query} placeholder="搜编号 / 名称 / 描述，如 JK、石墙、坐"
            className="node-input min-w-44 flex-1 rounded-full border border-[#3a3a3c] bg-[#262628] px-3.5 py-1.5 text-sm outline-none focus:border-neutral-500"
            onChange={(e) => setQuery(e.target.value)} />
        </div>
        {libMsg && (
          <p role="status" className="mx-4 mb-3 flex items-start justify-between gap-2 rounded-xl border border-[#3a3a3c] bg-[#262628] px-3 py-2 text-sm text-neutral-300">
            <span>{libMsg}</span>
            <button type="button" aria-label="关闭资源库提示" className="shrink-0 text-neutral-500 hover:text-white" onClick={() => setLibMsg("")}>✕</button>
          </p>
        )}
        {editing && (
          <div className="mx-4 mb-3 rounded-xl border border-[#3a3a3c] bg-[#262628] p-3">
            <p className="mb-2 text-sm font-medium">编辑 {editing.code} {editing.title}</p>
            <div className="flex flex-wrap gap-2">
              <select aria-label="条目分类" value={editCategory}
                className="rounded-lg border border-[#3a3a3c] bg-[#1e1e20] px-2.5 py-1.5 text-sm"
                onChange={(e) => setEditCategory(e.target.value as LibraryCategory)}>
                {LIBRARY_TABS.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
              </select>
              <input {...FIELDS.updateLibraryItem.code} aria-label="条目编号" value={editCode} placeholder="编号"
                className="node-input w-28 rounded-lg border border-[#3a3a3c] bg-[#1e1e20] px-2.5 py-1.5 text-sm outline-none"
                onChange={(e) => setEditCode(e.target.value)} />
              <input {...FIELDS.updateLibraryItem.title} aria-label="条目名称" value={editTitle} placeholder="名称"
                className="node-input min-w-36 flex-1 rounded-lg border border-[#3a3a3c] bg-[#1e1e20] px-2.5 py-1.5 text-sm outline-none"
                onChange={(e) => setEditTitle(e.target.value)} />
            </div>
            <textarea {...FIELDS.updateLibraryItem.description} aria-label="条目描述" value={editDesc} rows={3}
              placeholder="描述（款式逐件 / 场景物件 / 姿势要点，执行时会带给 Muse）"
              className="node-area mt-2 w-full rounded-lg border border-[#3a3a3c] bg-[#1e1e20] px-2.5 py-1.5 text-sm outline-none"
              onChange={(e) => setEditDesc(e.target.value)} />
            <div className="mt-2 flex gap-1.5">
              <button type="button" aria-label="保存条目修改" disabled={updateM.isPending}
                className="rounded-full bg-white px-3.5 py-1.5 text-sm font-medium text-black disabled:opacity-50"
                onClick={() => {
                  if (!editCode.trim() || !editTitle.trim()) { setLibMsg("编号和名称不能为空"); return; }
                  updateM.mutate();
                }}>
                {updateM.isPending ? "保存中…" : "保存"}
              </button>
              <button type="button" aria-label="取消编辑条目"
                className="rounded-full border border-[#4a4a4d] px-3 py-1.5 text-sm text-neutral-200"
                onClick={() => setEditing(null)}>取消</button>
            </div>
          </div>
        )}
        <div className="min-h-40 flex-1 overflow-y-auto px-4 pb-4">
          {library.isPending && <p className="py-10 text-center text-sm text-neutral-500">资源库加载中…</p>}
          {library.error && (
            <p className="py-10 text-center text-sm text-red-300">
              资源库加载失败：{library.error instanceof Error ? library.error.message : "请重试"}
            </p>
          )}
          {!library.isPending && !library.error && items.length === 0 && (
            <div className="py-10 text-center">
              <p className="mb-3 text-sm text-neutral-500">
                {query ? "这个分类下没搜到，换个关键词试试。" : `${tabLabel}还是空的，点上传图片，或把图片拖到这里。`}
              </p>
              {!query && (
                <button type="button" aria-label="打开上传图片弹窗" disabled={!!uploading}
                  className="rounded-full bg-white px-4 py-2 text-sm font-medium text-black disabled:opacity-50"
                  onClick={() => openUpload()}>
                  上传图片
                </button>
              )}
            </div>
          )}
          {/* 所有卡片等高：图片固定比例 + 标题一行省略 + 描述固定两行省略。
              点卡片 = 选入节点；图片右下角小眼睛 = 看大图；底部只留编辑/删除小图标。 */}
          <div className="grid auto-rows-fr grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-4">
            {items.map((item) => (
              <div key={item.id} role="button" tabIndex={0}
                aria-label={`选择${LIBRARY_TABS.find((t) => t.value === item.category)?.label} ${item.code} ${item.title} 选入节点`}
                aria-disabled={selectM.isPending}
                title="点击卡片选入节点"
                className="flex h-full cursor-pointer flex-col overflow-hidden rounded-xl border border-[#333335] bg-[#262628] outline-none transition-colors hover:border-neutral-500 focus-visible:border-neutral-400"
                onClick={() => { if (!selectM.isPending) selectM.mutate(item); }}
                onKeyDown={(e) => {
                  if ((e.key === "Enter" || e.key === " ") && e.target === e.currentTarget) {
                    e.preventDefault();
                    if (!selectM.isPending) selectM.mutate(item);
                  }
                }}>
                <div className="relative shrink-0">
                  {item.thumbUrl
                    ? <img src={item.thumbUrl} alt={`${item.code} ${item.title}`} loading="lazy" draggable={false} className="aspect-[3/4] w-full object-cover" />
                    : <span className="flex aspect-[3/4] w-full items-center justify-center text-sm text-neutral-500">无缩略图</span>}
                  {item.uploaded && (
                    <span className="absolute left-1.5 top-1.5 rounded-full bg-black/65 px-2 py-0.5 text-[11px] text-neutral-200">新上传</span>
                  )}
                  <button type="button" aria-label={`查看大图 ${item.code} ${item.title}`} title="查看大图"
                    className="absolute bottom-1.5 right-1.5 grid h-8 w-8 place-items-center rounded-full bg-black/65 text-neutral-100 hover:bg-black/85"
                    onClick={(e) => { e.stopPropagation(); setPreview(item); }}>
                    <Icon name="eye" size={16} />
                  </button>
                </div>
                <div className="px-2.5 pb-2 pt-2">
                  <p className="h-5 truncate text-sm font-medium leading-5 text-neutral-100" title={`${item.code} ${item.title}`}>
                    {item.code} {item.title}
                  </p>
                  <p className="mt-0.5 line-clamp-2 h-8 text-xs leading-4 text-neutral-500" title={item.description || undefined}>
                    {item.description || (item.uploaded ? "画布内上传" : "暂无描述")}
                  </p>
                </div>
                <div className="mt-auto flex items-center gap-0.5 border-t border-[#333335] px-1.5 py-1.5">
                  {confirmDeleteId === item.id ? (
                    <>
                      <button type="button" aria-label={`确认删除资源库条目 ${item.code} ${item.title}`} disabled={deleteM.isPending}
                        className="h-8 flex-1 rounded-full bg-red-600 text-[13px] font-medium text-white disabled:opacity-50"
                        onClick={(e) => { e.stopPropagation(); deleteM.mutate(item); }}>
                        {deleteM.isPending ? "删除中…" : "确认删除"}
                      </button>
                      <button type="button" aria-label="取消删除"
                        className="h-8 rounded-full border border-[#4a4a4d] px-2.5 text-[13px] text-neutral-200"
                        onClick={(e) => { e.stopPropagation(); setConfirmDeleteId(null); }}>
                        取消
                      </button>
                    </>
                  ) : (
                    <>
                      <span className="mr-auto pl-1 text-xs text-neutral-600">点卡片选入</span>
                      <button type="button" aria-label={`编辑资源库条目 ${item.code} ${item.title}`} title="编辑编号/名称/描述"
                        className="grid h-8 w-8 shrink-0 place-items-center rounded-full text-neutral-300 hover:bg-white/8 hover:text-white"
                        onClick={(e) => { e.stopPropagation(); startEdit(item); }}>
                        <Icon name="edit" size={14} />
                      </button>
                      <button type="button" aria-label={`删除资源库条目 ${item.code} ${item.title}`} title="删除条目"
                        className="grid h-8 w-8 shrink-0 place-items-center rounded-full text-neutral-300 hover:bg-white/8 hover:text-white"
                        onClick={(e) => { e.stopPropagation(); setConfirmDeleteId(item.id); }}>
                        <Icon name="trash" size={14} />
                      </button>
                    </>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
      {uploadOpen && (
        <div className="fixed inset-0 z-[100] flex items-end bg-black/70 sm:items-center sm:justify-center" role="dialog" aria-label="上传图片到资源库"
          onClick={closeUpload}>
          <div className="max-h-[92dvh] w-full overflow-y-auto rounded-t-2xl border border-[#333335] bg-[#1e1e20] p-4 pb-safe sm:max-w-lg sm:rounded-2xl"
            onClick={(e) => e.stopPropagation()}
            onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
            onDragLeave={() => setDragOver(false)}
            onDrop={(e) => { e.preventDefault(); e.stopPropagation(); setDragOver(false); addPendingFiles(e.dataTransfer.files); }}>
            <div className="flex items-center justify-between gap-2">
              <h3 className="font-medium">上传图片到资源库</h3>
              <button type="button" aria-label="关闭上传弹窗" disabled={!!uploading}
                className="grid h-9 w-9 shrink-0 place-items-center rounded-full border border-[#4a4a4d] text-neutral-200 hover:bg-white/8 disabled:opacity-50"
                onClick={closeUpload}>
                <Icon name="close" size={16} />
              </button>
            </div>
            <p className="mt-1 text-sm text-neutral-500">先选上传到哪个库，再添加图片：点击选择、拖入，或直接粘贴。</p>
            <div className="mt-3 flex flex-wrap gap-1.5" role="group" aria-label="选择上传到哪个库">
              {LIBRARY_TABS.map((t) => (
                <button key={t.value} type="button" aria-label={`上传到${t.label}`}
                  aria-pressed={uploadCategory === t.value} disabled={!!uploading}
                  className={`rounded-full px-3.5 py-1.5 text-sm disabled:opacity-50 ${uploadCategory === t.value ? "bg-white font-medium text-black" : "border border-[#4a4a4d] text-neutral-300"}`}
                  onClick={() => setUploadCategory(t.value)}>
                  {t.label}{counts ? ` ${counts[t.value]}` : ""}
                </button>
              ))}
            </div>
            <div role="button" tabIndex={0} aria-label="点击选择图片，或拖入、粘贴图片"
              className={`mt-3 flex cursor-pointer flex-col items-center justify-center gap-1.5 rounded-2xl border border-dashed px-4 py-8 text-center outline-none transition-colors ${dragOver ? "border-white bg-white/8" : "border-[#4a4a4d] bg-[#262628] hover:border-neutral-400"}`}
              onClick={() => { if (!uploading) uploadRef.current?.click(); }}
              onKeyDown={(e) => {
                if ((e.key === "Enter" || e.key === " ") && !uploading) { e.preventDefault(); uploadRef.current?.click(); }
              }}>
              <span className="grid h-11 w-11 place-items-center rounded-full bg-white/8 text-neutral-200">
                <Icon name="upload" size={20} />
              </span>
              <span className="text-sm font-medium text-neutral-100">{dragOver ? "松手放下图片" : "点击选择图片"}</span>
              <span className="text-xs leading-5 text-neutral-500">或把图片拖到这里，或复制图片后按 Ctrl+V 粘贴<br />可多选，一次上传多张</span>
            </div>
            <input ref={uploadRef} type="file" accept="image/*" multiple aria-label="选择要上传的图片" className="hidden"
              onChange={(e) => { if (e.target.files) addPendingFiles(e.target.files); e.target.value = ""; }} />
            <button type="button" aria-label="粘贴剪贴板里的图片" disabled={!!uploading}
              className="mt-2.5 w-full rounded-full border border-[#4a4a4d] px-3.5 py-2 text-sm text-neutral-200 hover:bg-white/8 disabled:opacity-50"
              onClick={() => void pasteFromClipboard()}>
              粘贴剪贴板图片
            </button>
            {pendingFiles.length > 0 && (
              <div className="mt-3">
                <p className="mb-2 text-sm text-neutral-400">待上传 {pendingFiles.length} 张 → {LIBRARY_TABS.find((t) => t.value === uploadCategory)?.label}</p>
                <div className="grid grid-cols-4 gap-2 sm:grid-cols-5">
                  {pendingFiles.map((pending) => (
                    <div key={pending.id} className="relative overflow-hidden rounded-lg border border-[#333335] bg-[#262628]">
                      <img src={pending.url} alt={pending.file.name || "待上传图片"} className="aspect-[3/4] w-full object-cover" />
                      <button type="button" aria-label={`移除待上传图片 ${pending.file.name || "粘贴图片"}`} disabled={!!uploading}
                        className="absolute right-1 top-1 grid h-6 w-6 place-items-center rounded-full bg-black/70 text-neutral-100 hover:bg-black/90 disabled:opacity-50"
                        onClick={() => removePending(pending.id)}>
                        <Icon name="close" size={12} />
                      </button>
                      <p className="truncate px-1.5 py-1 text-[11px] leading-4 text-neutral-500" title={pending.file.name}>
                        {pending.file.name || "粘贴图片"}
                      </p>
                    </div>
                  ))}
                </div>
              </div>
            )}
            {uploadError && <p role="alert" className="mt-3 text-sm leading-5 text-red-300">{uploadError}</p>}
            {uploading && <p role="status" className="mt-3 text-sm text-neutral-400">{uploading}</p>}
            <div className="mt-4 flex gap-1.5">
              <button type="button" aria-label="取消上传" disabled={!!uploading}
                className="rounded-full border border-[#4a4a4d] px-4 py-2 text-sm text-neutral-200 disabled:opacity-50"
                onClick={closeUpload}>
                取消
              </button>
              <button type="button"
                aria-label={`确认上传 ${pendingFiles.length} 张图片到${LIBRARY_TABS.find((t) => t.value === uploadCategory)?.label}`}
                disabled={!pendingFiles.length || !!uploading}
                className="flex-1 rounded-full bg-white px-4 py-2 text-sm font-medium text-black disabled:opacity-40"
                onClick={() => void submitUpload()}>
                {uploading ? "上传中…" : pendingFiles.length
                  ? `上传 ${pendingFiles.length} 张到${LIBRARY_TABS.find((t) => t.value === uploadCategory)?.label}`
                  : "先添加图片"}
              </button>
            </div>
          </div>
        </div>
      )}
      {preview && (
        <div className="fixed inset-0 z-[110] bg-black/95" role="dialog"
          aria-label={`查看大图 ${preview.code} ${preview.title}`}
          onClick={() => setPreview(null)}>
          <div className="mx-auto flex h-full w-full max-w-3xl flex-col px-4 pb-safe pt-4"
            onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between gap-2">
              <p className="min-w-0 truncate font-medium">
                {preview.code} {preview.title}
                {previewIndex >= 0 && (
                  <span className="ml-2 text-sm font-normal text-neutral-500">{previewIndex + 1} / {items.length}</span>
                )}
              </p>
              <button type="button" aria-label="关闭大图"
                className="grid h-9 w-9 shrink-0 place-items-center rounded-full border border-[#4a4a4d] text-neutral-200 hover:bg-white/8"
                onClick={() => setPreview(null)}>
                <Icon name="close" size={16} />
              </button>
            </div>
            <div className="flex min-h-0 flex-1 items-center justify-center py-3">
              {preview.originalUrl ?? preview.thumbUrl
                ? <img src={preview.originalUrl ?? preview.thumbUrl ?? undefined}
                    alt={`${preview.code} ${preview.title}`}
                    className="max-h-full max-w-full rounded-xl object-contain" />
                : <p className="text-sm text-neutral-500">这条还没有图片</p>}
            </div>
            {preview.description && (
              <p className="max-h-28 overflow-y-auto whitespace-pre-wrap text-sm leading-5 text-neutral-400">
                {preview.description}
              </p>
            )}
            <div className="flex items-center gap-2 py-3">
              <button type="button" aria-label="上一张大图" disabled={items.length < 2}
                className="flex h-10 items-center gap-0.5 rounded-full border border-[#4a4a4d] px-3 text-sm text-neutral-200 disabled:opacity-40"
                onClick={() => stepPreview(-1)}>
                <Icon name="chevronLeft" size={15} />上一张
              </button>
              <button type="button" disabled={selectM.isPending}
                aria-label={`选择 ${preview.code} ${preview.title} 选入节点`}
                className="h-10 flex-1 rounded-full bg-white text-sm font-medium text-black disabled:opacity-50"
                onClick={() => selectM.mutate(preview)}>
                {selectM.isPending ? "选入中…" : "选入节点"}
              </button>
              <button type="button" aria-label="下一张大图" disabled={items.length < 2}
                className="flex h-10 items-center gap-0.5 rounded-full border border-[#4a4a4d] px-3 text-sm text-neutral-200 disabled:opacity-40"
                onClick={() => stepPreview(1)}>
                下一张<Icon name="chevronRight" size={15} />
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
