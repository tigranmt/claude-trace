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

declare module 'claude-code' {
  interface PluginState {
    'session-trace': {
      tasks: Shaped<TraceTask[]>
      stats: Shaped<TraceTaskStats>
      files: Shaped<TraceFile[]>
      skills: Shaped<TraceSkill[]>
      mcp: Shaped<TraceMcp[]>
      cache: Shaped<TraceCache>
      usage: Shaped<TraceUsage>
      expanded: Shaped<string>
      now: Shaped<number>
      notice: Shaped<string>
    }
  }
}
