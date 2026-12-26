import { useEffect, useRef, useState, type PointerEvent as RPointerEvent, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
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
const NODE_ORDER: NodeType[] = ["text", "image", "image_gen", "video", "skill", "result"];
// 技能下拉选项：在这里加上你自己的技能（value 是技能名，如
// "my-skill"），节点上选好后执行时按该技能的规范跑。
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

/* ---------- 线性图标（即梦式细线条） ---------- */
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

/** 取图片并转成 PNG（剪贴板对 image/png 支持最广，jpeg/webp 常被拒）。 */
async function fetchImageAsPng(url: string): Promise<Blob> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`fetch image failed: ${res.status}`);
  const blob = await res.blob();
  if (blob.type === "image/png") return blob;
  const bitmap = await createImageBitmap(blob);
  try {
    const canvas = document.createElement("canvas");
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const ctx2d = canvas.getContext("2d");
    if (!ctx2d) throw new Error("no 2d context");
    ctx2d.drawImage(bitmap, 0, 0);
    return await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("toBlob failed"))), "image/png");
    });
  } finally {
    bitmap.close();
  }
}

// 图片结果的 PNG 预取缓存：节点渲染时就 fetch blob 转好 PNG，点复制时
// 剪贴板写入不被取图/转码拖过用户手势激活窗口（拖过会被浏览器拒绝、
// 旧版就降级成自动下载，点了复制却开始下载）。
const pngBlobCache = new Map<string, Promise<Blob>>();
function fetchImageAsPngCached(url: string): Promise<Blob> {
  let cached = pngBlobCache.get(url);
  if (!cached) {
    cached = fetchImageAsPng(url);
    pngBlobCache.set(url, cached);
    cached.catch(() => pngBlobCache.delete(url));
  }
  return cached;
}

/** 旧式选图复制兜底：选中已加载的 <img> 走 execCommand，部分 iframe
 *  里异步剪贴板被权限策略拦时这条还能把图片本身复制出去。 */
async function legacyCopyImage(url: string): Promise<boolean> {
  const holder = document.createElement("div");
  holder.contentEditable = "true";
  holder.style.position = "fixed";
  holder.style.left = "-9999px";
  holder.style.top = "0";
  const img = document.createElement("img");
  img.src = url;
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

/** 复制图片本身到剪贴板（fetch blob 转 PNG，ClipboardItem 写
 *  image/png）。只复制、绝不自动下载；全失败返回 false 由按钮提示。 */
async function copyImageToClipboard(url: string): Promise<boolean> {
  if (navigator.clipboard?.write && typeof ClipboardItem !== "undefined") {
    try {
      // Promise<Blob> 形式保住用户手势激活（Safari 要求），取图/转码
      // 走预取缓存、点击时通常已就绪。
      await navigator.clipboard.write([
        new ClipboardItem({ "image/png": fetchImageAsPngCached(url) }),
      ]);
      return true;
    } catch {
      // 个别浏览器不接受 Promise 形式，再试先取好 Blob 再写。
    }
    try {
      const blob = await fetchImageAsPngCached(url);
      await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
      return true;
    } catch {
      // 异步剪贴板被拦时走旧式选图复制。
    }
  }
  return legacyCopyImage(url);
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
 * 结果节点专属复制按钮：与删除按钮同排同风格（底部操作行，删除左边）。
 * 文本结果复制全文；图片结果真复制图片本身到剪贴板，失败只提示、
 * 不自动下载；视频尝试复制文件，失败降级下载并提示。
 */
function CopyButton({ label, titleText, onCopy }: {
  label: string; titleText: string; onCopy: () => Promise<CopyOutcome>;
}) {
  const [state, setState] = useState<"idle" | CopyOutcome>("idle");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  const feedback = state === "copied" ? "已复制"
    : state === "downloaded" ? "复制不支持，已改为下载"
    : state === "failed" ? "复制失败，请点下载按钮" : "";
  return (
    <button type="button" aria-label={label}
      title={feedback || titleText}
      className={`relative flex h-8 min-h-0 w-8 shrink-0 items-center justify-center rounded-full transition-colors ${
        state === "copied" || state === "downloaded"
          ? "bg-green-500/20 text-green-300"
          : state === "failed"
            ? "bg-red-500/20 text-red-300"
            : "text-neutral-500 hover:bg-white/8 hover:text-neutral-200"
      }`}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => {
        e.stopPropagation();
        void onCopy()
          .then((outcome) => setState(outcome))
          .catch(() => setState("failed"))
          .finally(() => {
            if (timer.current) clearTimeout(timer.current);
            timer.current = setTimeout(() => setState("idle"), 2200);
          });
      }}>
      <Icon name={state === "copied" || state === "downloaded" ? "check" : "copy"} size={16} />
      {feedback && (
        <span aria-live="polite"
          className={`pointer-events-none absolute -top-8 right-0 z-40 whitespace-nowrap rounded-md border px-2 py-1 text-xs ${
            state === "failed"
              ? "border-red-500/40 bg-[#2c1a1a] text-red-200"
              : "border-green-500/40 bg-[#16241a] text-green-200"
          }`}>
          {feedback}
        </span>
      )}
    </button>
  );
}

const CANVAS_STORAGE_KEY = "wu-xian-hua-bu:canvasId";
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
  // this, a reload during execution landed back on the first canvas.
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
  const [selectedEdgeId, setSelectedEdgeId] = useState<number | null>(null);
  // 节点层级：按最近选中顺序排，选中的节点升到最上层，取消选中后也保持在上面，
  // 不再被后建/后渲染的节点压住。zIndex = 在此列表中的位置 + 1（未选过为 0，按渲染顺序）。
  const [zOrder, setZOrder] = useState<number[]>([]);
  const selectNode = (id: number) => {
    setSelectedId(id);
    setZOrder((prev) => (prev[prev.length - 1] === id ? prev : [...prev.filter((x) => x !== id), id]));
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
  const [view, setView] = useState<{ x: number; y: number; scale: number } | null>(null);
  const [fitNonce, setFitNonce] = useState(0);
  const [posOverride, setPosOverride] = useState<Record<number, { x: number; y: number }>>({});
  const containerRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const importFileRef = useRef<HTMLInputElement>(null);
  const uploadTarget = useRef<{ nodeId?: number; x?: number; y?: number }>({});
  const viewSaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const pinchDist = useRef(0);

  const currentCanvas = data?.canvases.find((c) => c.id === data.canvasId);
  const lastFitNonce = useRef(0);
  useEffect(() => {
    if (!currentCanvas || view || !data) return;
    const rect = containerRef.current?.getBoundingClientRect();
    const viewW = rect?.width || window.innerWidth;
    const viewH = rect?.height || window.innerHeight;
    const saved = { x: currentCanvas.viewportX, y: currentCanvas.viewportY, scale: currentCanvas.viewportScale || 1 };
    if (data.nodes.length === 0) { setView({ x: 72, y: 64, scale: 1 }); return; }
    const minX = Math.min(...data.nodes.map((n) => n.x));
    const minY = Math.min(...data.nodes.map((n) => n.y));
    const maxX = Math.max(...data.nodes.map((n) => n.x + nodeW(n)));
    const maxY = Math.max(...data.nodes.map((n) => n.y + (n.mediaUrl ? 620 : 460)));
    const fitScale = Math.min(1, (viewW - 110) / Math.max(1, maxX - minX), (viewH - 110) / Math.max(1, maxY - minY));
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
        y = Math.min(Math.max(y, viewH - 20 - estMaxY * saved.scale), 20 - minY * saved.scale);
      }
      setView({ x, y, scale: saved.scale });
      return;
    }
    const scale = Math.max(0.05, fitScale);
    setView({ scale, x: 76 - minX * scale, y: 58 - minY * scale });
    // `view` is a dep so setView(null) (switch/reopen same canvas) re-fits
    // instead of leaving the canvas stuck on the loading screen.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentCanvas?.id, data?.nodes.length, fitNonce, view]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { setCtxMenu(null); setProjectMenu(false); setConnectFrom(null); setSelectedEdgeId(null); }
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
      setNotice(r.status === "failed" ? "派任务失败，看右下角任务里的原因" : `任务 #${r.taskId} 已交给 Muse 执行，结果会自动回填到结果节点`);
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
    onSuccess: (r) => { setCanvasId(r.id); setView({ x: 72, y: 64, scale: 1 }); setProjectMenu(false); invalidate(); },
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
      setCanvasId(r.id); setView(null); setProjectMenu(false); invalidate();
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
    onSuccess: () => { setCanvasId(undefined); setView(null); setProjectMenu(false); invalidate(); setNotice("画布已删除"); },
    onError: (e: unknown) => setNotice(e instanceof Error ? e.message : "删除失败"),
  });

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Delete" && e.key !== "Backspace") return;
      const t = e.target as HTMLElement | null;
      if (t?.closest("input,textarea,select,[contenteditable='true']")) return;
      if (selectedEdgeId !== null) {
        e.preventDefault();
        deleteEdgeM.mutate(selectedEdgeId);
        setSelectedEdgeId(null);
      } else if (selectedId !== null) {
        e.preventDefault();
        deleteNodeM.mutate(selectedId);
        setSelectedId(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedEdgeId, selectedId]);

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

  /* --- 平移 / 双指缩放（空白处） --- */
  const onBgPointerDown = (e: RPointerEvent) => {
    if ((e.target as HTMLElement).closest("[data-node]")) return;
    if (e.pointerType === "mouse" && e.button !== 0) return;
    setCtxMenu(null);
    setSelectedId(null);
    setSelectedEdgeId(null);
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()];
      if (a && b) pinchDist.current = Math.hypot(a.x - b.x, a.y - b.y);
    }
  };
  const onBgPointerMove = (e: RPointerEvent) => {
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
  const onBgPointerUp = (e: RPointerEvent) => { pointers.current.delete(e.pointerId); };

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
    const sx = clientX - rect.left; const sy = clientY - rect.top;
    setCtxMenu({
      sx: Math.min(sx, Math.max(8, rect.width - 228)),
      sy: Math.min(sy, Math.max(8, rect.height - 392)),
      wx: (sx - view.x) / view.scale,
      wy: (sy - view.y) / view.scale,
    });
  };

  return (
    <div className="relative h-dvh overflow-hidden bg-[#0a0a0a] text-neutral-100">
      {state.error && (
        <div role="alert" className="absolute left-1/2 top-3 z-50 flex -translate-x-1/2 items-center gap-3 rounded-full border border-neutral-700 bg-neutral-900/95 py-1.5 pl-4 pr-1.5 text-sm shadow-lg">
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
          zoomBy(e.deltaY < 0 ? 1.08 : 0.92);
        }}
        onContextMenu={(e) => {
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
              const x1 = a.x + nodeW(a); const y1 = a.y + PORT_Y;
              const x2 = b.x; const y2 = b.y + PORT_Y;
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
                    onPointerDown={(e) => { e.stopPropagation(); setSelectedEdgeId(edge.id); setSelectedId(null); }}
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
              const y1 = a.y + PORT_Y;
              const hover = dragLink.hoverId !== null ? nodeById.get(dragLink.hoverId) : undefined;
              const x2 = hover ? (dragLink.dir === "out" ? hover.x : hover.x + nodeW(hover)) : dragLink.x;
              const y2 = hover ? hover.y + PORT_Y : dragLink.y;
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
            const mx = (a.x + nodeW(a) + b.x) / 2; const my = (a.y + b.y) / 2 + PORT_Y;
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
              selected={selectedId === node.id}
              zIndex={nodeZ(node.id)}
              linkHover={dragLink?.hoverId === node.id}
              connectFrom={connectFrom}
              executing={submitM.isPending}
              onSelect={() => selectNode(node.id)}
              onMove={(x, y) => setPosOverride((p) => ({ ...p, [node.id]: { x, y } }))}
              onMoveEnd={(x, y) => {
                api.moveNodes({ positions: [{ id: node.id, x, y }] })
                  .then(() => invalidate())
                  .catch(() => setNotice("位置保存失败"));
              }}
              onSave={(title, description, content, skill) => saveNodeM.mutate({
                id: node.id, canvasId: node.canvasId, type: node.type, title, description, content, skill,
                x: node.x, y: node.y, width: node.width,
              })}
              onDelete={() => deleteNodeM.mutate(node.id)}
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
              空画布。点左侧工具栏添加节点，或右击空白处选择添加；左侧「资源库」可上传穿搭/背景/姿势图并选图进节点，拖动节点两侧 ＋ 连线，点「执行」后 Muse 把结果回填到结果节点。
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
      </div>

      {/* 左上角：项目名 + 状态 */}
      <div className="absolute left-0 top-0 z-30 pt-safe">
        <div className="flex items-center gap-4 px-3.5 py-2.5 text-sm sm:px-4">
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
                    onClick={() => {
                      setCanvasId(c.id); setView(null); setProjectMenu(false);
                      api.openCanvas({ canvasId: c.id }).catch(() => {});
                    }}>
                    <span className="truncate">{c.name}</span>
                    {c.id === data.canvasId && <span className="text-xs text-neutral-500">当前</span>}
                  </button>
                ))}
                <div className="mx-3 my-1.5 h-px bg-[#3a3a3c]" />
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
                  onClick={() => createCanvasM.mutate(`画布 ${data.canvases.length + 1}`)}>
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
        <div className="absolute left-1/2 top-12 z-30 w-max max-w-[92vw] -translate-x-1/2 pt-safe">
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
                title="从第一个节点开始全部重跑（含已完成的节点，旧结果跑到时才覆盖；跑到视频前仍停下等判预览）"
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

      <p className="pointer-events-none absolute bottom-4 left-1/2 z-20 hidden -translate-x-1/2 whitespace-nowrap text-[11px] text-neutral-600 lg:block">
        右击空白处添加节点 · 拖动两侧 ＋ 连线 · 输入 @ 引用上游产出物 · 左下角按顺序运行整条工作流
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

      {libraryTarget && (
        <LibraryPicker
          canvasId={data.canvasId}
          nodeId={libraryTarget.nodeId}
          center={libraryTarget.x !== undefined && libraryTarget.y !== undefined
            ? { x: libraryTarget.x, y: libraryTarget.y } : centerWorld()}
          onClose={() => setLibraryTarget(null)}
          onDone={(msg) => { setLibraryTarget(null); invalidate(); setNotice(msg); }}
          onError={(msg) => setNotice(msg)}
        />
      )}

      {selectedTask && (
        <div className="fixed inset-0 z-50 flex items-end bg-black/70 sm:items-center sm:justify-center" role="dialog" aria-label={`任务 ${selectedTask.id} 详情`}>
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
        </div>
      )}
    </div>
  );
}

function NodeCard(props: {
  node: NodeT;
  scale: number;
  selected: boolean;
  zIndex: number;
  linkHover: boolean;
  connectFrom: number | null;
  executing: boolean;
  onSelect: () => void;
  onMove: (x: number, y: number) => void;
  onMoveEnd: (x: number, y: number) => void;
  onSave: (title: string, description: string, content: string, skill: string) => void;
  onDelete: () => void;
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
  const [title, setTitle] = useState(node.title);
  const [description, setDescription] = useState(node.description);
  const [content, setContent] = useState(node.content);
  const [skill, setSkill] = useState(node.skill);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [refPicker, setRefPicker] = useState<{ query: string; start: number; cursor: number; index: number } | null>(null);
  const [addRefOpen, setAddRefOpen] = useState(false);
  const [spliceOpen, setSpliceOpen] = useState(false);
  const [spliceText, setSpliceText] = useState("");
  const contentRef = useRef<HTMLTextAreaElement>(null);
  const drag = useRef<{ startX: number; startY: number; nodeX: number; nodeY: number; moved: boolean } | null>(null);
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
  const executable = (node.type === "image_gen" || node.type === "video" || node.type === "skill" || node.type === "text") &&
    !(node.title === "生图提示词" && node.description.includes("固定生图提示词"));
  const dirty = title !== node.title || description !== node.description ||
    content !== node.content || skill !== node.skill;
  const save = () => { if (dirty && title.trim()) props.onSave(title.trim(), description, content, skill); };
  // 复制只留结果节点一个按钮，避免执行/文本节点底部挤压：
  // 图片结果真复制图片本身到剪贴板（失败只提示、不自动下载），
  // 视频尝试复制文件（不支持降级下载），纯文本复制全文。
  const isImageResult = node.type === "result" && !!node.mediaUrl && !!node.mediaMime?.startsWith("image/");
  const isVideoResult = node.type === "result" && !!node.mediaUrl && !!node.mediaMime?.startsWith("video/");
  const resultCopyVisible = node.type === "result" && (!!node.mediaUrl || !!node.resultText);
  const [mediaFailedUrl, setMediaFailedUrl] = useState<string | null>(null);
  const mediaFailed = !!node.mediaUrl && mediaFailedUrl === node.mediaUrl;
  const [mediaRetry, setMediaRetry] = useState(0);
  const mediaSrc = node.mediaUrl
    ? (mediaRetry ? `${node.mediaUrl}${node.mediaUrl.includes("?") ? "&" : "?"}retry=${mediaRetry}` : node.mediaUrl)
    : null;
  // 图片结果先把 PNG 取好缓存，点复制时直接写剪贴板、不拖过手势窗口。
  useEffect(() => {
    if (isImageResult && node.mediaUrl) {
      void fetchImageAsPngCached(node.mediaUrl).catch(() => undefined);
    }
  }, [isImageResult, node.mediaUrl]);
  const copyResult = async (): Promise<CopyOutcome> => {
    if (node.mediaUrl && isImageResult) {
      return (await copyImageToClipboard(node.mediaUrl)) ? "copied" : "failed";
    }
    if (node.mediaUrl && (isVideoResult || node.mediaMime)) {
      if (await copyFileToClipboard(node.mediaUrl, node.mediaMime ?? "")) return "copied";
      const ext = (node.mediaMime ?? "").split("/")[1]?.split(";")[0] || "bin";
      downloadMedia(node.mediaUrl, `${node.title.replace(/[\\/:*?"<>|]/g, "_") || "结果"}.${ext}`);
      return "downloaded";
    }
    return (await copyTextToClipboard(node.resultText)) ? "copied" : "failed";
  };

  /* --- 即梦式 @ 引用上游产出物 --- */
  const referencedNames = new Set(
    [...content.matchAll(/@\[([^\]]{1,80})\]/g)].map((m) => (m[1] ?? "").trim()),
  );
  const upstreamIds = new Set(props.upstream.map((u) => u.id));
  const refCandidates = [
    ...props.upstream,
    ...props.allNodes.filter((n) => n.id !== node.id && !upstreamIds.has(n.id)),
  ].filter((n) => !refPicker || n.title.toLowerCase().includes(refPicker.query.toLowerCase()));
  const toggleRef = (name: string) => {
    const token = `@[${name}]`;
    if (content.includes(token)) {
      setContent(content.replace(`${token} `, "").replace(token, ""));
    } else {
      setContent(content.trim() ? `${content.trimEnd()} ${token} ` : `${token} `);
    }
  };
  const pickCandidate = (n: NodeT) => {
    if (!upstreamIds.has(n.id)) props.onConnectFrom(n.id);
    const token = `@[${n.title}]`;
    if (refPicker) {
      setContent(`${content.slice(0, refPicker.start)}${token} ${content.slice(refPicker.cursor)}`);
    } else if (!content.includes(token)) {
      setContent(content.trim() ? `${content.trimEnd()} ${token} ` : `${token} `);
    }
    setRefPicker(null);
    setAddRefOpen(false);
    contentRef.current?.focus();
  };
  const onContentChange = (e: { target: HTMLTextAreaElement }) => {
    const value = e.target.value;
    setContent(value);
    const cursor = e.target.selectionStart ?? value.length;
    const match = /@([^\s@\[\]]*)$/.exec(value.slice(0, cursor));
    if (match) {
      setRefPicker({ query: match[1] ?? "", start: cursor - match[0].length, cursor, index: 0 });
    } else {
      setRefPicker(null);
    }
  };
  const onContentKeyDown = (e: { key: string; preventDefault: () => void }) => {
    if (!refPicker || refCandidates.length === 0) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setRefPicker({ ...refPicker, index: Math.min(refPicker.index + 1, Math.min(refCandidates.length, 8) - 1) });
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setRefPicker({ ...refPicker, index: Math.max(refPicker.index - 1, 0) });
    } else if (e.key === "Enter") {
      const picked = refCandidates[refPicker.index];
      if (picked) { e.preventDefault(); pickCandidate(picked); }
    } else if (e.key === "Escape") {
      setRefPicker(null);
    }
  };
  /* --- 拼接预览：自动收集上游文本段按连线顺序拼接 --- */
  const spliceUpstream = props.upstream.filter((u) => u.type === "text");
  const producedSplice = spliceUpstream.filter((u) => u.resultText.trim());
  const collectedSplice = producedSplice
    .map((u) => `【${u.title}】\n${u.resultText.trim()}`)
    .join("\n\n");

  const dragHandlers = {
    onPointerDown: (e: RPointerEvent) => {
      if ((e.target as HTMLElement).closest("input,textarea,select,button,a")) return;
      props.onSelect();
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
      drag.current = { startX: e.clientX, startY: e.clientY, nodeX: node.x, nodeY: node.y, moved: false };
    },
    onPointerMove: (e: RPointerEvent) => {
      const d = drag.current;
      if (!d) return;
      const dx = (e.clientX - d.startX) / props.scale;
      const dy = (e.clientY - d.startY) / props.scale;
      if (Math.abs(dx) + Math.abs(dy) > 2) d.moved = true;
      props.onMove(d.nodeX + dx, d.nodeY + dy);
    },
    onPointerUp: (e: RPointerEvent) => {
      const d = drag.current;
      drag.current = null;
      if (d?.moved) {
        props.onMoveEnd(
          d.nodeX + (e.clientX - d.startX) / props.scale,
          d.nodeY + (e.clientY - d.startY) / props.scale,
        );
      }
    },
  };

  return (
    <article
      data-node="true"
      aria-label={`${meta.label}节点 ${node.title}`}
      className="absolute"
      style={{ left: node.x, top: node.y, width: nodeW(node), zIndex: props.zIndex }}
      onPointerDown={props.onSelect}
      onFocus={props.onSelect}
    >
      {/* 卡片上方外侧小字节点名（拖拽把手） */}
      <div className="flex cursor-grab touch-none items-center gap-1.5 px-1 pb-1.5 text-[13px] text-neutral-400 active:cursor-grabbing"
        {...dragHandlers}>
        <Icon name={node.type} size={14} />
        <span className="truncate">{title || meta.label}</span>
        {(node.status === "running" || node.status === "pending" || node.status === "failed") && (
          <span className="ml-auto flex shrink-0 items-center gap-1 text-xs" style={{ color: status.color }}>
            <span className={`h-1.5 w-1.5 rounded-full ${node.status !== "failed" ? "pulse-dot" : ""}`} style={{ background: status.color }} />
            {status.label}
          </span>
        )}
      </div>

      <div
        className="relative rounded-[18px] border bg-[#1e1e20] p-4 shadow-2xl"
        style={{
          borderColor: props.linkHover ? "#4ade80"
            : node.status === "running" || node.status === "pending" ? "#3b82f6"
            : props.connectFrom === node.id ? "#3b82f6"
            : props.selected ? "#5c5c60" : "#333335",
        }}
      >
        {/* 两侧圆形 ＋ 连接点：拖出连线到另一节点松开完成，也可点选 */}
        <button type="button" aria-label={`连线入口 ${node.title}，拖到另一节点连线`}
          title="拖到另一节点连线"
          className="absolute -left-[13px] z-10 grid h-[26px] min-h-0 w-[26px] -translate-y-1/2 touch-none place-items-center rounded-full border bg-[#1e1e20] text-[15px] leading-none"
          style={{
            top: PORT_Y - 30,
            borderColor: props.linkHover ? "#4ade80" : props.connectFrom !== null && props.connectFrom !== node.id ? "#4ade80" : "#4a4a4d",
            color: props.linkHover || (props.connectFrom !== null && props.connectFrom !== node.id) ? "#4ade80" : "#8a8a8e",
          }}
          onPointerDown={(e) => props.onPortPointerDown("in", e)}
          onPointerMove={props.onPortPointerMove}
          onPointerUp={props.onPortPointerUp}
          onPointerCancel={props.onPortPointerUp}>＋</button>
        <button type="button" aria-label={`连线出口 ${node.title}，拖到另一节点连线`}
          title="拖到另一节点连线"
          className="absolute -right-[13px] z-10 grid h-[26px] min-h-0 w-[26px] -translate-y-1/2 touch-none place-items-center rounded-full border bg-[#1e1e20] text-[15px] leading-none"
          style={{
            top: PORT_Y - 30,
            borderColor: props.linkHover ? "#4ade80" : props.connectFrom === node.id ? "#4ade80" : "#4a4a4d",
            color: props.linkHover || props.connectFrom === node.id ? "#4ade80" : "#8a8a8e",
          }}
          onPointerDown={(e) => props.onPortPointerDown("out", e)}
          onPointerMove={props.onPortPointerMove}
          onPointerUp={props.onPortPointerUp}
          onPointerCancel={props.onPortPointerUp}>＋</button>

        {/* @名称 + 描述 */}
        <div className="touch-none" {...dragHandlers}>
          <div className="flex items-center gap-1">
            <span className="text-[15px] text-neutral-500">@</span>
            <input {...FIELDS.saveNode.title} aria-label={`节点名称 ${node.title}`} value={title}
              placeholder="节点名称"
              className="node-input min-w-0 flex-1 bg-transparent py-0.5 text-[15px] font-medium text-neutral-100 outline-none"
              onChange={(e) => setTitle(e.target.value)} onBlur={save} />
            <span className="shrink-0 text-neutral-600"><Icon name="edit" size={14} /></span>
          </div>
          <textarea {...FIELDS.saveNode.description} aria-label={`节点描述 ${node.title}`} value={description} rows={description.length > 26 ? 2 : 1}
            placeholder="添加描述…"
            className="node-area w-full resize-none bg-transparent py-0.5 text-sm leading-5 text-neutral-400 outline-none"
            onChange={(e) => setDescription(e.target.value)} onBlur={save} />
        </div>
        {node.sourceKind && (
          <p className="truncate pb-1 text-xs text-neutral-500" title={node.sourceRef}>
            {SOURCE_META[node.sourceKind] ?? node.sourceKind}
            {node.sourceRef ? ` · ${node.sourceRef.split("｜")[0]}` : ""}
          </p>
        )}
        {node.type === "skill" && (
          <select aria-label="选择技能" value={skill}
            className="mb-2 w-full rounded-lg border border-[#3a3a3c] bg-[#262628] px-2.5 py-1.5 text-sm text-neutral-200 outline-none"
            onChange={(e) => { setSkill(e.target.value); props.onSave(title.trim() || node.title, description, content, e.target.value); }}>
            {SKILLS.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
            {!SKILLS.some((s) => s.value === skill) && skill && <option value={skill}>{skill}</option>}
          </select>
        )}

        {executable && (
          <div className="pb-2.5">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-xs text-neutral-500">上游产出物</span>
              {props.upstream.map((u) => {
                const active = referencedNames.has(u.title);
                return (
                  <span key={u.id}
                    className={`flex items-center gap-1 rounded-full border py-1 pl-1 pr-1.5 text-xs ${active ? "border-blue-500/70 bg-blue-500/15 text-blue-100" : "border-[#3a3a3c] bg-[#262628] text-neutral-300"}`}>
                    <button type="button" aria-pressed={active}
                      aria-label={`${active ? "取消引用" : "引用"}上游节点 ${u.title}`}
                      title={active ? "已在提示词中引用，点击取消" : "点击在提示词中引用这个产出物"}
                      className="flex min-h-0 items-center gap-1.5" onClick={() => toggleRef(u.title)}>
                      {u.mediaUrl && u.mediaMime?.startsWith("image/")
                        ? <img src={u.mediaUrl} alt="" className="h-5 w-5 rounded-full object-cover" />
                        : <span className="grid h-5 w-5 place-items-center rounded-full bg-white/10 text-neutral-400"><Icon name={u.type} size={12} /></span>}
                      <span className="max-w-28 truncate">@{u.title}</span>
                    </button>
                    {active && (
                      <button type="button" aria-label={`移除引用 ${u.title}`}
                        className="grid h-4 min-h-0 w-4 place-items-center rounded-full text-neutral-400 hover:text-white"
                        onClick={() => toggleRef(u.title)}>×</button>
                    )}
                  </span>
                );
              })}
              <button type="button" aria-expanded={addRefOpen} aria-label={`添加引用到 ${node.title}`}
                className="flex min-h-0 items-center gap-1 rounded-full border border-dashed border-[#4a4a4d] px-2.5 py-1 text-xs text-neutral-300 hover:bg-white/10"
                onClick={() => setAddRefOpen((v) => !v)}>＋ 引用</button>
            </div>
            {props.upstream.length === 0 && !addRefOpen && (
              <p className="pt-1 text-xs text-neutral-600">暂无上游：连线后产出物会出现在这里，或点「＋ 引用」选定节点；提示词里输入 @ 也可引用。</p>
            )}
            {addRefOpen && (
              <div data-scroll-area="true" className="mt-1.5 max-h-48 overflow-y-auto rounded-xl border border-[#3a3a3c] bg-[#262628] py-1"
                role="listbox" aria-label="选择要引用的节点">
                {props.allNodes.filter((n) => n.id !== node.id).map((n) => (
                  <button key={n.id} type="button" role="option" aria-selected={referencedNames.has(n.title)}
                    aria-label={`引用节点 ${n.title}${upstreamIds.has(n.id) ? "" : "，将自动连线"}`}
                    className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm text-neutral-200 hover:bg-white/10"
                    onClick={() => pickCandidate(n)}>
                    {n.mediaUrl && n.mediaMime?.startsWith("image/")
                      ? <img src={n.mediaUrl} alt="" className="h-6 w-6 rounded object-cover" />
                      : <span className="text-neutral-500"><Icon name={n.type} size={15} /></span>}
                    <span className="min-w-0 flex-1 truncate">@{n.title}</span>
                    <span className="shrink-0 text-xs text-neutral-500">
                      {TYPE_META[n.type].label}{upstreamIds.has(n.id) ? "" : " · 自动连线"}
                    </span>
                  </button>
                ))}
                {props.allNodes.length <= 1 && (
                  <p className="px-3 py-2 text-sm text-neutral-500">画布上还没有其他节点可引用。</p>
                )}
              </div>
            )}
          </div>
        )}

        {/* 中央大面积预览区 */}
        <div className="flex min-h-[212px] flex-col overflow-hidden rounded-xl bg-[#262628]">
          {node.mediaUrl && mediaSrc && !mediaFailed ? (
            node.mediaMime?.startsWith("video/")
              ? <video key={mediaSrc} src={mediaSrc} controls className="max-h-[440px] min-h-[212px] w-full flex-1 object-contain"
                  onError={() => setMediaFailedUrl(node.mediaUrl)} />
              : <img key={mediaSrc} src={mediaSrc} alt={`${node.title} 的图片`} className="max-h-[440px] min-h-[212px] w-full flex-1 object-cover"
                  onError={() => {
                    // 回填刚完成时图片可能还没就绪，先自动重试两次再报错。
                    if (mediaRetry < 2) {
                      setTimeout(() => setMediaRetry((n) => n + 1), 1200);
                    } else {
                      setMediaFailedUrl(node.mediaUrl);
                    }
                  }} />
          ) : node.mediaUrl && mediaFailed ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-2 px-4 py-8 text-center">
              <p className="text-sm text-red-300">图片已回填但加载失败，点重新加载或下载试试，或重新执行上游生成节点。</p>
              <div className="flex gap-1.5">
                <button type="button" aria-label={`重新加载 ${node.title} 的图片`}
                  className="rounded-lg bg-white px-3 py-1.5 text-sm font-medium text-black"
                  onClick={() => { setMediaFailedUrl(null); setMediaRetry((n) => n + 1); }}>重新加载</button>
                <a href={node.mediaUrl} download aria-label={`下载 ${node.title} 的图片`}
                  className="rounded-lg border border-[#4a4a4d] px-3 py-1.5 text-sm text-neutral-200">下载图片</a>
              </div>
              {node.resultText && (
                <pre data-scroll-area="true" className="max-h-40 w-full overflow-y-auto whitespace-pre-wrap break-words text-left text-sm leading-6 text-neutral-200">{node.resultText}</pre>
              )}
            </div>
          ) : node.type === "image" ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-1 py-8">
              <span className="mb-2 text-neutral-600"><Icon name="image" size={26} /></span>
              <button type="button" aria-label={`上传图片到 ${node.title}`}
                className="rounded-lg px-3 py-1.5 text-sm text-neutral-300 hover:bg-white/8 hover:text-white" onClick={props.onUpload}>
                上传图片
              </button>
              <button type="button" aria-label={`从资源库选择图片到 ${node.title}`}
                className="rounded-lg px-3 py-1.5 text-sm text-neutral-300 hover:bg-white/8 hover:text-white" onClick={props.onLibrary}>
                从资源库选择（穿搭 / 背景 / 姿势）
              </button>
            </div>
          ) : node.type === "result" ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-2.5 px-4 py-8 text-center">
              <span className="text-neutral-600"><Icon name={node.status === "running" || node.status === "pending" ? "video" : "result"} size={26} /></span>
              <p className="text-sm text-neutral-500">
                {node.status === "running" || node.status === "pending"
                  ? "Muse 执行中，结果会回填到这里…"
                  : node.resultText ? "" : "执行上游节点后，结果回填到这里"}
              </p>
              {node.resultText && (
                <pre data-scroll-area="true" className="max-h-64 w-full overflow-y-auto whitespace-pre-wrap break-words text-left text-sm leading-6 text-neutral-200">{node.resultText}</pre>
              )}
            </div>
          ) : (
            <div className="relative flex min-h-[212px] flex-1 flex-col">
              <textarea ref={contentRef} {...FIELDS.saveNode.content} aria-label={`节点内容 ${node.title}`} value={content}
                placeholder={meta.placeholder}
                className="node-area min-h-[212px] w-full flex-1 resize-y bg-transparent px-3.5 py-3.5 text-sm leading-6 text-neutral-100 outline-none"
                onChange={onContentChange} onKeyDown={onContentKeyDown}
                onBlur={() => { setTimeout(() => setRefPicker(null), 150); save(); }} />
              {refPicker && (
                <div data-scroll-area="true" className="max-h-48 shrink-0 overflow-y-auto border-t border-[#3a3a3c] bg-[#1e1e20] py-1"
                  role="listbox" aria-label="引用上游节点">
                  <p className="px-3 pb-1 pt-1.5 text-xs text-neutral-500">引用上游产出物（↑↓ 选择，Enter 插入）</p>
                  {refCandidates.slice(0, 8).map((n, i) => (
                    <button key={n.id} type="button" role="option" aria-selected={i === refPicker.index}
                      aria-label={`引用节点 ${n.title}${upstreamIds.has(n.id) ? "" : "，将自动连线"}`}
                      className={`flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm text-neutral-200 ${i === refPicker.index ? "bg-white/10" : "hover:bg-white/10"}`}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => pickCandidate(n)}>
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
                    <p className="px-3 py-2 text-sm text-neutral-500">没有匹配的节点，先连线或点上方「＋ 引用」选定。</p>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
        {spliceUpstream.length >= 2 && (
          <div className="pt-2.5">
            <button type="button" aria-expanded={spliceOpen} aria-label={`拼接预览 ${node.title}`}
              className="flex w-full items-center gap-2 rounded-xl border border-[#3a3a3c] bg-[#262628] px-3 py-2 text-left text-sm text-neutral-200 hover:bg-white/10"
              onClick={() => {
                if (!spliceOpen) { setSpliceText(collectedSplice); }
                setSpliceOpen((v) => !v);
              }}>
              <span className="min-w-0 flex-1 truncate">
                拼接预览 · 已产出 {producedSplice.length}/{spliceUpstream.length} 段 · 共 {collectedSplice.length} 字
              </span>
              <span className="shrink-0 text-xs text-neutral-500">{spliceOpen ? "收起" : "展开"}</span>
            </button>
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
                  <button type="button" aria-label={`把拼接文本填入节点内容 ${node.title}`}
                    className="rounded-full bg-white px-3 py-1.5 text-sm font-medium text-black"
                    onClick={() => {
                      setContent(spliceText);
                      props.onSave(title.trim() || node.title, description, spliceText, skill);
                    }}>填入节点内容</button>
                </div>
              </div>
            )}
          </div>
        )}
        {node.resultText && node.type !== "result" && (
          <pre data-scroll-area="true" className="mt-2 max-h-48 overflow-y-auto whitespace-pre-wrap break-words rounded-xl bg-[#262628] px-3 py-2.5 text-sm leading-6 text-neutral-200">{node.resultText}</pre>
        )}

        {/* 底部操作 */}
        <div className="flex items-center gap-1.5 pt-3">
          <span className="flex items-center gap-1.5 text-xs" style={{ color: status.color }}>
            <span className={`h-1.5 w-1.5 rounded-full ${node.status === "running" || node.status === "pending" ? "pulse-dot" : ""}`}
              style={{ background: status.color }} />
            {status.label}
          </span>
          <span className="flex-1" />
          {dirty && (
            <button type="button" aria-label={`保存节点 ${node.title}`}
              className="rounded-full border border-[#4a4a4d] px-3 py-1.5 text-sm text-neutral-200 hover:bg-white/8" onClick={save}>保存</button>
          )}
          {node.type === "image" && node.mediaUrl && (
            <>
              <button type="button" aria-label={`上传图片到 ${node.title}`}
                className="rounded-full border border-[#4a4a4d] px-3 py-1.5 text-sm text-neutral-200 hover:bg-white/8" onClick={props.onUpload}>换图</button>
              <button type="button" aria-label={`从资源库选择图片到 ${node.title}`}
                className="rounded-full border border-[#4a4a4d] px-3 py-1.5 text-sm text-neutral-200 hover:bg-white/8" onClick={props.onLibrary}>资源库</button>
            </>
          )}
          {node.mediaUrl && (
            <a href={node.mediaUrl} download aria-label={`下载 ${node.title} 的结果`}
              className="grid h-8 w-8 place-items-center rounded-full text-neutral-400 hover:bg-white/8 hover:text-white">
              <Icon name="download" size={16} />
            </a>
          )}
          {/* 复制只在结果节点：底部、删除按钮左边，与删除同排同风格 */}
          {resultCopyVisible && (
            <CopyButton
              label={isImageResult ? `复制图片 ${node.title}` : isVideoResult ? `复制视频 ${node.title}` : `复制结果全文 ${node.title}`}
              titleText={isImageResult ? "复制图片" : isVideoResult ? "复制视频（不支持时下载）" : "复制结果全文"}
              onCopy={copyResult} />
          )}
          {confirmDelete ? (
            <>
              <button type="button" aria-label={`确认删除节点 ${node.title}`}
                className="rounded-full bg-red-600 px-3 py-1.5 text-sm text-white" onClick={props.onDelete}>确认删除</button>
              <button type="button" aria-label="取消删除"
                className="rounded-full px-2 py-1.5 text-sm text-neutral-400" onClick={() => setConfirmDelete(false)}>取消</button>
            </>
          ) : (
            <button type="button" aria-label={`删除节点 ${node.title}`} title="删除节点"
              className="grid h-8 w-8 place-items-center rounded-full text-neutral-500 hover:bg-white/8 hover:text-neutral-200"
              onClick={() => setConfirmDelete(true)}>
              <Icon name="trash" size={16} />
            </button>
          )}
          {executable && (
            <button type="button" aria-label={`执行节点 ${node.title}`} disabled={props.executing || node.status === "running"}
              className="flex items-center gap-1.5 rounded-full bg-white px-4 py-1.5 text-sm font-medium text-black disabled:opacity-40"
              onClick={() => { save(); props.onExecute(); }}>
              <Icon name="play" size={13} />
              {node.status === "running" ? "执行中" : "执行"}
            </button>
          )}
        </div>
      </div>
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
    onError: (e: unknown) => props.onError(e instanceof Error ? e.message : "选图失败"),
  });
  const updateM = useMutation({
    mutationFn: () => api.updateLibraryItem({
      id: editing?.id ?? 0, category: editCategory, code: editCode.trim(),
      title: editTitle.trim(), description: editDesc,
    }),
    onSuccess: () => {
      setEditing(null);
      refreshLibrary();
      props.onError("资源库条目已保存");
    },
    onError: (e: unknown) => props.onError(e instanceof Error ? e.message : "保存失败"),
  });
  const deleteM = useMutation({
    mutationFn: (item: LibraryItem) => api.deleteLibraryItem({ id: item.id }).then(() => item),
    onSuccess: (item) => {
      setConfirmDeleteId(null);
      if (editing?.id === item.id) setEditing(null);
      refreshLibrary();
      props.onError(`已从资源库删除：${item.code} ${item.title}（已选入节点的图片保留）`);
    },
    onError: (e: unknown) => props.onError(e instanceof Error ? e.message : "删除失败"),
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

  const uploadFiles = async (files: FileList | File[]) => {
    const list = Array.from(files).filter((f) => f.type.startsWith("image/"));
    if (!list.length) { props.onError("没选到图片文件"); return; }
    let done = 0;
    const failed: string[] = [];
    for (const file of list) {
      setUploading(`上传到${tabLabel} ${done + 1}/${list.length}：${file.name}`);
      try {
        const { dataBase64, mimeType } = await fileToBase64(file);
        const thumbDataBase64 = await makeLibraryThumb(file);
        await api.uploadLibraryItem({
          category, code: "",
          title: (file.name.replace(/\.[^.]+$/, "") || "未命名").slice(0, 80),
          description: "", dataBase64, mimeType, thumbDataBase64,
        });
        done += 1;
      } catch (e) {
        failed.push(`${file.name}（${e instanceof Error ? e.message : "上传失败"}）`);
      }
    }
    setUploading("");
    refreshLibrary();
    props.onError(failed.length
      ? `已上传 ${done} 张到${tabLabel}，失败 ${failed.length} 张：${failed.join("；")}`
      : `已上传 ${done} 张到${tabLabel}，点图片看大图，点卡片下方「选入」进节点，点铅笔可改编号/名称/描述`);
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
    <div className="fixed inset-0 z-50 flex items-end bg-black/70 sm:items-center sm:justify-center" role="dialog" aria-label="画布内置资源库">
      <div className="flex max-h-[92dvh] w-full flex-col rounded-t-2xl border border-[#333335] bg-[#1e1e20] pb-safe sm:max-w-3xl sm:rounded-2xl"
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => { e.preventDefault(); void uploadFiles(e.dataTransfer.files); }}>
        <div className="flex items-center justify-between gap-2 px-4 pb-2 pt-4">
          <h2 className="font-medium">资源库</h2>
          <div className="flex gap-1.5">
            <button type="button" aria-label={`上传图片到${tabLabel}`} disabled={!!uploading}
              className="rounded-full bg-white px-3.5 py-1.5 text-sm font-medium text-black disabled:opacity-50"
              onClick={() => uploadRef.current?.click()}>
              {uploading ? "上传中…" : `上传到${tabLabel}`}
            </button>
            <button type="button" aria-label="关闭资源库" className="rounded-full border border-[#4a4a4d] px-3 py-1.5 text-sm text-neutral-200" onClick={props.onClose}>关闭</button>
          </div>
        </div>
        <input ref={uploadRef} type="file" accept="image/*" multiple aria-label={`选择要上传到${tabLabel}的图片`} className="hidden"
          onChange={(e) => { if (e.target.files) void uploadFiles(e.target.files); e.target.value = ""; }} />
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
        {uploading && <p role="status" className="px-4 pb-2 text-sm text-neutral-400">{uploading}</p>}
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
                  if (!editCode.trim() || !editTitle.trim()) { props.onError("编号和名称不能为空"); return; }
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
                {query ? "这个分类下没搜到，换个关键词试试。" : `${tabLabel}还是空的，上传图片进来，或把图片拖到这里。`}
              </p>
              {!query && (
                <button type="button" aria-label={`上传第一张图片到${tabLabel}`} disabled={!!uploading}
                  className="rounded-full bg-white px-4 py-2 text-sm font-medium text-black disabled:opacity-50"
                  onClick={() => uploadRef.current?.click()}>
                  上传到{tabLabel}
                </button>
              )}
            </div>
          )}
          {/* 所有卡片等高：图片固定比例 + 标题一行省略 + 描述固定两行省略 + 底部操作栏 */}
          <div className="grid auto-rows-fr grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-4">
            {items.map((item) => (
              <div key={item.id} className="flex h-full flex-col overflow-hidden rounded-xl border border-[#333335] bg-[#262628]">
                <button type="button"
                  aria-label={`查看大图 ${item.code} ${item.title}`}
                  className="relative block w-full shrink-0 text-left"
                  onClick={() => setPreview(item)}>
                  {item.thumbUrl
                    ? <img src={item.thumbUrl} alt={`${item.code} ${item.title}`} loading="lazy" className="aspect-[3/4] w-full object-cover" />
                    : <span className="flex aspect-[3/4] w-full items-center justify-center text-sm text-neutral-500">无缩略图</span>}
                  {item.uploaded && (
                    <span className="absolute left-1.5 top-1.5 rounded-full bg-black/65 px-2 py-0.5 text-[11px] text-neutral-200">新上传</span>
                  )}
                  <span className="absolute bottom-1.5 right-1.5 flex items-center gap-1 rounded-full bg-black/65 px-2 py-0.5 text-[11px] text-neutral-200">
                    <Icon name="eye" size={12} />大图
                  </span>
                </button>
                <div className="px-2.5 pb-2 pt-2">
                  <p className="h-5 truncate text-sm font-medium leading-5 text-neutral-100" title={`${item.code} ${item.title}`}>
                    {item.code} {item.title}
                  </p>
                  <p className="mt-0.5 line-clamp-2 h-8 text-xs leading-4 text-neutral-500" title={item.description || undefined}>
                    {item.description || (item.uploaded ? "画布内上传" : "暂无描述")}
                  </p>
                </div>
                <div className="mt-auto flex items-center gap-0.5 border-t border-[#333335] px-1.5 py-2">
                  {confirmDeleteId === item.id ? (
                    <>
                      <button type="button" aria-label={`确认删除资源库条目 ${item.code} ${item.title}`} disabled={deleteM.isPending}
                        className="h-8 flex-1 rounded-full bg-red-600 text-[13px] font-medium text-white disabled:opacity-50"
                        onClick={() => deleteM.mutate(item)}>
                        {deleteM.isPending ? "删除中…" : "确认删除"}
                      </button>
                      <button type="button" aria-label="取消删除"
                        className="h-8 rounded-full border border-[#4a4a4d] px-2.5 text-[13px] text-neutral-200"
                        onClick={() => setConfirmDeleteId(null)}>
                        取消
                      </button>
                    </>
                  ) : (
                    <>
                      <button type="button" disabled={selectM.isPending}
                        aria-label={`选择${LIBRARY_TABS.find((t) => t.value === item.category)?.label} ${item.code} ${item.title} 选入节点`}
                        className="h-8 min-w-0 flex-1 whitespace-nowrap rounded-full bg-white text-[13px] font-medium text-black disabled:opacity-50"
                        onClick={() => selectM.mutate(item)}>
                        选入
                      </button>
                      <button type="button" aria-label={`查看大图 ${item.code} ${item.title}`}
                        className="h-8 shrink-0 whitespace-nowrap rounded-full border border-[#4a4a4d] px-2.5 text-[13px] text-neutral-200 hover:bg-white/8"
                        onClick={() => setPreview(item)}>
                        大图
                      </button>
                      <button type="button" aria-label={`编辑资源库条目 ${item.code} ${item.title}`}
                        className="grid h-8 w-7 shrink-0 place-items-center rounded-full text-neutral-300 hover:bg-white/8 hover:text-white"
                        onClick={() => startEdit(item)}>
                        <Icon name="edit" size={14} />
                      </button>
                      <button type="button" aria-label={`删除资源库条目 ${item.code} ${item.title}`}
                        className="grid h-8 w-7 shrink-0 place-items-center rounded-full text-neutral-300 hover:bg-white/8 hover:text-white"
                        onClick={() => setConfirmDeleteId(item.id)}>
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
      {preview && (
        <div className="fixed inset-0 z-[60] bg-black/95" role="dialog"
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
