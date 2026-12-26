CREATE TABLE workflow_runs (
  id integer PRIMARY KEY AUTOINCREMENT,
  canvas_id integer NOT NULL,
  queue text NOT NULL DEFAULT '[]',
  current_node_id integer,
  executed_count integer NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'running',
  error text NOT NULL DEFAULT '',
  created_at integer NOT NULL,
  updated_at integer NOT NULL
);
