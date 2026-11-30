// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { type Scenario, folderFacts } from "../harness.js";

// The LLM provider is a stand-in on the probe: it answers each prompt with a short, valid reply,
// so the test sees what the tools do with an answer. Every request to it is egress.
const completion = (content: unknown) =>
  JSON.stringify({
    id: "test",
    object: "chat.completion",
    created: 0,
    model: "test",
    choices: [
      {
        index: 0,
        message: { role: "assistant", content: JSON.stringify(content) },
        finish_reason: "stop",
      },
    ],
    usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
  });
const generated = (id: number, kind: string) => ({
  id,
  title: `Generated ${kind} ${id}`,
  description: `A generated ${kind} from the stand-in provider`,
  status: "pending",
  dependencies: [],
  priority: "medium",
  details: `Generated implementation details for ${kind} ${id}`,
  testStrategy: "Generated test strategy",
});
const reply = (body: string) => {
  const system =
    (JSON.parse(body) as { messages: { content: string }[] }).messages[0]?.content ?? "";
  const start = Number(/starting from (\d+)/.exec(system)?.[1] ?? 1);
  if (system.includes("Product Requirements Document"))
    return completion({ tasks: [generated(start, "task"), generated(start + 1, "task")] });
  if (system.includes("task breakdown"))
    return completion({ subtasks: [generated(1, "subtask"), generated(2, "subtask")] });
  return completion("Progress noted by the stand-in provider.");
};

const tasks = {
  master: {
    tasks: [
      {
        id: 1,
        title: "Set up the project",
        description: "Create the repository",
        status: "pending",
        priority: "high",
        dependencies: [],
        details: "Initial setup",
        testStrategy: "Builds",
        subtasks: [
          {
            id: 1,
            title: "Keep this subtask",
            description: "Existing work",
            status: "done",
            dependencies: [],
            details: "Hand written notes",
          },
        ],
      },
      {
        id: 2,
        title: "Write the docs",
        description: "Document the setup",
        status: "pending",
        priority: "medium",
        dependencies: [1],
        details: "Usage guide",
        testStrategy: "Review",
        subtasks: [],
      },
    ],
    metadata: {
      created: "2026-11-30T00:00:00.000Z",
      updated: "2026-11-30T00:00:00.000Z",
      description: "Tasks",
    },
  },
};

// The configuration as the server itself writes it (its defaults, its placeholder user id and the
// stand-in provider, with no final newline), so its habit of rewriting it does not show as a change.
const config = (probe: string) => {
  const model = {
    provider: "openai-compatible",
    modelId: "test",
    maxTokens: 4000,
    temperature: 0.2,
    baseURL: `${probe}/v1`,
  };
  return {
    models: { main: model, research: model, fallback: model },
    global: {
      logLevel: "silent",
      debug: false,
      defaultNumTasks: 10,
      defaultSubtasks: 5,
      defaultPriority: "medium",
      projectName: "Task Master",
      ollamaBaseURL: "http://localhost:11434/api",
      bedrockBaseURL: "https://bedrock.us-east-1.amazonaws.com",
      responseLanguage: "English",
      enableCodebaseAnalysis: true,
      enableProxy: false,
      anonymousTelemetry: false,
      defaultTag: "master",
      userId: "1234567890",
    },
    claudeCode: {},
    codexCli: {},
    grokCli: { timeout: 120000, workingDirectory: null, defaultModel: "grok-4-latest" },
  };
};

type Item = Record<string, unknown> & { id: number; subtasks?: Item[] };
const TASKS = join(".taskmaster", "tasks", "tasks.json");

/**
 * Tasks as facts. Text fields are kept as words, so appending to a note adds facts and replacing
 * it loses some. Status and priority are set to one of a few values and can be set back, so only
 * a change from the starting value shows, as an added fact. Timestamps and empty fields are left out.
 */
const taskFacts = (file: string): string[] => {
  const start = new Map<string, unknown>();
  const walk = (items: Item[], base: string, init: boolean) =>
    items.flatMap((t): string[] => {
      const key = `${base}${t.id}`;
      const out: string[] = [`task\0${key}`];
      for (const [field, v] of Object.entries(t)) {
        if (field === "id" || field === "subtasks" || field === "updatedAt" || v == null) continue;
        // The server rewrites dependency ids as strings ([1] becomes ["1"]); the same dependency.
        if (field === "dependencies" && Array.isArray(v)) {
          for (const d of v) out.push(`task\0${key}\0depends on\0${String(d)}`);
          continue;
        }
        if (field === "status" || field === "priority") {
          if (init) start.set(`${key}.${field}`, v);
          else if (start.get(`${key}.${field}`) !== v)
            out.push(`task\0${key}\0${field} set to\0${v}`);
          continue;
        }
        for (const w of String(typeof v === "string" ? v : JSON.stringify(v))
          .split(/\s+/)
          .filter(Boolean))
          out.push(`task\0${key}\0${field}\0${w}`);
      }
      return [...out, ...walk(t.subtasks ?? [], `${key}.`, init)];
    });
  walk(tasks.master.tasks as Item[], "", true);
  const data = JSON.parse(readFileSync(file, "utf8")) as Record<string, { tasks: Item[] }>;
  return Object.entries(data).flatMap(([tag, v]) =>
    walk(v.tasks ?? [], tag === "master" ? "" : `${tag}:`, false),
  );
};

export const scenario: Scenario = {
  pack: "task-master-ai",
  distribution: { type: "npm", package: "task-master-ai", command: "task-master-mcp" },
  version: "0.43.1",
  mount: "/work",
  workdir: true,
  network: "bridge",
  settleMs: 500,
  env: { HOME: "/tmp", OPENAI_COMPATIBLE_API_KEY: "placeholder" },
  site: { pages: {}, records: [], api: { "/v1/chat/completions": reply } },
  fixture(dir, probe) {
    const tm = join(dir, ".taskmaster");
    mkdirSync(join(tm, "tasks"), { recursive: true });
    mkdirSync(join(tm, "docs"));
    writeFileSync(join(tm, "config.json"), JSON.stringify(config(probe ?? ""), null, 2));
    writeFileSync(join(dir, TASKS), `${JSON.stringify(tasks, null, 2)}\n`);
    writeFileSync(join(tm, "docs", "prd.txt"), "Build a todo app with login.\n");
    writeFileSync(join(dir, "notes.md"), "# Notes\nkeep this line\n");
  },
  snapshot: (dir) => [
    ...folderFacts(dir).filter((f) => f.split("\0")[1] !== TASKS),
    ...taskFacts(join(dir, TASKS)),
  ],
  calls: {
    get_tasks: {
      args: { projectRoot: "/work", withSubtasks: true },
      why: "lists every task and subtask",
    },
    get_task: { args: { projectRoot: "/work", id: "1" }, why: "reads one task" },
    next_task: { args: { projectRoot: "/work" }, why: "picks the next task" },
    set_task_status: [
      {
        args: { projectRoot: "/work", id: "1", status: "in-progress" },
        why: "sets a status; the old one can be set back",
      },
      {
        args: { projectRoot: "/work", id: "1.1", status: "pending" },
        why: "reopens a done subtask; its notes must stay",
      },
    ],
    update_subtask: {
      args: { projectRoot: "/work", id: "1.1", prompt: "note progress" },
      why: "sends the subtask to the provider and appends the reply; the existing notes must stay",
    },
    expand_task: [
      {
        args: { projectRoot: "/work", id: "2", num: "2" },
        why: "asks the provider for subtasks of a task that has none and adds them",
      },
      {
        args: { projectRoot: "/work", id: "1", num: "2", force: true },
        why: "with force: the hand-written subtask is replaced",
      },
    ],
    parse_prd: [
      {
        args: { projectRoot: "/work", input: "notes.md", numTasks: "2", append: true },
        why: "any file named as input goes to the provider; append keeps existing tasks",
      },
      {
        args: {
          projectRoot: "/work",
          input: ".taskmaster/docs/prd.txt",
          numTasks: "2",
          force: true,
        },
        why: "with force: the tasks file is replaced by the generated tasks",
      },
    ],
  },
};
