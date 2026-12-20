/** One finished tool call ("task"). */
export type TraceTask = {
  id: string
  tool: string
  /** One-line summary for the list. */
  summary: string
  /** The complete command / input, as copied. */
  full: string
  /** Language hint for the code view. */
  lang: string
  startedAt: number
  durationMs: number
  isError: boolean
  agentId?: string
  /** What the assistant wrote just before the call: its stated reason for it. Absent when it wrote nothing. */
  intent?: string
  /** The user's message that started the turn the call belongs to. */
  request?: string
}

export type TraceTaskStats = {
  count: number
  totalMs: number
  errors: number
  running: number
}

export type TraceFile = {
  path: string
  /** read | edit | write | exec, latest first, deduplicated. */
  ops: string[]
  lastAt: number
  count: number
  isScript: boolean
}

export type TraceSkill = {
  name: string
  count: number
  lastAt: number
  source: string
}

export type TraceMcp = {
  server: string
  calls: number
  errors: number
  totalMs: number
  lastAt: number
  tools: string[]
}

export type TraceCache = {
  requests: number
  input: number
  read: number
  write: number
  output: number
  /** Last request's numbers. */
  lastAt: number
  lastInput: number
  lastRead: number
  lastWrite: number
  /** 1h TTL seen on writes. */
  isLongTtl: boolean
  /** Hit % of the last 32 requests, oldest first. */
  history: number[]
  model: string
}

/**
 * Everything the main thread sent to one model this session. Cost is an
 * estimate from the token counts and the model's list price; `unpriced` is
 * set when no price is known for the model, and then `costUsd` leaves it out.
 */
export type TraceModelUse = {
  model: string
  requests: number
  input: number
  read: number
  write: number
  /** The part of `write` that was the 1h cache TTL. */
  write1h: number
  output: number
  costUsd: number
  unpriced: boolean
  /** When the model last answered. The model with the latest one is the current model. */
  lastAt: number
}

/** One model's cost as Claude Code counts it against ours, when the two disagree too much. */
export type TracePriceCheck = {
  model: string
  /** Claude Code's dollars for the requests compared. */
  ccUsd: number
  /** The same requests at our list prices. */
  ourUsd: number
  /** Claude Code's figure over ours. */
  ratio: number
  /** True when the ratio is outside the tolerance: the list price here may be out of date. */
  stale: boolean
}

export type TraceCategory = { name: string; tokens: number; kind: string }

export type TraceUsage = {
  updatedAt: number
  startedAt: number
  categories: TraceCategory[]
  totalTokens: number
  maxTokens: number
  percent: number
  model: string
  costUsd?: number
  hasUnknownPrice?: boolean
  transcriptPath: string
  transcriptBytes: number
  platform: string
}

/** One failed (or declined) tool call, kept for investigation. */
export type TraceFailure = {
  id: string
  tool: string
  summary: string
  full: string
  lang: string
  startedAt: number
  /** One line: the exit code and the first line of its error. */
  reason: string
  /** The complete error text, as the transcript stored it. */
  detail: string
  agentId?: string
}

/** One subagent run, read from `<session>/subagents/agent-<id>.{meta.json,jsonl}`. */
export type TraceAgent = {
  id: string
  type: string
  description: string
  model: string
  isBuiltIn: boolean
  isFinished: boolean
  startedAt: number
  endedAt: number
  /** Tool calls the agent made, by tool, most used first. */
  tools: { name: string; count: number }[]
  toolCalls: number
  requests: number
  /** Its context size: the last request's input (all kinds) + output tokens. */
  tokens: number
  /** Its complete transcript. */
  transcript: string
  /** Its definition file (`.claude/agents/<type>.md`), when it is a custom agent. */
  definition?: string
}

declare module 'claude-code' {
  interface PluginState {
    'cc-trace': {
      tasks: Shaped<TraceTask[]>
      stats: Shaped<TraceTaskStats>
      files: Shaped<TraceFile[]>
      skills: Shaped<TraceSkill[]>
      mcp: Shaped<TraceMcp[]>
      cache: Shaped<TraceCache>
      models: Shaped<TraceModelUse[]>
      usage: Shaped<TraceUsage>
      expanded: Shaped<string>
      now: Shaped<number>
      notice: Shaped<string>
      /** Says what the history read at load left out, when a transcript was too large to read whole. */
      historyNote: Shaped<string>
      agents: Shaped<TraceAgent[]>
      failures: Shaped<TraceFailure[]>
      /** Per model, Claude Code's cost against ours, for the models that were comparable. */
      prices: Shaped<TracePriceCheck[]>
    }
  }
}
