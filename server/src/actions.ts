import { defineAction, z, type ActionsModule, type Ctx } from "@hatch/space-sdk";
import { and, asc, desc, eq, inArray } from "drizzle-orm";
import * as schema from "./schema";

const nodeType = z.enum(["text", "image", "image_gen", "video", "skill", "result"]);
const statusEnum = z.enum(["idle", "pending", "running", "done", "failed"]);

const nodeOut = z.object({
  id: z.number(), canvasId: z.number(), type: nodeType, title: z.string(),
  description: z.string(), content: z.string(), skill: z.string(),
  sourceKind: z.string(), sourceRef: z.string(), libraryItemId: z.number().nullable(),
  x: z.number(), y: z.number(), width: z.number(),
  status: statusEnum, resultText: z.string(),
  mediaUrl: z.string().nullable(), mediaMime: z.string().nullable(),
  updatedAt: z.string(),
});
const taskOut = z.object({
  id: z.number(), canvasId: z.number(), nodeId: z.number(), resultNodeId: z.number().nullable(),
  kind: z.string(), status: z.enum(["pending", "running", "done", "failed"]),
  prompt: z.string(), resultText: z.string(), error: z.string(),
  mediaUrl: z.string().nullable(), mediaMime: z.string().nullable(),
  createdAt: z.string(), updatedAt: z.string(),
});

function canWrite(ctx: Ctx): boolean {
  const v = ctx.viewer;
  if (!v) return false;
  if (v.isOwner) return true;
  return "role" in v && (v.role === "use" || v.role === "edit");
}
function requireWrite(ctx: Ctx) {
  if (!canWrite(ctx)) throw new Error("当前权限只能查看，不能修改画布");
}

// Remember which canvas the user is on. A page reload (the shell reloads
// the page while a workflow executes) must land back on the canvas the
// user last opened or ran, not the first canvas ever created. getState's
// default is the most recently opened canvas. Best-effort: never fail
// the real operation.
async function markCanvasOpened(ctx: Ctx, canvasId: number) {
  try {
    await ctx.db<typeof schema>().update(schema.canvases)
      .set({ lastOpenedAt: new Date() }).where(eq(schema.canvases.id, canvasId));
  } catch { /* remembering the canvas must not break the operation */ }
}

async function mediaUrl(ctx: Ctx, key: string | null): Promise<string | null> {
  if (!key) return null;
  try { return await ctx.blobs.getUrl(key); } catch {
    // getUrl 不可用时的兜底必须与平台 blob 路由同格式：key 的
    // base64url（无填充）单段路径。直接拼原始 key（含斜杠）会
    // 404，节点图片全裂。
    const bytes = new TextEncoder().encode(key);
    let binary = "";
    for (const b of bytes) binary += String.fromCharCode(b);
    const encoded = btoa(binary)
      .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    return `./blobs/${encoded}`;
  }
}

// 节点名是工作流的引用键（下游内容里写 @[背景]）。换图绝不能改节点名，
// 否则引用立刻断掉——资源身份（编号+名称）显示在节点来源行、执行载荷
// 里另带资源库条目描述，不靠改名传递。分类别名让 @[背景] 这类引用即使
// 节点曾被改名也能按上游来源分类解析到正确资源节点。
const CATEGORY_REF_ALIASES: Record<string, string> = {
  "穿搭": "outfit", "背景": "background", "姿势": "pose",
  "穿搭参考图": "outfit", "背景参考图": "background", "姿势参考图": "pose",
};

// 「编号 资源名」标签；条目名本身就是编号时不重复（如 NPF-01）。
function libraryLabel(item: { code: string; title: string }): string {
  return item.title === item.code || item.title.startsWith(`${item.code} `)
    ? item.title : `${item.code} ${item.title}`;
}

// 修复旧版选图改名留下的断引用：下游写 @[背景]、画布上却没有这个名字的
// 节点时，若该下游的直接上游里恰有一个资源节点（分类对得上，或名字是
// 旧版自动生成的「编号 资源名」），把它的名字恢复为被引用的名字。
// 幂等，打开画布/执行前跑。
async function healBrokenResourceRefs(ctx: Ctx, canvasId: number): Promise<number> {
  const db = ctx.db<typeof schema>();
  const rows = await db.select().from(schema.nodes)
    .where(eq(schema.nodes.canvasId, canvasId));
  const edgeRows = await db.select().from(schema.edges)
    .where(eq(schema.edges.canvasId, canvasId));
  const byId = new Map(rows.map((n) => [n.id, n]));
  const referencedNames = new Set<string>();
  for (const n of rows) {
    for (const m of n.content.matchAll(/@\[([^\]]{1,80})\]/g)) {
      if (m[1]) referencedNames.add(m[1].trim());
    }
  }
  let healed = 0;
  for (const node of rows) {
    for (const m of node.content.matchAll(/@\[([^\]]{1,80})\]/g)) {
      const name = (m[1] ?? "").trim();
      if (!name || rows.some((n) => n.title === name)) continue;
      const alias = CATEGORY_REF_ALIASES[name];
      const candidates = edgeRows
        .filter((e) => e.toNodeId === node.id)
        .map((e) => byId.get(e.fromNodeId))
        .filter((up): up is (typeof rows)[number] => !!up && up.id !== node.id)
        .filter((up) => {
          if (alias && up.sourceKind === alias) return true;
          const code = (up.sourceRef.split("｜")[0] ?? "").trim();
          return !!up.libraryItemId && !!code && up.title.startsWith(`${code} `);
        });
      const unique = [...new Map(candidates.map((c) => [c.id, c])).values()];
      const target = unique.length === 1 ? unique[0] : undefined;
      // 旧名字也被别处引用时不改名（改了会断另一边），执行时靠分类别名解析。
      if (!target || referencedNames.has(target.title)) continue;
      await db.update(schema.nodes)
        .set({ title: name, updatedAt: new Date() })
        .where(eq(schema.nodes.id, target.id));
      target.title = name;
      healed += 1;
    }
  }
  return healed;
}
// 换图后下游重置：参考图换了，基于旧图产出的下游节点若还标着已完成，
// 顺序运行会跳过它们、结果还是旧图的，看着像换图没生效。把连线下游的
// 可执行节点（已完成/失败）重置待执行，保留已产出结果图片与文本、
// 跑到时覆盖；结果节点与运行中节点不动。
async function resetDownstreamAfterImageChange(
  ctx: Ctx, canvasId: number, nodeId: number,
): Promise<void> {
  const db = ctx.db<typeof schema>();
  const [nodeRows, edgeRows] = await Promise.all([
    db.select().from(schema.nodes).where(eq(schema.nodes.canvasId, canvasId)),
    db.select().from(schema.edges).where(eq(schema.edges.canvasId, canvasId)),
  ]);
  const downstream = new Set<number>();
  const queue = [nodeId];
  while (queue.length) {
    const cur = queue.pop() ?? 0;
    for (const e of edgeRows) {
      if (e.fromNodeId === cur && !downstream.has(e.toNodeId)) {
        downstream.add(e.toNodeId);
        queue.push(e.toNodeId);
      }
    }
  }
  for (const row of nodeRows) {
    if (!downstream.has(row.id)) continue;
    if (row.type === "result" || row.type === "image") continue;
    if (row.status !== "done" && row.status !== "failed") continue;
    await db.update(schema.nodes).set({
      status: "idle", updatedAt: new Date(),
    }).where(eq(schema.nodes.id, row.id));
  }
}

async function ensureSeed(ctx: Ctx) {
  const db = ctx.db<typeof schema>();
  const existing = await db.select().from(schema.canvases).limit(1);
  if (existing.length) return;
  const [canvas] = await db.insert(schema.canvases).values({ name: "我的工作流" }).returning();
  if (!canvas) return;
  const seed: Array<typeof schema.nodes.$inferInsert> = [
    { canvasId: canvas.id, type: "text", title: "提示词", description: "给下游节点的提示词输入", content: "在这里写提示词，连到生图 / 视频 / 技能节点，再点「执行」。", x: 24, y: 24 },
    { canvasId: canvas.id, type: "image_gen", title: "生图", description: "按上游提示词或参考图生成图片", content: "", x: 24, y: 300 },
    { canvasId: canvas.id, type: "skill", title: "技能", description: "调用一个 Muse 技能执行（在编辑面板里选技能，不选则按内容判断）", content: "在这里写清要技能做什么，输入 @ 可引用上游产出物。", skill: "", x: 364, y: 300 },
  ];
  const inserted = await db.insert(schema.nodes).values(seed).returning();
  const [a, b] = inserted;
  if (a && b) {
    await db.insert(schema.edges).values([
      { canvasId: canvas.id, fromNodeId: a.id, toNodeId: b.id },
    ]);
  }
}

/** Mark tasks whose agent run ended without a callback, so nothing hangs in 运行中 forever. */
async function reconcileTasks(ctx: Ctx) {
  const db = ctx.db<typeof schema>();
  const active = await db.select().from(schema.tasks)
    .where(inArray(schema.tasks.status, ["pending", "running"]));
  for (const t of active) {
    if (!t.agentTaskId) continue;
    try {
      const s = await ctx.agent.status(t.agentTaskId);
      if (s.status === "failed") {
        await failTaskRow(ctx, t.id, s.failureReason || "执行失败，未回填结果");
      } else if (s.status === "completed" && s.returnContractStatus === "unsatisfied") {
        await failTaskRow(ctx, t.id, "执行已结束但没有回填结果，可重新执行");
      } else if (s.status === "running" && t.status === "pending") {
        await db.update(schema.tasks).set({ status: "running", updatedAt: new Date() })
          .where(eq(schema.tasks.id, t.id));
      }
    } catch { /* status check is best-effort */ }
  }
}

async function failTaskRow(ctx: Ctx, taskId: number, error: string) {
  const db = ctx.db<typeof schema>();
  const [t] = await db.select().from(schema.tasks).where(eq(schema.tasks.id, taskId));
  if (!t || t.status === "done" || t.status === "failed") return;
  await db.update(schema.tasks).set({ status: "failed", error, updatedAt: new Date() })
    .where(eq(schema.tasks.id, taskId));
  await db.update(schema.nodes).set({ status: "failed", resultText: error, updatedAt: new Date() })
    .where(eq(schema.nodes.id, t.nodeId));
  // 整条工作流运行中某节点失败：停下整条，后面的节点不再执行。
  const runs = await db.select().from(schema.workflowRuns)
    .where(and(eq(schema.workflowRuns.canvasId, t.canvasId), eq(schema.workflowRuns.status, "running")));
  for (const run of runs) {
    if (run.currentNodeId === t.nodeId) {
      await db.update(schema.workflowRuns)
        .set({ status: "failed", error, updatedAt: new Date() })
        .where(eq(schema.workflowRuns.id, run.id));
    }
  }
}

function decodeBase64(b64: string): Uint8Array {
  const clean = b64.includes(",") ? b64.slice(b64.indexOf(",") + 1) : b64;
  const bin = atob(clean);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

/** Sniff the real media type from magic bytes; null when not image/video. */
function sniffMediaMime(b: Uint8Array): string | null {
  const ascii = (from: number, to: number) =>
    String.fromCharCode(...b.slice(from, to));
  if (b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return "image/png";
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.length > 12 && ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return "image/webp";
  if (b.length > 6 && (ascii(0, 6) === "GIF87a" || ascii(0, 6) === "GIF89a")) return "image/gif";
  if (b.length > 12 && ascii(4, 8) === "ftyp") {
    return ascii(8, 12).startsWith("qt") ? "video/quicktime" : "video/mp4";
  }
  if (b.length > 4 && b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return "video/webm";
  return null;
}

/**
 * Heal result backfill gaps on canvas open: a finished task that carried
 * media must show it on the generating node's own card (results live in
 * the node card now, there is no separate result card); a finished
 * image/video task that carried NO media is not a success — mark it
 * failed so it can be re-run instead of showing 已完成 with an empty card.
 */
async function healResultMedia(ctx: Ctx, canvasId: number) {
  const db = ctx.db<typeof schema>();
  const tasks = await db.select().from(schema.tasks)
    .where(eq(schema.tasks.canvasId, canvasId)).orderBy(desc(schema.tasks.id));
  const latestByNode = new Map<number, (typeof tasks)[number]>();
  for (const t of tasks) if (!latestByNode.has(t.nodeId)) latestByNode.set(t.nodeId, t);
  if (!latestByNode.size) return;
  const nodes = await db.select().from(schema.nodes)
    .where(eq(schema.nodes.canvasId, canvasId));
  const byId = new Map(nodes.map((n) => [n.id, n]));
  for (const task of latestByNode.values()) {
    if (task.status !== "done") continue;
    const genNode = byId.get(task.nodeId);
    if (!genNode) continue;
    if (task.mediaBlobKey) {
      if (!genNode.mediaBlobKey) {
        await db.update(schema.nodes).set({
          mediaBlobKey: task.mediaBlobKey, mediaMime: task.mediaMime,
          status: "done", updatedAt: new Date(),
        }).where(eq(schema.nodes.id, genNode.id));
      }
    } else if ((task.kind === "image_gen" || task.kind === "video") &&
        genNode.status === "done" && !genNode.mediaBlobKey) {
      const note = "⚠ 上次执行已结束但没有回传图片/视频文件，节点卡片是空的，已标失败——请重新执行生成节点，回填时必须带 mediaBase64 文件。";
      await db.update(schema.tasks).set({ status: "failed", error: note, updatedAt: new Date() })
        .where(eq(schema.tasks.id, task.id));
      await db.update(schema.nodes).set({
        status: "failed",
        resultText: genNode.resultText.includes("没有回传") ? genNode.resultText : `${genNode.resultText}${genNode.resultText ? "\n\n" : ""}${note}`,
        updatedAt: new Date(),
      }).where(eq(schema.nodes.id, genNode.id));
    }
  }
}

const LIBRARY_UPLOAD_PREFIX = "canvas-library://";
const isCanvasUpload = (row: { sourcePath: string }) =>
  row.sourcePath.startsWith(LIBRARY_UPLOAD_PREFIX);

/**
 * 结果只住在生成节点自己的卡片里：节点卡片只展示目前的结果，不再
 * 单独出来一个结果卡片。旧画布的结果节点打开/执行时合并回它的生成
 * 节点：产出图/文本转回生成节点（生成节点已有产出时不覆盖），下游
 * 连线改接到生成节点，下游内容里的 @[xx结果] 这类引用改写为生成
 * 节点的名字，然后删掉结果节点。没有上游生成节点的结果节点转成
 * 文本节点保留内容，不丢东西。
 * 幂等：画布上没有结果节点时不写库。
 */
async function mergeResultNodes(ctx: Ctx, canvasId: number): Promise<number> {
  const db = ctx.db<typeof schema>();
  const rows = await db.select().from(schema.nodes)
    .where(eq(schema.nodes.canvasId, canvasId));
  const resultRows = rows.filter((n) => n.type === "result");
  if (!resultRows.length) return 0;
  let edgeRows = await db.select().from(schema.edges)
    .where(eq(schema.edges.canvasId, canvasId));
  const byId = new Map(rows.map((n) => [n.id, n]));
  let changed = 0;
  for (const r of resultRows) {
    const gen = edgeRows
      .filter((e) => e.toNodeId === r.id)
      .map((e) => byId.get(e.fromNodeId))
      .find((n) => !!n && n.type !== "result" && n.id !== r.id);
    if (!gen) {
      // 独立结果节点（用户手动建的）：转文本节点，产出变内容保留。
      await db.update(schema.nodes).set({
        type: "text",
        content: r.resultText.trim() ? r.resultText : r.content,
        resultText: "",
        status: r.status === "running" || r.status === "pending" ? "idle" : r.status,
        updatedAt: new Date(),
      }).where(eq(schema.nodes.id, r.id));
      changed += 1;
      continue;
    }
    // 产出转回生成节点（已有产出不覆盖，completeTask 本就双写）。
    const patch: Partial<typeof schema.nodes.$inferInsert> = {};
    if (r.mediaBlobKey && !gen.mediaBlobKey) {
      patch.mediaBlobKey = r.mediaBlobKey;
      patch.mediaMime = r.mediaMime;
    }
    if (r.resultText.trim() && !gen.resultText.trim()) {
      patch.resultText = r.resultText;
    }
    if (gen.status === "idle" && (r.status === "done" || r.status === "failed")) {
      patch.status = r.status;
    }
    if (Object.keys(patch).length) {
      await db.update(schema.nodes).set({ ...patch, updatedAt: new Date() })
        .where(eq(schema.nodes.id, gen.id));
      Object.assign(gen, patch);
    }
    // 下游引用改指生成节点（内容里的 @[旧结果名] 与说明里的「旧结果名」）。
    for (const n of rows) {
      if (n.id === r.id) continue;
      const nextContent = n.content.split(`@[${r.title}]`).join(`@[${gen.title}]`);
      const nextDesc = n.description.split(`「${r.title}」`).join(`「${gen.title}」`);
      if (nextContent !== n.content || nextDesc !== n.description) {
        await db.update(schema.nodes).set({
          content: nextContent, description: nextDesc, updatedAt: new Date(),
        }).where(eq(schema.nodes.id, n.id));
        n.content = nextContent;
        n.description = nextDesc;
      }
    }
    // 连线：入边删掉，出边改接到生成节点（去重、不自连）。
    for (const e of edgeRows.filter((x) => x.toNodeId === r.id || x.fromNodeId === r.id)) {
      if (e.fromNodeId === r.id && e.toNodeId !== gen.id && e.toNodeId !== r.id &&
          !edgeRows.some((x) => x.fromNodeId === gen.id && x.toNodeId === e.toNodeId)) {
        const [created] = await db.insert(schema.edges).values({
          canvasId, fromNodeId: gen.id, toNodeId: e.toNodeId,
        }).returning();
        if (created) edgeRows = [...edgeRows, created];
      }
      await db.delete(schema.edges).where(eq(schema.edges.id, e.id));
      edgeRows = edgeRows.filter((x) => x.id !== e.id);
    }
    await db.update(schema.tasks).set({ resultNodeId: gen.id })
      .where(eq(schema.tasks.resultNodeId, r.id));
    await db.delete(schema.nodes).where(eq(schema.nodes.id, r.id));
    byId.delete(r.id);
    changed += 1;
  }
  if (changed) ctx.invalidateQueries();
  return changed;
}
/** Submit one executable node to Muse; shared by submitTask and workflow runs. */
async function submitNodeCore(ctx: Ctx, nodeId: number) {
    const db = ctx.db<typeof schema>();
  let [node] = await db.select().from(schema.nodes).where(eq(schema.nodes.id, nodeId));
  if (!node) throw new Error("节点不存在");
  // 旧结果卡片先合并回生成节点，引用解析与连线都按合并后的画布走。
  try {
    await mergeResultNodes(ctx, node.canvasId);
    const [fresh] = await db.select().from(schema.nodes)
      .where(eq(schema.nodes.id, nodeId));
    if (!fresh) throw new Error("这个结果卡片已合并回它的生成节点，请对生成节点点执行，结果显示在生成节点卡片上");
    node = fresh;
  } catch (e) {
    if (e instanceof Error && e.message.includes("已合并")) throw e;
    /* 合并失败不挡执行 */
  }
  if (node.type === "result" || node.type === "image") {
    throw new Error("这个节点不能执行，请对生图 / 视频 / 技能 / 文本节点点执行");
  }
  // 执行前先接回旧版选图改名断掉的 @引用（如 @[背景] 对不上已改名的资源节点）。
  try { await healBrokenResourceRefs(ctx, node.canvasId); } catch { /* 解析时还有分类别名兜底 */ }
  const allNodes = await db.select().from(schema.nodes).where(eq(schema.nodes.canvasId, node.canvasId));
  const allEdges = await db.select().from(schema.edges).where(eq(schema.edges.canvasId, node.canvasId));
  const byId = new Map(allNodes.map((n) => [n.id, n]));
  // Collect ancestors breadth-first so chained workflows carry their context.
  const upstreamIds: number[] = [];
  const seen = new Set<number>([node.id]);
  let frontier = [node.id];
  while (frontier.length) {
    const next: number[] = [];
    for (const e of allEdges) {
      if (frontier.includes(e.toNodeId) && !seen.has(e.fromNodeId)) {
        seen.add(e.fromNodeId);
        upstreamIds.unshift(e.fromNodeId);
        next.push(e.fromNodeId);
      }
    }
    frontier = next;
  }
  // @[节点名] 引用：执行时把引用展开为上游节点的实际产出——
  // 文本全文内嵌、图片给出文件定位——不再靠提示词里写「根据上游xxx」。
  const REF_RE = /@\[([^\]]{1,80})\]/g;
  const directUpstreamIds = allEdges
    .filter((e) => e.toNodeId === node.id).map((e) => e.fromNodeId);
  const resolveRef = (name: string) => {
    const candidates = allNodes.filter((n) => n.id !== node.id && n.title === name);
    const byTitle = candidates.find((n) => directUpstreamIds.includes(n.id))
      ?? candidates.find((n) => upstreamIds.includes(n.id))
      ?? candidates[0];
    if (byTitle) return byTitle;
    // 名字对不上时按分类别名兜底：@[背景] 解析到直接上游的背景库资源节点
    // （旧版选图曾把资源节点改名为「SC-5 …」，引用按名字找不到）。
    const alias = CATEGORY_REF_ALIASES[name];
    if (!alias) return undefined;
    return allNodes.find((n) => directUpstreamIds.includes(n.id) && n.sourceKind === alias)
      ?? allNodes.find((n) => upstreamIds.includes(n.id) && n.sourceKind === alias);
  };
  // 资源节点的名称/描述不再写进节点名与节点说明（保引用、保工作流指令），
  // 执行载荷里单独带上资源库条目信息，执行者照样知道选的是哪张、细节如何。
  const libraryItemIds = [...new Set(allNodes
    .map((n) => n.libraryItemId).filter((v): v is number => !!v))];
  const libraryItemById = new Map<number, typeof schema.libraryItems.$inferSelect>();
  if (libraryItemIds.length) {
    for (const item of await db.select().from(schema.libraryItems)
      .where(inArray(schema.libraryItems.id, libraryItemIds))) {
      libraryItemById.set(item.id, item);
    }
  }
  const libraryInfoOf = (n: (typeof allNodes)[number]): string => {
    const item = n.libraryItemId ? libraryItemById.get(n.libraryItemId) : undefined;
    if (!item) return "";
    const desc = item.description.trim() && item.description.trim() !== n.description.trim()
      ? `：${item.description.trim()}` : "";
    return `资源库条目 ${libraryLabel(item)}${desc}`;
  };
  const referenced = new Map<number, (typeof allNodes)[number]>();
  const unresolvedRefs: string[] = [];
  const outputTextOf = (n: (typeof allNodes)[number]) =>
    n.resultText.trim() || (n.type === "image" ? "" : n.content.trim());
  const expandRefs = (text: string, depth: number): string =>
    text.replace(REF_RE, (whole, rawName: string) => {
      const name = rawName.trim();
      const target = resolveRef(name);
      if (!target) {
        if (!unresolvedRefs.includes(name)) unresolvedRefs.push(name);
        return whole;
      }
      referenced.set(target.id, target);
      if (target.mediaBlobKey) {
        const src = target.sourceRef.trim()
          ? `｜来源 ${target.sourceKind || "自定义"} ${target.sourceRef.trim()}` : "";
        const desc = target.description.trim() ? `｜描述：${target.description.trim()}` : "";
        const lib = libraryInfoOf(target) ? `｜${libraryInfoOf(target)}` : "";
        return `【图片引用 @${target.title}${src}${lib}${desc}｜图片 blobKey：${target.mediaBlobKey}（mime ${target.mediaMime ?? "image"}；用 getState 取该节点 mediaUrl 下载，或按来源原图路径读取；生成时必须把这张图实际传入工具，不要只凭文字想象）】`;
      }
      const out = outputTextOf(target);
      if (!out) {
        return `【引用 @${target.title}：该节点尚无产出文本${target.description.trim() ? `，节点描述：${target.description.trim()}` : ""}】`;
      }
      const expanded = depth < 2 ? expandRefs(out, depth + 1) : out;
      if (!target.resultText.trim()) {
        return `【引用 @${target.title}：该节点尚未执行、无已产出文本，以下是它的节点内容（指令/规范），请据此先补出该段再继续】\n${expanded}\n【引用 @${target.title} 节点内容结束】`;
      }
      return `【引用 @${target.title} 产出开始】\n${expanded}\n【引用 @${target.title} 产出结束】`;
    });
  const prompt = expandRefs(node.content.trim(), 0);
  // 被 @ 引用节点的祖先（它的输入）不再重复塞背景：引用产出已包含其结果，
  // 祖先原文重复进来只会稀释权重。直接连到本节点但未被 @ 的上游仍作
  // 背景保留。
  const referencedAncestors = new Set<number>();
  {
    let frontier = [...referenced.keys()];
    const visited = new Set<number>([node.id, ...frontier]);
    while (frontier.length) {
      const next: number[] = [];
      for (const e of allEdges) {
        if (frontier.includes(e.toNodeId) && !visited.has(e.fromNodeId)) {
          visited.add(e.fromNodeId);
          if (!directUpstreamIds.includes(e.fromNodeId)) {
            referencedAncestors.add(e.fromNodeId);
          }
          next.push(e.fromNodeId);
        }
      }
      frontier = next;
    }
  }
  const upstreamParts: string[] = [];
  for (const id of upstreamIds) {
    if (referenced.has(id)) continue; // 已通过 @ 引用全文展开，不重复塞背景
    if (referencedAncestors.has(id)) continue; // 引用产出的输入，不重复塞背景
    const up = byId.get(id);
    if (!up) continue;
    const bits = [`【上游节点 #${up.id} · ${up.type} · ${up.title}】`];
    if (up.description.trim()) bits.push(`节点描述：${up.description.trim()}`);
    if (up.sourceRef.trim()) bits.push(`来源：${up.sourceKind || "自定义"}｜${up.sourceRef.trim()}`);
    if (libraryInfoOf(up)) bits.push(libraryInfoOf(up));
    if (up.content.trim()) bits.push(expandRefs(up.content.trim(), 1));
    if (up.resultText.trim()) bits.push(`上游结果文本：${up.resultText.trim()}`);
    if (up.mediaBlobKey) bits.push(`上游图片 blobKey：${up.mediaBlobKey}（mime ${up.mediaMime ?? "image"}；可用 getState 取得 mediaUrl）`);
    upstreamParts.push(bits.join("\n"));
  }
  const upstream = upstreamParts.join("\n\n");
  const refListText = [...referenced.values()].map((n) =>
    `- @${n.title}（${n.type}${n.sourceRef.trim() ? `｜${n.sourceKind || "自定义"} ${n.sourceRef.trim()}` : ""}${n.mediaBlobKey ? `｜图片 blobKey ${n.mediaBlobKey}` : "｜文本已全文展开在节点内容中"}）`,
  ).join("\n");
  if (!prompt && !upstream) throw new Error("先在节点或上游提示词节点里写点内容再执行");

  // 结果只回填到本节点自己的卡片，不再单独建结果卡片；生成中卡片
  // 显示加载动画，旧产出保留到新产出回填覆盖。
  const callbackToken = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
  const [task] = await db.insert(schema.tasks).values({
    canvasId: node.canvasId, nodeId: node.id, resultNodeId: node.id,
    kind: node.type, status: "pending", prompt, upstream, callbackToken,
  }).returning();
  if (!task) throw new Error("任务入队失败");
  await db.update(schema.nodes).set({ status: "running", updatedAt: new Date() })
    .where(eq(schema.nodes.id, node.id));

  const kindGuide: Record<string, string> = {
    image_gen: "用你自带的生图能力（media.image_gen）按提示词生成图片；有上游参考图时把参考图一并传入。生成后把图片文件回填。",
    video: "用你自带的视频能力（media.generate_video）按提示词生成视频；有上游图片时作为首帧/参考传入。生成后把视频文件回填（文件过大无法回填时，至少回填说明文本与文件路径）。",
    skill: `按技能「${node.skill || "（节点未指定，按内容判断）"}」的完整规范执行（先读对应 SKILL.md），产出后把主要图片文件与文案/提示词文本回填。`,
    text: "直接完成这个文本任务（写作/改写/分析等），把结果文本回填。",
  };
  const message = [
    `【无限画布任务 #${task.id}】用户从画布节点提交了任务，请你（Muse 本人）亲自执行，不要转交外部 API，不要在聊天里等用户确认。`,
    `节点类型：${node.type}｜名称：${node.title}${node.skill ? `｜技能：${node.skill}` : ""}`,
    node.description.trim() ? `节点描述：${node.description.trim()}` : "节点描述：（无）",
    prompt ? `节点内容（其中 @[节点名] 引用已展开为上游实际产出）：\n${prompt}` : "节点内容：（空，以上游为准）",
    refListText ? `本节点引用的上游产出物清单：\n${refListText}` : "本节点引用的上游产出物清单：（无 @ 引用）",
    ...(unresolvedRefs.length
      ? [`注意：引用 ${unresolvedRefs.map((n) => `@[${n}]`).join("、")} 在画布上找不到对应节点，按字面理解并在结果里说明。`]
      : []),
    upstream ? `未被 @ 引用的上游连线节点（仅作背景）：\n${upstream}` : "未被 @ 引用的上游连线节点：（无）",
    `执行方式：${kindGuide[node.type] ?? kindGuide.text}`,
    `完成后必须回填：调用 artifact.invoke_action，slug="muse-canvas"，action_name="completeTask"，args={"taskId":${task.id},"callbackToken":"${callbackToken}","resultText":"<结果说明/文案/提示词>","mediaBase64":{"$file":"<生成文件在工作区的路径>"},"mediaMime":"<如 image/png 或 video/mp4>"}。${node.type === "image_gen" || node.type === "video" ? "本节点是生成图片/视频节点：mediaBase64 必须带生成文件的 $file 路径，只回文本会被拒绝、节点卡片不会显示图——生成后先确认文件在工作区，再回填到本节点卡片。" : "纯文本结果可省略 mediaBase64/mediaMime。"}`,
    `失败时调用同一 slug 的 failTask，args={"taskId":${task.id},"callbackToken":"${callbackToken}","error":"<失败原因>"}。`,
    "回填后简短报告即可，画布会自动刷新节点状态与结果。",
  ].join("\n\n");

  const spawned = await ctx.agent.spawnTask(message, {
    expectsAction: "completeTask",
    dedupeKey: `canvas-task-${task.id}`,
    allowParallel: true,
  });
  if (!spawned.ok) {
    await failTaskRow(ctx, task.id, `派任务失败：${spawned.error}`);
    ctx.invalidateQueries();
    return { taskId: task.id, resultNodeId: node.id, status: "failed" };
  }
  await db.update(schema.tasks)
    .set({ status: "running", agentTaskId: spawned.taskId, updatedAt: new Date() })
    .where(eq(schema.tasks.id, task.id));
  ctx.invalidateQueries();
  return { taskId: task.id, resultNodeId: node.id, status: "running" };
}

/**
 * Advance a sequential workflow run after its current node completed:
 * submit the next queued node, pause before a video node when this run
 * already produced a preview (用户确认预览后再点运行才出视频), or finish.
 */
async function advanceWorkflow(ctx: Ctx, finishedNodeId: number, canvasId: number) {
  const db = ctx.db<typeof schema>();
  const runs = await db.select().from(schema.workflowRuns)
    .where(and(eq(schema.workflowRuns.canvasId, canvasId), eq(schema.workflowRuns.status, "running")))
    .orderBy(desc(schema.workflowRuns.id)).limit(1);
  const run = runs[0];
  if (!run || run.currentNodeId !== finishedNodeId) return;
  let queue: number[] = [];
  try { queue = JSON.parse(run.queue) as number[]; } catch { queue = []; }
  const executedCount = run.executedCount + 1;
  while (queue.length) {
    const nextId = queue[0]!;
    const [next] = await db.select().from(schema.nodes).where(eq(schema.nodes.id, nextId));
    if (!next || next.status === "done" || next.type === "image" || next.type === "result") {
      queue = queue.slice(1);
      continue;
    }
    if (next.type === "video" && executedCount > 0) {
      await db.update(schema.workflowRuns).set({
        status: "paused", queue: JSON.stringify(queue), currentNodeId: null,
        executedCount,
        error: `已按顺序执行到「${next.title}」前停下：先确认前面的预览结果，确认后再点左下角运行出视频`,
        updatedAt: new Date(),
      }).where(eq(schema.workflowRuns.id, run.id));
      ctx.invalidateQueries();
      return;
    }
    queue = queue.slice(1);
    await db.update(schema.workflowRuns).set({
      queue: JSON.stringify(queue), currentNodeId: nextId, executedCount,
      updatedAt: new Date(),
    }).where(eq(schema.workflowRuns.id, run.id));
    try {
      const r = await submitNodeCore(ctx, nextId);
      if (r.status === "failed") {
        await db.update(schema.workflowRuns).set({
          status: "failed", error: `节点「${next.title}」派任务失败，工作流已停下`,
          updatedAt: new Date(),
        }).where(eq(schema.workflowRuns.id, run.id));
      }
    } catch (e) {
      await db.update(schema.workflowRuns).set({
        status: "failed",
        error: `节点「${next.title}」执行失败，工作流已停下：${e instanceof Error ? e.message : "未知错误"}`,
        updatedAt: new Date(),
      }).where(eq(schema.workflowRuns.id, run.id));
    }
    ctx.invalidateQueries();
    return;
  }
  await db.update(schema.workflowRuns).set({
    status: "done", queue: "[]", currentNodeId: null, executedCount, error: "",
    updatedAt: new Date(),
  }).where(eq(schema.workflowRuns.id, run.id));
  ctx.invalidateQueries();
}

export const Actions = {
  getState: defineAction({
    description: "读取画布列表、指定画布的节点连线和最近任务（含执行状态与结果）。",
    request: z.object({ canvasId: z.number().int().positive().optional() }),
    response: z.object({
      canvases: z.array(z.object({
        id: z.number(), name: z.string(),
        viewportX: z.number(), viewportY: z.number(), viewportScale: z.number(),
        // 首页画布卡片：封面图（最近产出的图片）、节点数、最近打开/更新时间、执行中任务数。
        coverUrl: z.string().nullable(), nodeCount: z.number(),
        updatedAt: z.string(), lastOpenedAt: z.string().nullable(),
        runningCount: z.number(),
      })),
      canvasId: z.number(),
      nodes: z.array(nodeOut),
      edges: z.array(z.object({ id: z.number(), fromNodeId: z.number(), toNodeId: z.number() })),
      tasks: z.array(taskOut),
      workflow: z.object({
        id: z.number(), status: z.string(), currentNodeId: z.number().nullable(),
        remaining: z.number(), error: z.string(),
      }).nullable(),
    }),
    async handler(ctx, args) {
      // Seeding/reconciling are best-effort: a hiccup there must not make the
      // whole canvas unreadable (client polls this every 15s).
      try { await ensureSeed(ctx); } catch { /* read path below still works */ }
      try { await reconcileTasks(ctx); } catch { /* status sync is best-effort */ }
      const db = ctx.db<typeof schema>();
      const canvases = await db.select().from(schema.canvases).orderBy(asc(schema.canvases.id));
      // No explicit canvas (fresh page load / reload mid-execution): reopen
      // the canvas the user last opened or ran, not the first one created.
      const lastOpened = canvases.reduce<(typeof canvases)[number] | undefined>(
        (best, c) => (c.lastOpenedAt && (!best?.lastOpenedAt || c.lastOpenedAt > best.lastOpenedAt) ? c : best),
        undefined,
      );
      const current = canvases.find((c) => c.id === args.canvasId) ?? lastOpened ?? canvases[0];
      if (!current) throw new Error("没有可用画布");
      // 接回旧版选图改名断掉的 @引用（资源节点名恢复为被引用的名字）。
      try { await healBrokenResourceRefs(ctx, current.id); } catch { /* best-effort */ }
      // 旧结果卡片合并回生成节点：结果只显示在生成节点自己的卡片上，
      // 不再单独出来一个结果卡片（产出/连线/@引用一并改指）。
      try { await mergeResultNodes(ctx, current.id); } catch { /* best-effort */ }
      // 结果回填自愈：任务带了图但生成节点卡片没图时补上；生图/视频
      // 任务没带文件却标已完成时改标失败，不再出现「已完成但卡片是空的」。
      try { await healResultMedia(ctx, current.id); } catch { /* best-effort */ }
      const nodeRows = await db.select().from(schema.nodes)
        .where(eq(schema.nodes.canvasId, current.id)).orderBy(asc(schema.nodes.id));
      const edgeRows = await db.select().from(schema.edges)
        .where(eq(schema.edges.canvasId, current.id)).orderBy(asc(schema.edges.id));
      const [workflowRow] = await db.select().from(schema.workflowRuns)
        .where(eq(schema.workflowRuns.canvasId, current.id))
        .orderBy(desc(schema.workflowRuns.id)).limit(1);
      const taskRows = await db.select().from(schema.tasks)
        .where(eq(schema.tasks.canvasId, current.id)).orderBy(desc(schema.tasks.id)).limit(30);
      // 来源行显示「编号 资源名」：节点名保持工作流引用名（如「背景」）不变，
      // 选的是哪张资源看来源行，不靠改节点名。
      const itemIds = [...new Set(nodeRows
        .map((n) => n.libraryItemId).filter((v): v is number => !!v))];
      const itemById = new Map<number, typeof schema.libraryItems.$inferSelect>();
      if (itemIds.length) {
        for (const item of await db.select().from(schema.libraryItems)
          .where(inArray(schema.libraryItems.id, itemIds))) {
          itemById.set(item.id, item);
        }
      }
      // 首页卡片数据：每张画布的节点数、封面图（优先最近的生图结果，
      // 其次最近的图片节点）、执行中任务数。一次轻量查询全画布汇总。
      const allNodeMeta = await db.select({
        canvasId: schema.nodes.canvasId, type: schema.nodes.type,
        mediaBlobKey: schema.nodes.mediaBlobKey, mediaMime: schema.nodes.mediaMime,
        updatedAt: schema.nodes.updatedAt,
      }).from(schema.nodes);
      const activeTaskRows = await db.select({
        canvasId: schema.tasks.canvasId, status: schema.tasks.status,
      }).from(schema.tasks)
        .where(inArray(schema.tasks.status, ["pending", "running"]));
      const canvasCards = await Promise.all(canvases.map(async (c) => {
        const mine = allNodeMeta.filter((n) => n.canvasId === c.id);
        const withImage = mine.filter((n) => n.mediaBlobKey && n.mediaMime?.startsWith("image/"));
        const cover = [...withImage].sort((x, y) => {
          const rank = (t: string) => (t === "image_gen" ? 0 : t === "video" ? 1 : 2);
          return rank(x.type) - rank(y.type) || y.updatedAt.getTime() - x.updatedAt.getTime();
        })[0];
        return {
          id: c.id, name: c.name, viewportX: c.viewportX, viewportY: c.viewportY, viewportScale: c.viewportScale,
          coverUrl: await mediaUrl(ctx, cover?.mediaBlobKey ?? null),
          nodeCount: mine.length,
          updatedAt: c.updatedAt.toISOString(),
          lastOpenedAt: c.lastOpenedAt?.toISOString() ?? null,
          runningCount: activeTaskRows.filter((t) => t.canvasId === c.id).length,
        };
      }));
      return {
        canvases: canvasCards,
        canvasId: current.id,
        nodes: await Promise.all(nodeRows.map(async (n) => ({
          id: n.id, canvasId: n.canvasId, type: n.type, title: n.title,
          description: n.description, content: n.content, skill: n.skill,
          sourceKind: n.sourceKind,
          sourceRef: (() => {
            const item = n.libraryItemId ? itemById.get(n.libraryItemId) : undefined;
            return item ? libraryLabel(item) : (n.sourceRef.split("｜")[0] ?? "");
          })(),
          libraryItemId: n.libraryItemId,
          x: n.x, y: n.y, width: n.width, status: n.status,
          resultText: n.resultText, mediaUrl: await mediaUrl(ctx, n.mediaBlobKey),
          mediaMime: n.mediaMime, updatedAt: n.updatedAt.toISOString(),
        }))),
        edges: edgeRows.map((e) => ({ id: e.id, fromNodeId: e.fromNodeId, toNodeId: e.toNodeId })),
        tasks: await Promise.all(taskRows.map(async (t) => ({
          id: t.id, canvasId: t.canvasId, nodeId: t.nodeId, resultNodeId: t.resultNodeId,
          kind: t.kind, status: t.status, prompt: t.prompt, resultText: t.resultText,
          error: t.error, mediaUrl: await mediaUrl(ctx, t.mediaBlobKey), mediaMime: t.mediaMime,
          createdAt: t.createdAt.toISOString(), updatedAt: t.updatedAt.toISOString(),
        }))),
        workflow: workflowRow ? {
          id: workflowRow.id, status: workflowRow.status,
          currentNodeId: workflowRow.currentNodeId,
          remaining: (() => { try { return (JSON.parse(workflowRow.queue) as number[]).length; } catch { return 0; } })(),
          error: workflowRow.error,
        } : null,
      };
    },
  }),

  openCanvas: defineAction({
    description: "记下用户当前打开的画布，页面刷新后回到这张画布而不是第一张。",
    request: z.object({ canvasId: z.number().int() }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      requireWrite(ctx);
      await markCanvasOpened(ctx, args.canvasId);
      return { ok: true };
    },
  }),

  createCanvas: defineAction({
    description: "新建一张空白画布。",
    request: z.object({ name: z.string().trim().min(1).max(60) }),
    response: z.object({ id: z.number() }),
    async handler(ctx, args) {
      requireWrite(ctx);
      const [row] = await ctx.db<typeof schema>().insert(schema.canvases)
        .values({ name: args.name, lastOpenedAt: new Date() }).returning();
      if (!row) throw new Error("新建画布失败");
      ctx.invalidateQueries();
      return { id: row.id };
    },
  }),

  renameCanvas: defineAction({
    description: "重命名画布。",
    request: z.object({ id: z.number().int(), name: z.string().trim().min(1).max(60) }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      requireWrite(ctx);
      await ctx.db<typeof schema>().update(schema.canvases)
        .set({ name: args.name, updatedAt: new Date() }).where(eq(schema.canvases.id, args.id));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  deleteCanvas: defineAction({
    description: "删除画布及其节点、连线和任务记录。",
    request: z.object({ id: z.number().int() }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      requireWrite(ctx);
      const db = ctx.db<typeof schema>();
      const all = await db.select().from(schema.canvases);
      if (all.length <= 1) throw new Error("至少保留一张画布");
      await db.batch([
        db.delete(schema.tasks).where(eq(schema.tasks.canvasId, args.id)),
        db.delete(schema.edges).where(eq(schema.edges.canvasId, args.id)),
        db.delete(schema.nodes).where(eq(schema.nodes.canvasId, args.id)),
        db.delete(schema.canvases).where(eq(schema.canvases.id, args.id)),
      ]);
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  saveViewport: defineAction({
    description: "保存画布平移缩放位置，下次打开恢复。",
    request: z.object({
      canvasId: z.number().int(), x: z.number(), y: z.number(),
      // Fit-all on a wide workflow zooms below 0.1; rejecting those saves
      // silently lost the viewport, so a reload always refit from scratch.
      scale: z.number().min(0.03).max(3),
    }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      requireWrite(ctx);
      await ctx.db<typeof schema>().update(schema.canvases)
        .set({ viewportX: args.x, viewportY: args.y, viewportScale: args.scale, updatedAt: new Date() })
        .where(eq(schema.canvases.id, args.canvasId));
      return { ok: true };
    },
  }),

  saveNode: defineAction({
    description: "新建或更新一个节点（类型、自定义名称、描述、内容、技能、位置）。",
    request: z.object({
      id: z.number().int().optional(),
      canvasId: z.number().int(),
      type: nodeType,
      title: z.string().trim().min(1).max(80),
      description: z.string().max(4000).default(""),
      content: z.string().max(20000).default(""),
      // 文本节点双击编辑「最终文本」时带入：只改卡片上展示的产出
      // （resultText），不动编辑框里的模板原文（content）。不带 = 不动产出。
      resultText: z.string().max(60000).optional(),
      skill: z.string().max(80).default(""),
      x: z.number(), y: z.number(),
      width: z.number().min(200).max(560).default(280),
    }),
    response: z.object({ id: z.number() }),
    async handler(ctx, args) {
      requireWrite(ctx);
      const db = ctx.db<typeof schema>();
      const values = {
        canvasId: args.canvasId, type: args.type, title: args.title,
        description: args.description, content: args.content,
        skill: args.skill, x: args.x, y: args.y, width: args.width, updatedAt: new Date(),
        ...(args.resultText !== undefined
          ? { resultText: args.resultText,
              ...(args.resultText.trim() ? { status: "done" as const } : {}) }
          : {}),
      };
      if (args.id) {
        const [existing] = await db.select().from(schema.nodes)
          .where(eq(schema.nodes.id, args.id)).limit(1);
        await db.update(schema.nodes).set(values).where(eq(schema.nodes.id, args.id));
        // 手动改名同步下游引用：节点名是 @[节点名] 的引用键，改名不跟改
        // 引用就会断。旧名在画布上唯一时，把其他节点内容里的 @[旧名]
        // 一并换成 @[新名]（历史结果文本不动）。
        if (existing && existing.title !== args.title) {
          const siblings = await db.select().from(schema.nodes)
            .where(eq(schema.nodes.canvasId, existing.canvasId));
          if (siblings.filter((n) => n.title === existing.title).length === 0) {
            const oldToken = `@[${existing.title}]`;
            for (const sib of siblings) {
              if (sib.id === args.id || !sib.content.includes(oldToken)) continue;
              await db.update(schema.nodes).set({
                content: sib.content.split(oldToken).join(`@[${args.title}]`),
                updatedAt: new Date(),
              }).where(eq(schema.nodes.id, sib.id));
            }
          }
        }
        ctx.invalidateQueries();
        return { id: args.id };
      }
      const [row] = await db.insert(schema.nodes).values(values).returning();
      if (!row) throw new Error("新建节点失败");
      ctx.invalidateQueries();
      return { id: row.id };
    },
  }),

  moveNodes: defineAction({
    description: "批量保存节点位置（拖拽结束后调用）。",
    request: z.object({
      positions: z.array(z.object({ id: z.number().int(), x: z.number(), y: z.number() })).max(200),
    }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      requireWrite(ctx);
      const db = ctx.db<typeof schema>();
      for (const p of args.positions) {
        await db.update(schema.nodes).set({ x: p.x, y: p.y, updatedAt: new Date() })
          .where(eq(schema.nodes.id, p.id));
      }
      return { ok: true };
    },
  }),

  deleteNode: defineAction({
    description: "删除节点及其连线。",
    request: z.object({ id: z.number().int() }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      requireWrite(ctx);
      const db = ctx.db<typeof schema>();
      await db.batch([
        db.delete(schema.edges).where(eq(schema.edges.fromNodeId, args.id)),
        db.delete(schema.edges).where(eq(schema.edges.toNodeId, args.id)),
        db.delete(schema.nodes).where(eq(schema.nodes.id, args.id)),
      ]);
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  addEdge: defineAction({
    description: "在两个节点之间添加连线（上游 → 下游）。",
    request: z.object({
      canvasId: z.number().int(), fromNodeId: z.number().int(), toNodeId: z.number().int(),
    }),
    response: z.object({ id: z.number() }),
    async handler(ctx, args) {
      requireWrite(ctx);
      if (args.fromNodeId === args.toNodeId) throw new Error("不能连到自己");
      const db = ctx.db<typeof schema>();
      const existing = await db.select().from(schema.edges).where(eq(schema.edges.canvasId, args.canvasId));
      const dup = existing.find((e) => e.fromNodeId === args.fromNodeId && e.toNodeId === args.toNodeId);
      if (dup) return { id: dup.id };
      const [row] = await db.insert(schema.edges).values(args).returning();
      if (!row) throw new Error("添加连线失败");
      ctx.invalidateQueries();
      return { id: row.id };
    },
  }),

  deleteEdge: defineAction({
    description: "删除一条连线。",
    request: z.object({ id: z.number().int() }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      requireWrite(ctx);
      await ctx.db<typeof schema>().delete(schema.edges).where(eq(schema.edges.id, args.id));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  uploadImage: defineAction({
    description: "上传图片到图片节点（新建或替换节点图片），存入画布自己的存储。",
    request: z.object({
      canvasId: z.number().int(),
      nodeId: z.number().int().optional(),
      title: z.string().trim().min(1).max(80).default("图片"),
      description: z.string().max(4000).default(""),
      x: z.number().default(120), y: z.number().default(120),
      dataBase64: z.string().min(1),
      mimeType: z.string().min(1).max(80),
    }),
    response: z.object({ id: z.number() }),
    async handler(ctx, args) {
      requireWrite(ctx);
      if (!args.mimeType.startsWith("image/")) throw new Error("只支持图片文件");
      const key = `uploads/${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
      await ctx.blobs.put(key, decodeBase64(args.dataBase64), { contentType: args.mimeType });
      const db = ctx.db<typeof schema>();
      if (args.nodeId) {
        const [existing] = await db.select().from(schema.nodes)
          .where(eq(schema.nodes.id, args.nodeId));
        if (!existing) throw new Error("图片节点不存在");
        await db.update(schema.nodes)
          .set({
            mediaBlobKey: key, mediaMime: args.mimeType, status: "done",
            sourceKind: "upload", sourceRef: args.title, libraryItemId: null,
            ...(args.description ? { description: args.description } : {}),
            updatedAt: new Date(),
          })
          .where(eq(schema.nodes.id, args.nodeId));
        await resetDownstreamAfterImageChange(ctx, existing.canvasId, existing.id);
        ctx.invalidateQueries();
        return { id: args.nodeId };
      }
      const [row] = await db.insert(schema.nodes).values({
        canvasId: args.canvasId, type: "image", title: args.title,
        description: args.description, sourceKind: "upload", sourceRef: args.title,
        x: args.x, y: args.y, status: "done", mediaBlobKey: key, mediaMime: args.mimeType,
      }).returning();
      if (!row) throw new Error("新建图片节点失败");
      ctx.invalidateQueries();
      return { id: row.id };
    },
  }),

  getLibrary: defineAction({
    description: "读取画布内置穿搭/背景/姿势资源库条目（编号、名称、描述、缩略图与原图地址供大图预览），可按分类和关键词筛选；资源库出厂为空，条目全部由用户在画布内上传。",
    request: z.object({
      category: z.enum(["outfit", "background", "pose"]).optional(),
      query: z.string().max(100).default(""),
    }),
    response: z.object({
      items: z.array(z.object({
        id: z.number(), category: z.enum(["outfit", "background", "pose"]),
        code: z.string(), title: z.string(), description: z.string(),
        thumbUrl: z.string().nullable(), originalUrl: z.string().nullable(),
        uploaded: z.boolean(),
      })),
      counts: z.object({ outfit: z.number(), background: z.number(), pose: z.number() }),
      total: z.number(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const rows = await db.select().from(schema.libraryItems);
      // Newest uploads first within each category.
      rows.sort((a, b) => a.category.localeCompare(b.category) ||
        Number(isCanvasUpload(b)) - Number(isCanvasUpload(a)) ||
        (isCanvasUpload(a) && isCanvasUpload(b)
          ? b.createdAt.getTime() - a.createdAt.getTime()
          : a.code.localeCompare(b.code, "zh-Hans-CN", { numeric: true })));
      const counts = { outfit: 0, background: 0, pose: 0 };
      for (const r of rows) counts[r.category] += 1;
      const q = args.query.trim().toLowerCase();
      const filtered = rows.filter((r) =>
        (!args.category || r.category === args.category) &&
        (!q || `${r.code} ${r.title} ${r.description}`.toLowerCase().includes(q)),
      ).slice(0, 600);
      return {
        items: await Promise.all(filtered.map(async (r) => ({
          id: r.id, category: r.category, code: r.code, title: r.title,
          description: r.description,
          thumbUrl: await mediaUrl(ctx, r.thumbBlobKey ?? r.originalBlobKey),
          originalUrl: await mediaUrl(ctx, r.originalBlobKey ?? r.thumbBlobKey),
          uploaded: isCanvasUpload(r),
        }))),
        counts,
        total: rows.length,
      };
    },
  }),

  uploadLibraryItem: defineAction({
    description: "在画布内上传一张穿搭/背景/姿势图进内置资源库（原图与缩略图存入画布同一 blob 存储）；编号可自填，不填自动生成，之后在资源库里选图使用。",
    request: z.object({
      category: z.enum(["outfit", "background", "pose"]),
      code: z.string().trim().max(40).default(""),
      title: z.string().trim().min(1).max(80),
      description: z.string().max(4000).default(""),
      dataBase64: z.string().min(1).max(40000000),
      mimeType: z.string().min(1).max(80),
      thumbDataBase64: z.string().max(4000000).default(""),
    }),
    response: z.object({
      id: z.number(), code: z.string(), title: z.string(),
      category: z.enum(["outfit", "background", "pose"]),
    }),
    async handler(ctx, args) {
      requireWrite(ctx);
      if (!args.mimeType.startsWith("image/")) throw new Error("只支持图片文件");
      const db = ctx.db<typeof schema>();
      const rows = await db.select().from(schema.libraryItems)
        .where(eq(schema.libraryItems.category, args.category));
      let code = args.code.trim();
      if (code) {
        if (!/^[A-Za-z0-9\u4e00-\u9fff-]+$/.test(code)) {
          throw new Error("编号只能用字母、数字、中文和连字符");
        }
        if (rows.some((r) => r.code === code)) {
          throw new Error(`编号 ${code} 在这个分类里已存在，换一个编号`);
        }
      } else {
        const prefix = args.category === "outfit" ? "NEW-"
          : args.category === "background" ? "SC-NEW-" : "P-NEW-";
        let n = 0;
        for (const r of rows) {
          const m = r.code.startsWith(prefix) ? Number(r.code.slice(prefix.length)) : NaN;
          if (Number.isFinite(m) && m > n) n = m;
        }
        code = `${prefix}${String(n + 1).padStart(2, "0")}`;
      }
      const ext = args.mimeType === "image/png" ? "png"
        : args.mimeType === "image/webp" ? "webp"
        : args.mimeType === "image/gif" ? "gif" : "jpg";
      const stamp = Date.now();
      const originalKey = `library/originals/${args.category}/${encodeURIComponent(code)}-${stamp}.${ext}`;
      const bytes = decodeBase64(args.dataBase64);
      await ctx.blobs.put(originalKey, bytes, { contentType: args.mimeType });
      let thumbKey = originalKey;
      if (args.thumbDataBase64) {
        thumbKey = `library/thumbs/${args.category}/${encodeURIComponent(code)}-${stamp}.jpg`;
        await ctx.blobs.put(thumbKey, decodeBase64(args.thumbDataBase64), { contentType: "image/jpeg" });
      }
      const [row] = await db.insert(schema.libraryItems).values({
        category: args.category, code, title: args.title,
        description: args.description,
        sourcePath: `${LIBRARY_UPLOAD_PREFIX}${args.category}/${code}`,
        thumbBlobKey: thumbKey, originalBlobKey: originalKey,
        mediaMime: args.mimeType,
        sourceSize: bytes.length, sourceMtimeMs: stamp,
      }).returning();
      if (!row) throw new Error("上传进资源库失败");
      ctx.invalidateQueries();
      return { id: row.id, code: row.code, title: row.title, category: row.category };
    },
  }),

  updateLibraryItem: defineAction({
    description: "在画布内编辑资源库条目：改分类、编号、名称、描述（图片本身不变）；编号在同一分类内不能重复。",
    request: z.object({
      id: z.number().int(),
      category: z.enum(["outfit", "background", "pose"]),
      code: z.string().trim().min(1).max(40),
      title: z.string().trim().min(1).max(80),
      description: z.string().max(4000).default(""),
    }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      requireWrite(ctx);
      if (!/^[A-Za-z0-9\u4e00-\u9fff-]+$/.test(args.code)) {
        throw new Error("编号只能用字母、数字、中文和连字符");
      }
      const db = ctx.db<typeof schema>();
      const [item] = await db.select().from(schema.libraryItems)
        .where(eq(schema.libraryItems.id, args.id));
      if (!item) throw new Error("资源库条目不存在");
      const dup = await db.select().from(schema.libraryItems)
        .where(and(eq(schema.libraryItems.category, args.category),
          eq(schema.libraryItems.code, args.code)));
      if (dup.some((r) => r.id !== args.id)) {
        throw new Error(`编号 ${args.code} 在这个分类里已存在，换一个编号`);
      }
      await db.update(schema.libraryItems).set({
        category: args.category, code: args.code, title: args.title,
        description: args.description,
        ...(isCanvasUpload(item)
          ? { sourcePath: `${LIBRARY_UPLOAD_PREFIX}${args.category}/${args.code}` }
          : {}),
        updatedAt: new Date(),
      }).where(eq(schema.libraryItems.id, args.id));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  deleteLibraryItem: defineAction({
    description: "在画布内删除资源库条目；已选入节点的图片保留（节点与条目的关联解除），条目原图与缩略图从存储删除（仍被节点引用的图片不删）。",
    request: z.object({ id: z.number().int() }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      requireWrite(ctx);
      const db = ctx.db<typeof schema>();
      const [item] = await db.select().from(schema.libraryItems)
        .where(eq(schema.libraryItems.id, args.id));
      if (!item) throw new Error("资源库条目不存在");
      const referencing = await db.select().from(schema.nodes)
        .where(eq(schema.nodes.libraryItemId, args.id));
      for (const node of referencing) {
        await db.update(schema.nodes)
          .set({ libraryItemId: null, updatedAt: new Date() })
          .where(eq(schema.nodes.id, node.id));
      }
      await db.delete(schema.libraryItems).where(eq(schema.libraryItems.id, args.id));
      const nodeBlobKeys = new Set(referencing.map((n) => n.mediaBlobKey).filter(Boolean));
      for (const key of [item.originalBlobKey, item.thumbBlobKey]) {
        if (key && !nodeBlobKeys.has(key)) {
          try { await ctx.blobs.delete(key); } catch { /* blob cleanup is best-effort */ }
        }
      }
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  selectLibraryItem: defineAction({
    description: "把资源库中的一张穿搭/背景/姿势原图选入图片节点（新建节点或填入已有图片节点）；填入已有节点不改节点名称与已有描述，工作流 @引用不断，资源编号与名称显示在节点来源行。",
    request: z.object({
      canvasId: z.number().int(),
      nodeId: z.number().int().optional(),
      libraryItemId: z.number().int(),
      x: z.number().default(120), y: z.number().default(120),
    }),
    response: z.object({ id: z.number() }),
    async handler(ctx, args) {
      requireWrite(ctx);
      const db = ctx.db<typeof schema>();
      const [item] = await db.select().from(schema.libraryItems)
        .where(eq(schema.libraryItems.id, args.libraryItemId));
      if (!item) throw new Error("资源库条目不存在");
      // The library original lives in blob storage; the node references
      // it directly.
      const key = item.originalBlobKey;
      const mimeType = item.mediaMime ?? "image/jpeg";
      if (!key) throw new Error("资源库条目原图缺失，请删除后重新上传");
      const meta = {
        title: libraryLabel(item).slice(0, 80),
        description: item.description,
        sourceKind: item.category,
        sourceRef: `${item.code}｜${item.sourcePath}`,
        libraryItemId: item.id,
        mediaBlobKey: key, mediaMime: mimeType, status: "done" as const,
        updatedAt: new Date(),
      };
      if (args.nodeId) {
        const [node] = await db.select().from(schema.nodes)
          .where(and(eq(schema.nodes.id, args.nodeId), eq(schema.nodes.canvasId, args.canvasId)));
        if (!node) throw new Error("图片节点不存在");
        // 节点名是工作流引用键（下游写 @[背景]）：换图不改名。旧逻辑只在
        // 第一次选图时保留名字，第二次起就换成资源名，下游引用全断。
        // 只有「通用默认名」或「上次自动生成的资源名」、且画布上没有任何
        // 节点引用这个名字时，才把名字更新为新资源名（独立图片节点好认）。
        // 描述同理：已有说明（工作流指令/用户写的）不覆盖，只有空描述或
        // 上次自动带入的资源描述才更新为新资源描述。
        const [prevItem] = node.libraryItemId
          ? await db.select().from(schema.libraryItems)
            .where(eq(schema.libraryItems.id, node.libraryItemId)).limit(1)
          : [undefined];
        const canvasNodes = await db.select().from(schema.nodes)
          .where(eq(schema.nodes.canvasId, args.canvasId));
        const titleReferenced = canvasNodes.some((n) =>
          n.id !== node.id && n.content.includes(`@[${node.title}]`));
        const isGenericTitle = /^(图片|图片节点)(\s*\d+)?$/.test(node.title.trim());
        const isAutoTitle = !!prevItem &&
          (node.title === libraryLabel(prevItem).slice(0, 80) ||
           node.title === `${prevItem.code} ${prevItem.title}`.slice(0, 80));
        const keepTitle = titleReferenced || !(isGenericTitle || isAutoTitle);
        const keepDesc = node.description.trim().length > 0 &&
          !(prevItem && node.description === prevItem.description);
        await db.update(schema.nodes).set({
          ...meta,
          ...(keepTitle ? { title: node.title } : {}),
          ...(keepDesc ? { description: node.description } : {}),
        }).where(eq(schema.nodes.id, node.id));
        await resetDownstreamAfterImageChange(ctx, args.canvasId, node.id);
        ctx.invalidateQueries();
        return { id: node.id };
      }
      const [row] = await db.insert(schema.nodes).values({
        canvasId: args.canvasId, type: "image", content: "",
        x: args.x, y: args.y, ...meta,
      }).returning();
      if (!row) throw new Error("新建图片节点失败");
      ctx.invalidateQueries();
      return { id: row.id };
    },
  }),

  exportWorkflow: defineAction({
    description: "导出当前画布为工作流 JSON（节点、连线、名称、描述、内容、位置、资源库引用与结果文本），可下载保存后导入恢复。",
    request: z.object({ canvasId: z.number().int() }),
    response: z.object({
      filename: z.string(), json: z.string(),
      nodeCount: z.number(), edgeCount: z.number(),
    }),
    async handler(ctx, args) {
      requireWrite(ctx);
      const db = ctx.db<typeof schema>();
      const [canvas] = await db.select().from(schema.canvases)
        .where(eq(schema.canvases.id, args.canvasId));
      if (!canvas) throw new Error("画布不存在");
      const nodeRows = await db.select().from(schema.nodes)
        .where(eq(schema.nodes.canvasId, canvas.id)).orderBy(asc(schema.nodes.id));
      const edgeRows = await db.select().from(schema.edges)
        .where(eq(schema.edges.canvasId, canvas.id)).orderBy(asc(schema.edges.id));
      const libraryRows = await db.select().from(schema.libraryItems);
      const libraryById = new Map(libraryRows.map((r) => [r.id, r]));
      const payload = {
        format: "infinite-canvas-workflow",
        version: 1,
        exportedAt: new Date().toISOString(),
        note: "资源库图片按 category+code 引用，导入时自动恢复原图；上传图与生成结果图片文件不在 JSON 内，导入后需重新上传/执行，结果文本会保留。",
        canvas: {
          name: canvas.name,
          viewportX: canvas.viewportX, viewportY: canvas.viewportY,
          viewportScale: canvas.viewportScale,
        },
        nodes: nodeRows.map((n) => {
          const item = n.libraryItemId ? libraryById.get(n.libraryItemId) : undefined;
          return {
            key: n.id, type: n.type, title: n.title,
            description: n.description, content: n.content, skill: n.skill,
            x: n.x, y: n.y, width: n.width,
            sourceKind: n.sourceKind, sourceRef: n.sourceRef,
            libraryItemId: n.libraryItemId,
            libraryCategory: item?.category ?? null,
            libraryCode: item?.code ?? null,
            resultText: n.resultText,
          };
        }),
        edges: edgeRows.map((e) => ({ from: e.fromNodeId, to: e.toNodeId })),
      };
      const safeName = canvas.name.replace(/[\\/:*?"<>|]/g, "_").trim() || "工作流";
      return {
        filename: `${safeName}-workflow.json`,
        json: JSON.stringify(payload, null, 2),
        nodeCount: nodeRows.length, edgeCount: edgeRows.length,
      };
    },
  }),

  importWorkflow: defineAction({
    description: "导入工作流 JSON 新建画布恢复：节点、连线、名称、描述、内容、位置与资源库引用（按编号恢复原图），同名画布自动加后缀不覆盖。",
    request: z.object({ json: z.string().min(2).max(4_000_000) }),
    response: z.object({
      id: z.number(), name: z.string(),
      nodeCount: z.number(), edgeCount: z.number(),
      restoredResources: z.number(), missingResources: z.number(),
    }),
    async handler(ctx, args) {
      requireWrite(ctx);
      let raw: unknown;
      try { raw = JSON.parse(args.json); } catch { throw new Error("导入失败：文件不是有效的 JSON"); }
      const fileSchema = z.object({
        // Accept the current format plus the legacy pre-release one.
        format: z.enum(["infinite-canvas-workflow", "wu-xian-hua-bu-workflow"]).optional(),
        version: z.number().optional(),
        canvas: z.object({
          name: z.string().trim().min(1).max(60),
          viewportX: z.number().default(0), viewportY: z.number().default(0),
          viewportScale: z.number().min(0.1).max(3).default(1),
        }),
        nodes: z.array(z.object({
          key: z.union([z.number(), z.string()]),
          type: nodeType,
          title: z.string().trim().min(1).max(80),
          description: z.string().max(4000).default(""),
          content: z.string().max(20000).default(""),
          skill: z.string().max(80).default(""),
          x: z.number(), y: z.number(),
          width: z.number().min(200).max(560).default(340),
          sourceKind: z.string().max(40).default(""),
          sourceRef: z.string().max(1000).default(""),
          libraryItemId: z.number().int().nullable().optional(),
          libraryCategory: z.enum(["outfit", "background", "pose"]).nullable().optional(),
          libraryCode: z.string().max(80).nullable().optional(),
          resultText: z.string().max(60000).default(""),
        })).min(1).max(500),
        edges: z.array(z.object({
          from: z.union([z.number(), z.string()]),
          to: z.union([z.number(), z.string()]),
        })).max(2000).default([]),
      });
      const parsed = fileSchema.safeParse(raw);
      if (!parsed.success) {
        throw new Error("导入失败：不是无限画布导出的工作流 JSON（缺画布/节点/连线字段）");
      }
      const file = parsed.data;
      const db = ctx.db<typeof schema>();
      const existingNames = new Set((await db.select().from(schema.canvases)).map((c) => c.name));
      let name = file.canvas.name;
      if (existingNames.has(name)) {
        name = `${file.canvas.name}（导入）`.slice(0, 60);
        let i = 2;
        while (existingNames.has(name)) {
          name = `${file.canvas.name}（导入${i}）`.slice(0, 60);
          i += 1;
        }
      }
      const [canvas] = await db.insert(schema.canvases).values({
        name,
        viewportX: file.canvas.viewportX, viewportY: file.canvas.viewportY,
        viewportScale: file.canvas.viewportScale,
      }).returning();
      if (!canvas) throw new Error("导入失败：新建画布失败");
      const idMap = new Map<string, number>();
      const libraryRows = await db.select().from(schema.libraryItems);
      let restoredResources = 0;
      let missingResources = 0;
      for (const n of file.nodes) {
        const [row] = await db.insert(schema.nodes).values({
          canvasId: canvas.id, type: n.type, title: n.title,
          description: n.description, content: n.content, skill: n.skill,
          x: n.x, y: n.y, width: n.width,
          sourceKind: n.sourceKind, sourceRef: n.sourceRef,
          resultText: n.resultText,
          status: n.resultText.trim() ? "done" : "idle",
        }).returning();
        if (!row) continue;
        idMap.set(String(n.key), row.id);
        // 资源库引用恢复：优先按 category+code 找条目（跨画布 id 会变），
        // 其次按导出时的 libraryItemId；找到就把原图复制进新节点。
        const category = n.libraryCategory ??
          (["outfit", "background", "pose"].includes(n.sourceKind)
            ? (n.sourceKind as "outfit" | "background" | "pose") : null);
        const code = n.libraryCode ?? (category ? (n.sourceRef.split("｜")[0] ?? "").trim() : "");
        if (category && code) {
          const item = libraryRows.find((r) => r.category === category && r.code === code)
            ?? libraryRows.find((r) => r.id === n.libraryItemId);
          if (!item) { missingResources += 1; continue; }
          try {
            const key = item.originalBlobKey;
            const mimeType = item.mediaMime ?? "image/jpeg";
            if (!key) { missingResources += 1; continue; }
            await db.update(schema.nodes).set({
              mediaBlobKey: key, mediaMime: mimeType, status: "done",
              sourceKind: item.category,
              sourceRef: `${item.code}｜${item.sourcePath}`,
              libraryItemId: item.id, updatedAt: new Date(),
            }).where(eq(schema.nodes.id, row.id));
            restoredResources += 1;
          } catch {
            missingResources += 1;
          }
        }
      }
      const seenEdges = new Set<string>();
      const edgeValues: Array<{ canvasId: number; fromNodeId: number; toNodeId: number }> = [];
      for (const e of file.edges) {
        const from = idMap.get(String(e.from));
        const to = idMap.get(String(e.to));
        if (!from || !to || from === to) continue;
        const k = `${from}->${to}`;
        if (seenEdges.has(k)) continue;
        seenEdges.add(k);
        edgeValues.push({ canvasId: canvas.id, fromNodeId: from, toNodeId: to });
      }
      if (edgeValues.length) await db.insert(schema.edges).values(edgeValues);
      // 旧版 JSON 里的结果卡片合并回生成节点。
      try { await mergeResultNodes(ctx, canvas.id); } catch { /* 打开画布时还会合并 */ }
      await markCanvasOpened(ctx, canvas.id);
      ctx.invalidateQueries();
      return {
        id: canvas.id, name,
        nodeCount: idMap.size, edgeCount: edgeValues.length,
        restoredResources, missingResources,
      };
    },
  }),

  submitTask: defineAction({
    description: "把一个生图/视频/技能/文本节点提交给 Muse 本人执行：入任务队列、派任务、结果自动回填到本节点自己的卡片。",
    request: z.object({ nodeId: z.number().int() }),
    response: z.object({ taskId: z.number(), resultNodeId: z.number(), status: z.string() }),
    async handler(ctx, args) {
      requireWrite(ctx);
      const [node] = await ctx.db<typeof schema>().select({ canvasId: schema.nodes.canvasId })
        .from(schema.nodes).where(eq(schema.nodes.id, args.nodeId)).limit(1);
      if (node) await markCanvasOpened(ctx, node.canvasId);
      return submitNodeCore(ctx, args.nodeId);
    },
  }),

  runWorkflow: defineAction({
    description: "按连线拓扑顺序依次执行整条工作流：默认跳过已完成与纯资源（图片/结果）节点；fromStart=true 时从头重跑全部可执行节点（含已完成的）；失败停下报错，跑到视频节点前暂停等确认，再次运行才出视频。",
    request: z.object({ canvasId: z.number().int(), fromStart: z.boolean().optional() }),
    response: z.object({ status: z.string(), message: z.string(), remaining: z.number() }),
    async handler(ctx, args) {
      requireWrite(ctx);
      // Pin this canvas before executing: if the page reloads mid-run, it
      // must come back here, not on the first canvas.
      await markCanvasOpened(ctx, args.canvasId);
      const db = ctx.db<typeof schema>();
      const allNodes = await db.select().from(schema.nodes)
        .where(eq(schema.nodes.canvasId, args.canvasId));
      const allEdges = await db.select().from(schema.edges)
        .where(eq(schema.edges.canvasId, args.canvasId));
      const active = await db.select().from(schema.workflowRuns)
        .where(and(eq(schema.workflowRuns.canvasId, args.canvasId),
          eq(schema.workflowRuns.status, "running"))).limit(1);
      if (active[0]) {
        return {
          status: "running",
          message: args.fromStart
            ? "工作流正在执行中，不能同时从头重跑：先点「停止」，等当前节点跑完再点「从头运行」"
            : "工作流已经在按顺序执行中",
          remaining: 0,
        };
      }
      // 拓扑排序（Kahn），同层按 x、y 从左到右，贴合画布阅读顺序。
      const indegree = new Map(allNodes.map((n) => [n.id, 0]));
      for (const e of allEdges) indegree.set(e.toNodeId, (indegree.get(e.toNodeId) ?? 0) + 1);
      const byPos = (a: (typeof allNodes)[number], b: (typeof allNodes)[number]) =>
        a.x - b.x || a.y - b.y || a.id - b.id;
      const ready = allNodes.filter((n) => (indegree.get(n.id) ?? 0) === 0).sort(byPos);
      const ordered: typeof allNodes = [];
      while (ready.length) {
        const n = ready.shift()!;
        ordered.push(n);
        for (const e of allEdges.filter((x) => x.fromNodeId === n.id)) {
          const d = (indegree.get(e.toNodeId) ?? 1) - 1;
          indegree.set(e.toNodeId, d);
          if (d === 0) {
            const target = allNodes.find((x) => x.id === e.toNodeId);
            if (target) { ready.push(target); ready.sort(byPos); }
          }
        }
      }
      for (const n of allNodes.filter((x) => !ordered.includes(x)).sort(byPos)) ordered.push(n);
      const executable = ordered.filter((n) =>
        n.type !== "image" && n.type !== "result");
      if (args.fromStart) {
        // 从头重跑：全部可执行节点重新排队（含已完成/失败的），不再跳过
        // 已完成节点——此前只有「跳过已完成」的运行方式，整条跑完后点运行
        // 只会提示没有待执行节点，无法从头再来一遍。
        const busy = executable.find((n) => n.status === "running" || n.status === "pending");
        if (busy) {
          return {
            status: "running",
            message: `节点「${busy.title}」正在执行，等它跑完再点「从头运行」`,
            remaining: 0,
          };
        }
      }
      const queue = (args.fromStart
        ? executable
        : executable.filter((n) =>
            n.status !== "done" && n.status !== "running" && n.status !== "pending"))
        .map((n) => n.id);
      if (!queue.length) {
        return {
          status: "done",
          message: args.fromStart
            ? "画布上没有可执行的节点（只有图片/结果资源节点），没法从头运行"
            : "工作流里没有待执行的节点（已完成的已跳过）；想整条从头重跑，点左下角「从头运行」",
          remaining: 0,
        };
      }
      if (args.fromStart) {
        // 作废停在视频前的旧暂停轮次，并把已完成/失败节点重置待执行
        // （保留旧结果文本与图片，跑到该节点时才覆盖），否则推进时
        // advanceWorkflow 会把 done 节点当已完成跳过，又跑不全。
        await db.update(schema.workflowRuns)
          .set({ status: "cancelled", currentNodeId: null, updatedAt: new Date() })
          .where(and(eq(schema.workflowRuns.canvasId, args.canvasId),
            eq(schema.workflowRuns.status, "paused")));
        await db.update(schema.nodes)
          .set({ status: "idle", updatedAt: new Date() })
          .where(and(inArray(schema.nodes.id, queue),
            inArray(schema.nodes.status, ["done", "failed"])));
      }
      const [run] = await db.insert(schema.workflowRuns).values({
        canvasId: args.canvasId, queue: JSON.stringify(queue.slice(1)),
        currentNodeId: queue[0], status: "running",
      }).returning();
      if (!run) throw new Error("启动工作流失败");
      const first = allNodes.find((n) => n.id === queue[0]);
      try {
        const r = await submitNodeCore(ctx, queue[0]!);
        if (r.status === "failed") {
          await db.update(schema.workflowRuns).set({
            status: "failed", error: `节点「${first?.title ?? ""}」派任务失败，工作流已停下`,
            updatedAt: new Date(),
          }).where(eq(schema.workflowRuns.id, run.id));
          ctx.invalidateQueries();
          return { status: "failed", message: `节点「${first?.title ?? ""}」派任务失败，工作流已停下`, remaining: queue.length - 1 };
        }
      } catch (e) {
        const msg = e instanceof Error ? e.message : "未知错误";
        await db.update(schema.workflowRuns).set({
          status: "failed", error: `节点「${first?.title ?? ""}」执行失败，工作流已停下：${msg}`,
          updatedAt: new Date(),
        }).where(eq(schema.workflowRuns.id, run.id));
        ctx.invalidateQueries();
        return { status: "failed", message: `节点「${first?.title ?? ""}」执行失败，工作流已停下：${msg}`, remaining: queue.length - 1 };
      }
      ctx.invalidateQueries();
      return {
        status: "running",
        message: args.fromStart
          ? `工作流从头开始按顺序执行：先「${first?.title ?? ""}」，共 ${queue.length} 个节点全部重跑（含已完成的），完成后自动接下一个；跑到视频前停下等确认预览`
          : `工作流开始按顺序执行：先「${first?.title ?? ""}」，共 ${queue.length} 个待执行节点，完成后自动接下一个`,
        remaining: queue.length - 1,
      };
    },
  }),

  cancelWorkflow: defineAction({
    description: "停止正在按顺序执行的工作流（当前节点跑完后不再接下一个）。",
    request: z.object({ canvasId: z.number().int() }),
    response: z.object({ ok: z.boolean(), message: z.string() }),
    async handler(ctx, args) {
      requireWrite(ctx);
      const db = ctx.db<typeof schema>();
      const runs = await db.select().from(schema.workflowRuns)
        .where(and(eq(schema.workflowRuns.canvasId, args.canvasId),
          inArray(schema.workflowRuns.status, ["running", "paused"])));
      for (const run of runs) {
        await db.update(schema.workflowRuns)
          .set({ status: "cancelled", currentNodeId: null, updatedAt: new Date() })
          .where(eq(schema.workflowRuns.id, run.id));
      }
      ctx.invalidateQueries();
      return { ok: true, message: runs.length ? "工作流已停止，当前节点跑完后不再接下一个" : "当前没有在跑的工作流" };
    },
  }),

  completeTask: defineAction({
    description: "执行者回填任务结果：结果文本与图片/视频文件（base64 或 $file）；生图/视频任务必须带真实媒体文件，文件自动填入生成节点自己的卡片并显示，只回文本会被拒绝。",
    request: z.object({
      taskId: z.number().int(),
      callbackToken: z.string().max(200).optional(),
      resultText: z.string().max(60000).default(""),
      mediaBase64: z.string().optional(),
      mediaMime: z.string().max(80).optional(),
    }),
    response: z.object({
      ok: z.boolean(), resultNodeId: z.number().nullable(),
      mediaBlobKey: z.string().nullable(), mediaMime: z.string().nullable(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const [task] = await db.select().from(schema.tasks).where(eq(schema.tasks.id, args.taskId));
      if (!task) throw new Error("任务不存在");
      const ownerCall = ctx.viewer?.isOwner === true;
      if (!ownerCall && (!task.callbackToken || args.callbackToken !== task.callbackToken)) {
        throw new Error("回填校验失败：缺少有效的任务令牌");
      }
      if (task.status === "done" || task.status === "failed") throw new Error("任务已结束，不能重复回填");
      const needsImage = task.kind === "image_gen";
      const needsVideo = task.kind === "video";
      let blobKey: string | null = null;
      let mime: string | null = null;
      if (args.mediaBase64) {
        let bytes: Uint8Array;
        try {
          bytes = decodeBase64(args.mediaBase64);
        } catch {
          throw new Error("回填的 mediaBase64 不是有效文件内容：请用 {\"$file\":\"<生成文件在工作区的路径>\"} 传文件，不要传路径字符串或说明文字");
        }
        const sniffed = sniffMediaMime(bytes);
        if (!sniffed) {
          throw new Error("回填的文件不是图片/视频（文件头校验不过）：请用 {\"$file\":\"<生成文件在工作区的路径>\"} 传生成出的图片/视频文件本身");
        }
        if (needsImage && !sniffed.startsWith("image/")) {
          throw new Error(`这是生图任务，回填的却是 ${sniffed}：请传生成出的图片文件`);
        }
        if (needsVideo && !sniffed.startsWith("video/")) {
          throw new Error(`这是视频任务，回填的却是 ${sniffed}：请传生成出的视频文件`);
        }
        mime = sniffed;
        const ext = sniffed.split("/")[1]?.replace("jpeg", "jpg").replace("quicktime", "mov") ?? "bin";
        blobKey = `results/task-${task.id}-${Date.now()}.${ext}`;
        await ctx.blobs.put(blobKey, bytes, { contentType: mime });
      } else if (needsImage || needsVideo) {
        throw new Error(
          `这是${needsImage ? "生图" : "视频"}任务，只回文本不算完成、节点卡片不会显示${needsImage ? "图" : "视频"}：请带 mediaBase64={"$file":"<生成文件在工作区的路径>"} 重新调用 completeTask 回填文件`,
        );
      }
      await db.update(schema.tasks).set({
        status: "done", resultText: args.resultText, error: "",
        ...(blobKey ? { mediaBlobKey: blobKey, mediaMime: mime } : {}),
        updatedAt: new Date(),
      }).where(eq(schema.tasks.id, task.id));
      // 产出只填回生成节点自己的卡片，不再单独出结果卡片；旧任务
      // 带的下游结果卡片顺手合并掉。
      await db.update(schema.nodes).set({
        status: "done", resultText: args.resultText,
        ...(blobKey ? { mediaBlobKey: blobKey, mediaMime: mime } : {}),
        updatedAt: new Date(),
      }).where(eq(schema.nodes.id, task.nodeId));
      try { await mergeResultNodes(ctx, task.canvasId); } catch { /* 合并失败打开画布时再合并 */ }
      ctx.invalidateQueries();
      try { await advanceWorkflow(ctx, task.nodeId, task.canvasId); } catch { /* 推进失败不影响回填 */ }
      return {
        ok: true, resultNodeId: task.nodeId,
        mediaBlobKey: blobKey, mediaMime: mime,
      };
    },
  }),

  failTask: defineAction({
    description: "执行者回填任务失败原因，节点状态同步为失败。",
    request: z.object({ taskId: z.number().int(), callbackToken: z.string().max(200).optional(), error: z.string().trim().min(1).max(2000) }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const [task] = await ctx.db<typeof schema>().select().from(schema.tasks).where(eq(schema.tasks.id, args.taskId));
      if (!task) throw new Error("任务不存在");
      const ownerCall = ctx.viewer?.isOwner === true;
      if (!ownerCall && (!task.callbackToken || args.callbackToken !== task.callbackToken)) {
        throw new Error("回填校验失败：缺少有效的任务令牌");
      }
      await failTaskRow(ctx, args.taskId, args.error);
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),
} satisfies ActionsModule;
