import { integer, real, sqliteTable, text } from "drizzle-orm/sqlite-core";

const ts = (name: string) =>
  integer(name, { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date());

export const canvases = sqliteTable("canvases", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  viewportX: real("viewport_x").notNull().default(0),
  viewportY: real("viewport_y").notNull().default(0),
  viewportScale: real("viewport_scale").notNull().default(1),
  // Last canvas the user opened / ran: page reloads (e.g. while a workflow
  // executes) must land back on it, not on the first canvas ever created.
  lastOpenedAt: integer("last_opened_at", { mode: "timestamp_ms" }),
  createdAt: ts("created_at"),
  updatedAt: ts("updated_at"),
});

export const nodes = sqliteTable("nodes", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  canvasId: integer("canvas_id").notNull(),
  type: text("type", { enum: ["text", "image", "image_gen", "video", "skill", "result"] }).notNull(),
  title: text("title").notNull(),
  description: text("description").notNull().default(""),
  content: text("content").notNull().default(""),
  skill: text("skill").notNull().default(""),
  sourceKind: text("source_kind").notNull().default(""),
  sourceRef: text("source_ref").notNull().default(""),
  libraryItemId: integer("library_item_id"),
  x: real("x").notNull().default(0),
  y: real("y").notNull().default(0),
  width: real("width").notNull().default(280),
  status: text("status", { enum: ["idle", "pending", "running", "done", "failed"] }).notNull().default("idle"),
  resultText: text("result_text").notNull().default(""),
  mediaBlobKey: text("media_blob_key"),
  mediaMime: text("media_mime"),
  createdAt: ts("created_at"),
  updatedAt: ts("updated_at"),
});

export const edges = sqliteTable("edges", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  canvasId: integer("canvas_id").notNull(),
  fromNodeId: integer("from_node_id").notNull(),
  toNodeId: integer("to_node_id").notNull(),
  createdAt: ts("created_at"),
});

export const tasks = sqliteTable("tasks", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  canvasId: integer("canvas_id").notNull(),
  nodeId: integer("node_id").notNull(),
  resultNodeId: integer("result_node_id"),
  kind: text("kind").notNull(),
  status: text("status", { enum: ["pending", "running", "done", "failed"] }).notNull().default("pending"),
  prompt: text("prompt").notNull().default(""),
  upstream: text("upstream").notNull().default(""),
  agentTaskId: text("agent_task_id"),
  callbackToken: text("callback_token"),
  resultText: text("result_text").notNull().default(""),
  mediaBlobKey: text("media_blob_key"),
  mediaMime: text("media_mime"),
  error: text("error").notNull().default(""),
  createdAt: ts("created_at"),
  updatedAt: ts("updated_at"),
});

// Built-in outfit / background / pose library — the only entry point is
// the canvas itself (upload / edit / delete in the picker). Originals and
// thumbnails live in ctx.blobs. Ships empty; users upload their own.
export const libraryItems = sqliteTable("library_items", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  category: text("category", { enum: ["outfit", "background", "pose"] }).notNull(),
  code: text("code").notNull(),
  title: text("title").notNull(),
  description: text("description").notNull().default(""),
  sourcePath: text("source_path").notNull(),
  thumbBlobKey: text("thumb_blob_key"),
  originalBlobKey: text("original_blob_key"),
  mediaMime: text("media_mime"),
  sourceSize: integer("source_size").notNull().default(0),
  sourceMtimeMs: integer("source_mtime_ms").notNull().default(0),
  createdAt: ts("created_at"),
  updatedAt: ts("updated_at"),
});

// One sequential whole-workflow run: queue holds remaining node ids in
// topological order; completeTask advances it one node at a time.
export const workflowRuns = sqliteTable("workflow_runs", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  canvasId: integer("canvas_id").notNull(),
  queue: text("queue").notNull().default("[]"),
  currentNodeId: integer("current_node_id"),
  executedCount: integer("executed_count").notNull().default(0),
  status: text("status", { enum: ["running", "paused", "done", "failed", "cancelled"] })
    .notNull().default("running"),
  error: text("error").notNull().default(""),
  createdAt: ts("created_at"),
  updatedAt: ts("updated_at"),
});

// Retained for migration compatibility; unused by the public build.
export const libraryMeta = sqliteTable("library_meta", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
});
