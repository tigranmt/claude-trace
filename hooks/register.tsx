import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, RenderChildren } from 'claude-code'

import type {
  TraceAgent,
  TraceCache,
  TraceCategory,
  TraceFailure,
  TraceFile,
  TraceMcp,
  TraceModelUse,
  TraceSkill,
  TracePriceCheck,
  TraceTask,
  TraceTaskStats,
  TraceUsage,
} from '../types'
import {
  C,
  EMPTY_CACHE,
  EMPTY_STATS,
  SERIES,
  type AgentAcc,
  type FileOp,
  type Platform,
  type TaskRecord,
  type UsageRow,
  addAgentLines,
  addModelUse,
  addStats,
  addUsage,
  agentStats,
  PRICES_AS_OF,
  currentModel,
  mergeModels,
  priceCheck,
  turnsCost,
  argsOf,
  baseName,
  bumpMcp,
  bumpSkill,
  bytesOf,
  describeTask,
  dirName,
  durColor,
  fmtAgo,
  fmtBytes,
  fmtMs,
  fmtTok,
  fmtUsd,
  heatOf,
  hitRate,
  isExecutablePath,
  joinPath,
  mcpSplit,
  mergeCache,
  mergeFailures,
  mergeFiles,
  mergeMcp,
  mergeSkills,
  mergeStats,
  mergeTasks,
  newAgentAcc,
  parseTranscript,
  pathsOf,
  pct,
  pushTop,
  openDirArgv,
  revealArgv,
  spark,
  fit,
  toolLabel,
  touchFile,
  trimMiddle,
  readLinesFrom,
  type ReadLinesOptions,
  MAX_FAILURES,
  failureReason,
  pushFailure,
  HISTORY,
  MAX_AGENTS,
  MAX_FILES,
  MAX_MCP,
  MAX_SKILLS,
  TOP_TASKS,
  shortModel,
  subagentsDir,
} from './lib'

const PANE = 'cc-trace'
// Columns the arrow and the rank ("▸ #10") get, plus a gap.
const RANK_W = 7
// How much of a transcript is read: the main one, and each subagent's.
const MAIN_LIMIT = 48 * 1024 * 1024
const SUB_LIMIT = 16 * 1024 * 1024
const MAX_SUB_FILES = 30

// Bump a tag when that value's fields change: old stored values are then
// read as the initial value instead of a stale shape.
const tasksA = atom({ plugin: 'cc-trace', key: 'tasks' } as const, [], { shape: 'tasks-2' })
const statsA = atom({ plugin: 'cc-trace', key: 'stats' } as const, EMPTY_STATS, { shape: 'stats-1' })
const filesA = atom({ plugin: 'cc-trace', key: 'files' } as const, [], { shape: 'files-2' })
const skillsA = atom({ plugin: 'cc-trace', key: 'skills' } as const, [], { shape: 'skills-1' })
const mcpA = atom({ plugin: 'cc-trace', key: 'mcp' } as const, [], { shape: 'mcp-1' })
const cacheA = atom({ plugin: 'cc-trace', key: 'cache' } as const, EMPTY_CACHE, { shape: 'cache-1' })
const modelsA = atom({ plugin: 'cc-trace', key: 'models' } as const, [] as TraceModelUse[], { shape: 'models-1' })
const usageA = atom({ plugin: 'cc-trace', key: 'usage' } as const, undefined as unknown as TraceUsage, {
  shape: 'usage-1',
})
const expandedA = atom({ plugin: 'cc-trace', key: 'expanded' } as const, '', { shape: 'expanded-1' })
const nowA = atom({ plugin: 'cc-trace', key: 'now' } as const, 0, { shape: 'now-1' })
const noticeA = atom({ plugin: 'cc-trace', key: 'notice' } as const, '', { shape: 'notice-1' })
const historyNoteA = atom({ plugin: 'cc-trace', key: 'historyNote' } as const, '', { shape: 'history-note-1' })
const agentsA = atom({ plugin: 'cc-trace', key: 'agents' } as const, [], { shape: 'agents-1' })
const failuresA = atom({ plugin: 'cc-trace', key: 'failures' } as const, [], { shape: 'failures-1' })
const pricesA = atom({ plugin: 'cc-trace', key: 'prices' } as const, [] as TracePriceCheck[], { shape: 'prices-1' })

/** Everything the cards show but the context, the agents and the usage figures. */
type Summary = {
  tasks: TraceTask[]
  failures: TraceFailure[]
  stats: TraceTaskStats
  files: TraceFile[]
  mcp: TraceMcp[]
  skills: TraceSkill[]
  cache: TraceCache
  models: TraceModelUse[]
}

const emptySummary = (): Summary => ({
  tasks: [],
  failures: [],
  stats: { ...EMPTY_STATS },
  files: [],
  mcp: [],
  skills: [],
  cache: EMPTY_CACHE,
  models: [],
})

// Module state: lost on reload, which re-reads the transcript anyway.
let loadAt = Number.POSITIVE_INFINITY
let platform: Platform = 'unknown'
let transcriptPath = ''
let sessionCwd = ''
let configRoot = ''
// What the transcript held before this load, read once (and again on ⟳).
let history: Summary | undefined
let historyPath = ''
// What happened since this load: bounded summaries, never the calls themselves.
let live = emptySummary()
// Tool calls running now, by id: the "running" figure is its size.
const inFlight = new Set<string>()
// Subagent transcripts read so far, by id, read on from `end` as they grow.
const agentCache = new Map<
  string,
  { size: number; end: number; acc: AgentAcc; meta: Record<string, unknown>; agent: TraceAgent }
>()
// Agents seen this session, and for each one whose requests all went to one model: what it cost by
// Claude Code and at our prices. Kept after an agent leaves the list, so its cost is not lost.
const seenAgents = new Set<string>()
const agentPrices = new Map<string, { model: string; ccUsd: number; ourUsd: number }>()
let timers: { cancel: () => void }[] = []

/**
 * Runs `fn` after every earlier call has finished, so a live tool call and a
 * rebuild of the pane never interleave their reads and writes of the values.
 */
let chain: Promise<unknown> = Promise.resolve()
function serial<T>(fn: () => Promise<T>): Promise<T> {
  const p = chain.then(fn, fn)
  chain = p.catch(() => undefined)
  return p
}

// ---------------------------------------------------------------- recording

async function resolveFiles($: EngineInterface, rec: TaskRecord): Promise<FileOp[]> {
  const out: FileOp[] = []
  for (const { path, op } of pathsOf(rec.tool, rec.args)) {
    const abs = joinPath(rec.cwd, path)
    try {
      const st = await $.fs.stat(abs, { resolve: true })
      if (st.kind !== 'file') continue
      const real = st.realPath ?? abs
      out.push({ path: real, op, isScript: op === 'exec' || isExecutablePath(real) })
    } catch {
      // From the shell, a word that names no file is a pattern, a line range
      // or the like: not something it touched. From Read/Write/Edit, the file
      // was real when the tool ran (it may have moved since).
      const isShell = rec.tool === 'Bash' || rec.tool === 'PowerShell'
      if (!isShell && (op === 'read' || op === 'write' || op === 'edit')) {
        out.push({ path: abs, op, isScript: isExecutablePath(abs) })
      }
    }
  }
  return out
}

/** What a failed call's result says, as text. */
function failMessage(result: unknown): string {
  const r = (result ?? {}) as { text?: unknown; deny?: unknown }
  if (typeof r.text === 'string') return r.text
  if (typeof r.deny === 'string') return r.deny
  return ''
}

function failureOf(rec: TaskRecord): TraceFailure {
  const d = describeTask(rec.tool, rec.args)
  const error = rec.error ?? ''
  return {
    id: rec.id,
    tool: rec.tool,
    summary: d.summary,
    full: d.full,
    lang: d.lang,
    startedAt: rec.startedAt,
    reason: failureReason(error),
    detail: error.slice(0, 2000),
    agentId: rec.agentId,
  }
}

function taskOf(rec: TaskRecord): TraceTask {
  const d = describeTask(rec.tool, rec.args)
  return {
    id: rec.id,
    tool: rec.tool,
    summary: d.summary,
    full: d.full,
    lang: d.lang,
    startedAt: rec.startedAt,
    durationMs: rec.durationMs,
    isError: rec.isError,
    agentId: rec.agentId,
    intent: rec.intent,
    request: rec.request,
  }
}

/** Adds one finished call to a summary. */
function addTask(s: Summary, rec: TaskRecord, files: FileOp[]): Summary {
  const at = rec.startedAt + rec.durationMs
  return {
    ...s,
    tasks: pushTop(s.tasks, taskOf(rec)),
    stats: addStats(s.stats, rec),
    failures: rec.isError ? pushFailure(s.failures, failureOf(rec)) : s.failures,
    files: files.reduce((acc, f) => touchFile(acc, f, at), s.files),
    mcp: mcpSplit(rec.tool) ? bumpMcp(s.mcp, rec.tool, rec.durationMs, rec.isError, rec.startedAt) : s.mcp,
  }
}

async function setRunning($: EngineInterface) {
  await update($, statsA, s => ({ ...(s ?? EMPTY_STATS), running: inFlight.size }))
}

/** Writes history + live to the values the pane draws. Call inside `serial`. */
async function publish($: EngineInterface) {
  const h = history ?? emptySummary()
  await update($, tasksA, () => mergeTasks(h.tasks, live.tasks))
  await update($, failuresA, () => mergeFailures(h.failures, live.failures))
  await update($, statsA, () => mergeStats(h.stats, live.stats, inFlight.size))
  await update($, filesA, () => mergeFiles(h.files, live.files))
  await update($, mcpA, () => mergeMcp(h.mcp, live.mcp))
  await update($, skillsA, () => mergeSkills(h.skills, live.skills))
  await update($, cacheA, () => mergeCache(h.cache, live.cache))
  await update($, modelsA, () => mergeModels(h.models, live.models))
}

/** A file's bytes from `from` to `size`, as whole lines of text, read in pieces. */
function readText(
  $: EngineInterface,
  path: string,
  from: number,
  size: number,
  opts?: ReadLinesOptions,
): Promise<{ text: string; end: number }> {
  return readLinesFrom(
    async (offset, length) => bytesOf((await $.fs.read(path, { as: 'bytes', offset, length })).base64),
    from,
    size,
    opts,
  )
}

/** The end of a transcript is enough for one call's cue: its text is written just before the call. */
const CUE_TAIL = 512 * 1024

/**
 * What the assistant wrote before a call and the request that started its turn,
 * read from the end of the transcript that holds the call (the session's, or
 * the subagent's). Empty when the transcript does not show the call (yet).
 */
async function cueOf(
  $: EngineInterface,
  id: string,
  agentId?: string,
): Promise<{ intent?: string; request?: string }> {
  try {
    // Loaded mid-session (a plugin reload), no session start has set the path yet.
    if (!transcriptPath) transcriptPath = (await $.session.info()).transcriptPath ?? ''
    if (!transcriptPath) return {}
    let path = transcriptPath
    if (agentId) {
      const dir = subagentsDir(transcriptPath)
      const sep = dir.includes('\\') && !dir.includes('/') ? '\\' : '/'
      path = `${dir}${sep}agent-${agentId}.jsonl`
    }
    const size = (await $.fs.stat(path)).size
    const { text } = await readText($, path, Math.max(0, size - CUE_TAIL), size)
    const p = parseTranscript(text)
    const hit = p.tasks.find(t => t.id === id) ?? p.pending.find(t => t.id === id)
    return hit ? { intent: hit.intent, request: hit.request } : {}
  } catch {
    return {}
  }
}

/**
 * Reads what happened before this load from the session's transcript and its
 * subagents' transcripts. Only their ends are read when they are very large:
 * `note` then says what was left out.
 */
async function readHistory($: EngineInterface, size: number): Promise<{ summary: Summary; note: string }> {
  const offset = Math.max(0, size - MAIN_LIMIT)
  const parsed = parseTranscript((await readText($, transcriptPath, offset, size)).text, loadAt)
  const tasks = [...parsed.tasks]
  const skills = [...parsed.skills]
  let cut = offset > 0
  let skippedAgents = 0

  // Subagents' own tool calls live in their transcripts, not the main one.
  try {
    const dir = subagentsDir(transcriptPath)
    const sep = dir.includes('\\') && !dir.includes('/') ? '\\' : '/'
    const all = (await $.fs.list(dir)).filter(f => /^agent-.+\.jsonl$/.test(f.name)).sort((a, b) => b.mtimeMs - a.mtimeMs)
    skippedAgents = Math.max(0, all.length - MAX_SUB_FILES)
    for (const f of all.slice(0, MAX_SUB_FILES)) {
      const agentId = f.name.slice(6, -6)
      const path = `${dir}${sep}${f.name}`
      const subSize = (await $.fs.stat(path)).size
      const from = Math.max(0, subSize - SUB_LIMIT)
      if (from > 0) cut = true
      const sub = parseTranscript((await readText($, path, from, subSize)).text, loadAt)
      for (const t of sub.tasks) tasks.push({ ...t, agentId })
      skills.push(...sub.skills)
    }
  } catch {
    // No subagents folder yet.
  }
  tasks.sort((a, b) => a.startedAt + a.durationMs - (b.startedAt + b.durationMs))

  // Resolve files only for the most recent tasks that could touch any.
  const touching = tasks.filter(t => pathsOf(t.tool, t.args).length > 0).slice(-60)
  const filesById = new Map<string, FileOp[]>()
  for (const t of touching) filesById.set(t.id, await resolveFiles($, t))

  let summary = emptySummary()
  for (const t of tasks) summary = addTask(summary, t, filesById.get(t.id) ?? [])
  for (const s of skills.sort((a, b) => a.at - b.at)) summary.skills = bumpSkill(summary.skills, s.name, s.at, s.source)
  for (const u of parsed.usage) {
    summary.cache = addUsage(summary.cache, u.usage, u.at)
    summary.models = addModelUse(summary.models, u.usage, u.at)
  }

  const notes = [
    cut ? 'only the last part of a very large transcript was read' : '',
    skippedAgents ? `the ${skippedAgents} oldest subagent transcript${skippedAgents === 1 ? ' was' : 's were'} not read` : '',
  ].filter(Boolean)
  const note = notes.length ? `History before this load is partial: ${notes.join('; ')}.` : ''
  return { summary, note }
}

/**
 * Rebuilds every value from the transcript (read once per load, again when
 * `force`), then adds what this load saw live.
 */
async function backfill($: EngineInterface, force = false) {
  try {
    const info = await $.session.info()
    transcriptPath = info.transcriptPath
    configRoot = info.configRoot ?? ''
    platform = (info.platform ?? 'unknown') as Platform
    if (!transcriptPath) return
    // A new session has a transcript path before the file exists: Claude Code
    // writes it with the first message. No file yet means no history to read;
    // what happens from now on is recorded live.
    let st: Awaited<ReturnType<typeof $.fs.stat>>
    try {
      st = await $.fs.stat(transcriptPath)
    } catch {
      await update($, noticeA, () => '')
      return
    }
    if (force || !history || historyPath !== transcriptPath) {
      const r = await readHistory($, st.size)
      history = r.summary
      historyPath = transcriptPath
      await update($, historyNoteA, () => r.note)
    }
    await update($, noticeA, () => '')
    await serial(() => publish($))
  } catch (err) {
    await update($, noticeA, () => `Could not read the transcript: ${String(err)}`)
  }
}

async function refreshUsage($: EngineInterface) {
  try {
    const u = await $.session.usage({ breakdown: 'summary' })
    const b = u.context.breakdown
    const categories: TraceCategory[] = (b?.categories ?? [])
      .filter(c => c.kind === 'used' || c.kind === 'free' || c.kind === 'buffer')
      .map(c => ({ name: c.name, tokens: c.tokens, kind: c.kind }))
    let bytes = 0
    if (transcriptPath) {
      try {
        bytes = (await $.fs.stat(transcriptPath)).size
      } catch {
        bytes = 0
      }
    }
    const value: TraceUsage = {
      updatedAt: await $.clock.now(),
      startedAt: u.startedAt,
      categories,
      totalTokens: b?.totalTokens ?? u.context.tokens ?? 0,
      maxTokens: b?.rawMaxTokens ?? u.context.window,
      percent: b?.percentage ?? u.context.percent ?? 0,
      model: b?.model ?? '',
      costUsd: u.cost?.usd,
      hasUnknownPrice: u.cost?.hasUnknownPrice === true,
      transcriptPath,
      transcriptBytes: bytes,
      platform,
    }
    await update($, usageA, () => value)
    await checkPrices($, u.cost?.usd, u.cost?.hasUnknownPrice === true)
  } catch {
    // The figures stay as last read.
  }
}

/**
 * Compares Claude Code's cost with ours, model by model, and keeps the models whose list
 * price looks stale. A subagent's requests each name their model, so its figure is exact
 * when it used one model. The main thread is compared only when it used one model and no
 * agent has run: then Claude Code's session figure is all its own.
 */
async function checkPrices($: EngineInterface, usd: number | undefined, unknownPrice: boolean) {
  try {
    for (const a of await $.agent.list()) {
      seenAgents.add(a.id)
      const models = new Set((a.usage ?? []).map(t => t.model))
      const model = models.size === 1 ? [...models][0] : undefined
      const ourUsd = model && a.usage ? turnsCost(model, a.usage) : undefined
      if (!a.cost || a.cost.hasUnknownPrice || model === undefined || ourUsd === undefined) {
        agentPrices.delete(a.id)
        continue
      }
      agentPrices.set(a.id, { model, ccUsd: a.cost.usd, ourUsd })
    }
    const samples = new Map<string, { cc: number; ours: number }>()
    const add = (model: string, cc: number, ours: number) => {
      const old = samples.get(model) ?? { cc: 0, ours: 0 }
      samples.set(model, { cc: old.cc + cc, ours: old.ours + ours })
    }
    for (const p of agentPrices.values()) add(p.model, p.ccUsd, p.ourUsd)
    const rows = await read($, modelsA)
    if (seenAgents.size === 0 && usd !== undefined && !unknownPrice && rows?.length === 1 && !rows[0].unpriced) {
      add(rows[0].model, usd, rows[0].costUsd)
    }
    const checks: TracePriceCheck[] = []
    for (const [model, s] of samples) {
      const c = priceCheck(model, s.cc, s.ours)
      if (c) checks.push(c)
    }
    await update($, pricesA, () => checks)
  } catch {
    // The checks stay as last made.
  }
}

// ---------------------------------------------------------------- agents

async function findDefinition($: EngineInterface, type: string): Promise<string | undefined> {
  if (!type || type.includes(':')) return undefined // built in, or a plugin's agent
  const roots = [sessionCwd && joinPath(sessionCwd, '.claude'), configRoot].filter(Boolean)
  for (const root of roots) {
    const path = joinPath(root, `agents/${type}.md`)
    try {
      if ((await $.fs.stat(path)).kind === 'file') return path
    } catch {
      // not there
    }
  }
  return undefined
}

let isScanning = false
let isRescanAsked = false

/**
 * Reads the subagents this session ran from their files on disk. A finished
 * agent whose transcript has not changed is not read again; a running one is
 * read on from where the last scan stopped. Overlapping calls run one after
 * the other.
 */
async function scanAgents($: EngineInterface) {
  if (isScanning) {
    isRescanAsked = true
    return
  }
  isScanning = true
  try {
    do {
      isRescanAsked = false
      await scanAgentsOnce($)
    } while (isRescanAsked)
  } finally {
    isScanning = false
  }
}

async function scanAgentsOnce($: EngineInterface) {
  try {
    if (!transcriptPath) return
    const dir = subagentsDir(transcriptPath)
    let entries: Awaited<ReturnType<typeof $.fs.list>>
    try {
      entries = await $.fs.list(dir)
    } catch {
      return // no subagent has run yet
    }
    const sep = dir.includes('\\') && !dir.includes('/') ? '\\' : '/'
    const byName = new Map(entries.map(f => [f.name, f]))
    // The most recently written transcripts: enough to fill the card, running ones included.
    const found = entries
      .map(f => /^agent-(.+)\.meta\.json$/.exec(f.name)?.[1])
      .filter((id): id is string => !!id && byName.has(`agent-${id}.jsonl`))
      .sort((a, b) => (byName.get(`agent-${b}.jsonl`)?.mtimeMs ?? 0) - (byName.get(`agent-${a}.jsonl`)?.mtimeMs ?? 0))
      .slice(0, MAX_AGENTS * 2)
    const agents: TraceAgent[] = []
    for (const id of found) {
      const transcript = `${dir}${sep}agent-${id}.jsonl`
      let size = 0
      try {
        size = (await $.fs.stat(transcript)).size
      } catch {
        continue
      }
      const cached = agentCache.get(id)
      if (cached && cached.size === size && cached.agent.isFinished) {
        agents.push(cached.agent)
        continue
      }
      let meta = cached?.meta ?? {}
      if (!cached || meta.finished !== true) {
        try {
          meta = JSON.parse(await $.fs.read(`${dir}${sep}agent-${id}.meta.json`)) as Record<string, unknown>
        } catch {
          // keep what was read before
        }
      }
      const isFinished = meta.finished === true
      if (cached && cached.size === size && cached.agent.isFinished === isFinished) {
        agents.push(cached.agent)
        continue
      }
      // A running agent's last line may be half written: wait for its line break.
      // A finished agent's file is complete, so its last line counts with or without one.
      let acc: AgentAcc
      let end: number
      if (cached && size >= cached.end) {
        const r = await readText($, transcript, cached.end, size, { atLineStart: true, wholeLinesOnly: !isFinished })
        acc = addAgentLines(cached.acc, r.text)
        end = r.end
      } else {
        const r = await readText($, transcript, Math.max(0, size - SUB_LIMIT), size, { wholeLinesOnly: !isFinished })
        acc = addAgentLines(newAgentAcc(), r.text)
        end = r.end
      }
      const stats = agentStats(acc)
      const type = String(meta.agentType ?? 'agent')
      const isBuiltIn = meta.isBuiltIn === true
      const agent: TraceAgent = {
        id,
        type,
        description: String(meta.description ?? ''),
        model: stats.model || String(meta.model ?? ''),
        isBuiltIn,
        isFinished,
        startedAt: stats.startedAt,
        endedAt: stats.endedAt,
        tools: stats.tools.slice(0, 8),
        toolCalls: stats.toolCalls,
        requests: stats.requests,
        tokens: stats.tokens,
        transcript,
        definition: isBuiltIn ? undefined : cached ? cached.agent.definition : await findDefinition($, type),
      }
      agentCache.set(id, { size, end, acc, meta, agent })
      agents.push(agent)
    }
    // Forget agents whose files are gone or no longer among the most recent.
    const kept = new Set(found)
    for (const id of agentCache.keys()) if (!kept.has(id)) agentCache.delete(id)
    agents.sort((a, b) => b.startedAt - a.startedAt)
    await update($, agentsA, () => agents.slice(0, MAX_AGENTS))
  } catch {
    // The list stays as last read.
  }
}

// ---------------------------------------------------------------- refresh

let isRefreshing = false

/** The ⟳ button: rebuilds every value from the session's files and the engine's figures. */
async function refreshAll($: EngineInterface) {
  if (isRefreshing) return
  isRefreshing = true
  try {
    await update($, noticeA, () => '')
    await backfill($, true)
    await refreshUsage($)
    await scanAgents($)
    const t = await $.clock.now()
    await update($, nowA, () => t)
    $.ui.toast('Claude Trace refreshed')
  } finally {
    isRefreshing = false
  }
}

// ---------------------------------------------------------------- OS actions

async function run($: EngineInterface, argv: string[]): Promise<boolean> {
  try {
    const r = await $.process.run(argv, { timeoutMs: 10_000 })
    // explorer.exe exits 1 even when it opened the window.
    return r.exitCode === 0 || argv[0] === 'explorer.exe'
  } catch {
    return false
  }
}

async function osPath($: EngineInterface, path: string): Promise<string> {
  if (platform !== 'wsl') return path
  try {
    const r = await $.process.run(['wslpath', '-w', path])
    return r.stdout.trim() || path
  } catch {
    return path
  }
}

async function exists($: EngineInterface, path: string): Promise<boolean> {
  try {
    await $.fs.stat(path)
    return true
  } catch {
    return false
  }
}

/**
 * Opens the file manager at `path`, always the complete path (the list only
 * draws a shortened copy). A file that is gone (moved, renamed, deleted)
 * opens its nearest folder that still exists instead.
 */
async function reveal($: EngineInterface, path: string) {
  if (await exists($, path)) {
    let ok = await run($, revealArgv(platform, await osPath($, path)))
    if (!ok && (platform === 'linux' || platform === 'unknown')) {
      ok = await run($, ['gio', 'open', dirName(path)])
    }
    $.ui.toast(ok ? `Opened the folder of ${baseName(path)}` : `Could not open the folder of ${baseName(path)}`)
    return
  }
  let dir = dirName(path)
  while (dir !== dirName(dir) && !(await exists($, dir))) dir = dirName(dir)
  const ok = (await exists($, dir)) && (await run($, openDirArgv(platform, await osPath($, dir))))
  $.ui.toast(
    ok
      ? `${baseName(path)} no longer exists; opened ${baseName(dir) || dir}, the nearest folder that does`
      : `${baseName(path)} no longer exists, nor any folder above it`,
  )
}

async function copy($: EngineInterface, text: string, surface: Parameters<EngineInterface['ui']['copy']>[0]['surface'], what: string) {
  const r = await $.ui.copy({ text, surface })
  $.ui.toast(r.isCopied ? `Copied ${what}` : `Copy failed (${'reason' in r ? String(r.reason) : 'unknown'})`)
}

// ---------------------------------------------------------------- register

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    loadAt = await $.clock.now()
    sessionCwd = e.cwd ?? ''
    history = undefined
    historyPath = ''
    live = emptySummary()
    inFlight.clear()
    agentCache.clear()
    seenAgents.clear()
    agentPrices.clear()
    // A "running" figure stored by an earlier load (one that stopped mid-call) is stale.
    await setRunning($)
    await $.command.register({
      name: 'trace',
      description: 'Open the Claude Trace pane (live session tracer)',
    })
    void $.ui.open({ id: PANE, title: 'Claude Trace' })
    // Never two sets of timers, should the session start again in this load.
    for (const t of timers) t.cancel()
    timers = [
      $.clock.after(10, () => {
        void backfill($)
          .then(() => refreshUsage($))
          .then(() => scanAgents($))
      }),
      $.clock.every(5_000, () => {
        void $.clock.now().then(t => update($, nowA, () => t))
      }),
      $.clock.every(20_000, () => {
        void refreshUsage($)
        void scanAgents($)
      }),
    ]
    return next(e)
  })

  on('command.run', { command: 'trace' }, async $ => {
    await $.ui.open({ id: PANE, title: 'Claude Trace' })
    void refreshUsage($)
    return { text: 'Claude Trace pane opened.' }
  })

  // The middleman: every tool call passes through here and is timed.
  on('tool.call', async ($, e, next) => {
    const startedAt = await $.clock.now()
    // The folder the call runs in now (after a `cd`, or a subagent's own), for relative paths.
    let cwd = sessionCwd
    try {
      cwd = (await $.session.cwd()) || sessionCwd
    } catch {
      // the session's start folder
    }
    inFlight.add(e.tool_use_id)
    await setRunning($)
    let result: Awaited<ReturnType<typeof next>> | undefined
    try {
      result = await next(e)
      return result
    } finally {
      inFlight.delete(e.tool_use_id)
      try {
        const end = await $.clock.now()
        const raw = e as unknown as Record<string, unknown>
        const cue = await cueOf($, e.tool_use_id, e.agentId)
        const rec: TaskRecord = {
          id: e.tool_use_id,
          tool: String(e.tool),
          args: argsOf(raw),
          startedAt,
          durationMs: end - startedAt,
          isError: !result || result.isError === true || typeof result.deny === 'string',
          agentId: e.agentId,
          cwd,
          error: failMessage(result),
          intent: cue.intent,
          request: cue.request,
        }
        const files = await resolveFiles($, rec)
        await serial(async () => {
          live = addTask(live, rec, files)
          if (rec.tool === 'Skill' && typeof rec.args.skill === 'string') {
            live = { ...live, skills: bumpSkill(live.skills, rec.args.skill, startedAt, 'tool') }
          }
          await publish($)
        })
      } catch {
        // Tracing never gets in the way of a tool call.
      }
      try {
        await setRunning($)
      } catch {
        // ignore
      }
    }
  }).catch(($, e, next) => next(e))

  // Skills invoked any way (slash command, Skill tool, another skill).
  on('skill.prompt', async ($, e, next) => {
    const r = await next(e)
    try {
      const at = await $.clock.now()
      await serial(async () => {
        live = { ...live, skills: bumpSkill(live.skills, e.skill, at, String(e.source ?? '')) }
        await update($, skillsA, () => mergeSkills(history?.skills ?? [], live.skills))
      })
    } catch {
      // ignore
    }
    return r
  })

  // Every model request: prompt-cache reads and writes.
  on('turn.step', async function* ($, e, next) {
    const r = yield* next(e)
    try {
      if (r?.usage) {
        const at = await $.clock.now()
        const u = r.usage as UsageRow
        await serial(async () => {
          live = { ...live, cache: addUsage(live.cache, u, at), models: addModelUse(live.models, u, at) }
          await update($, cacheA, () => mergeCache(history?.cache ?? EMPTY_CACHE, live.cache))
          await update($, modelsA, () => mergeModels(history?.models ?? [], live.models))
        })
      }
    } catch {
      // ignore
    }
    return r
  })

  // A subagent starting or stopping: read the agents again at once.
  on('classic.SubagentStart', async ($, e, next) => {
    const r = await next(e)
    void scanAgents($)
    return r
  })
  on('classic.SubagentStop', async ($, e, next) => {
    const r = await next(e)
    void scanAgents($)
    return r
  })

  on('turn.complete', async ($, e, next) => {
    const r = await next(e)
    void refreshUsage($)
    return r
  })

  // ---------------------------------------------------------------- the pane

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button, Code, Progress } = $.ui.resolve(e)
    const surface = e.surface
    const cols = Math.max(32, e.props.bodyColumns ?? e.viewport?.columns ?? 60)
    const inner = cols - 4

    const [tasks, stats, files, skills, mcp, cache, models, usage, expanded, tick, notice, agents, prices] = await Promise.all([
      read($, tasksA),
      read($, statsA),
      read($, filesA),
      read($, skillsA),
      read($, mcpA),
      read($, cacheA),
      read($, modelsA),
      read($, usageA),
      read($, expandedA),
      read($, nowA),
      read($, noticeA),
      read($, agentsA),
      read($, pricesA),
    ])
    const historyNote = await read($, historyNoteA)
    const now = Math.max(tick ?? 0, usage?.updatedAt ?? 0, await $.clock.now())

    const card = (title: string, color: string, right: string, body: RenderChildren) => (
      <Box flexDirection="column" borderStyle="round" borderColor={color} paddingX={1} marginBottom={1}>
        <Box flexDirection="row" justifyContent="space-between">
          <Text bold color={color}>
            {title}
          </Text>
          <Text dimColor>{right}</Text>
        </Box>
        {body}
      </Box>
    )
    const dim = (t: string) => <Text dimColor>{t}</Text>

    // ------------------------------------------------ header + cost
    const elapsed = usage?.startedAt ? now - usage.startedAt : 0
    const cost = usage?.costUsd
    const perHour = cost !== undefined && elapsed > 60_000 ? (cost / elapsed) * 3_600_000 : undefined
    const header = (
      <Box flexDirection="column" marginBottom={1}>
        <Box flexDirection="row" justifyContent="space-between">
          <Text bold color={C.accent}>
            ◆ CLAUDE TRACE
          </Text>
          <Box flexDirection="row" gap={1} flexShrink={0}>
            <Text color={stats?.running ? C.green : C.slate}>
              {stats?.running ? `● ${stats.running} running` : '○ idle'}
            </Text>
            <Button key="refresh" plain label="⟳" onPress={() => refreshAll($)} />
          </Box>
        </Box>
        <Text dimColor wrap="truncate-end">
          {[cache?.model || usage?.model, elapsed ? `session ${fmtMs(elapsed)}` : '', `${cache?.requests ?? 0} requests`]
            .filter(Boolean)
            .join('  ·  ')}
        </Text>
        {usage?.updatedAt ? dim(`updated ${fmtAgo(now - usage.updatedAt)}  ·  ⟳ re-reads everything`) : null}
        {notice ? <Text color={C.rose}>{notice}</Text> : null}
        {historyNote ? <Text color={C.amber}>{historyNote}</Text> : null}
      </Box>
    )

    const costCard = card(
      '$  COST',
      C.green,
      'estimate, not the bill',
      <Box flexDirection="column">
        <Box flexDirection="row" gap={2}>
          <Text>
            <Text bold color={C.green}>
              {cost !== undefined ? fmtUsd(cost) : '—'}
            </Text>
            <Text dimColor> total</Text>
          </Text>
          {perHour !== undefined ? (
            <Text>
              <Text color={C.teal}>{`≈ ${fmtUsd(perHour)}`}</Text>
              <Text dimColor> per hour</Text>
            </Text>
          ) : null}
          {usage?.hasUnknownPrice ? <Text color={C.amber}>⚠ unpriced model</Text> : null}
        </Box>
        {dim(
          `tokens: fresh in ${fmtTok(cache?.input ?? 0)}  ·  cached ${fmtTok(cache?.read ?? 0)}  ·  cache writes ${fmtTok(
            cache?.write ?? 0,
          )}  ·  output ${fmtTok(cache?.output ?? 0)}`,
        )}
      </Box>,
    )

    // ------------------------------------------------ context composition
    const cats = usage?.categories ?? []
    const used = cats.filter(c => c.kind === 'used' && c.tokens > 0).sort((a, b) => b.tokens - a.tokens)
    const usedTotal = used.reduce((n, c) => n + c.tokens, 0)
    const max = usage?.maxTokens || 1
    const barW = Math.max(10, inner - 2)
    const segs = used.map((c, i) => ({ ...c, color: SERIES[i % SERIES.length], cells: Math.round((c.tokens / max) * barW) }))
    const usedCells = segs.reduce((n, s) => n + s.cells, 0)
    const free = Math.max(0, barW - usedCells)
    const contextCard = card(
      '▤  CONTEXT',
      C.cyan,
      usage ? `${fmtTok(usage.totalTokens)} / ${fmtTok(max)}  ·  ${Math.round(usage.percent)}%` : 'measuring…',
      usage ? (
        <Box flexDirection="column">
          <Text>
            {segs.map(s => (
              <Text color={s.color}>{'█'.repeat(s.cells)}</Text>
            ))}
            <Text dimColor>{'░'.repeat(free)}</Text>
          </Text>
          {segs.map(s => (
            <Box flexDirection="row" justifyContent="space-between">
              <Text wrap="truncate-end">
                <Text color={s.color}>■ </Text>
                {s.name}
              </Text>
              <Text mono>
                <Text mono>{fmtTok(s.tokens).padStart(6)}</Text>
                <Text mono bold color={s.color}>
                  {`${pct(s.tokens, usedTotal).toFixed(1)}%`.padStart(7)}
                </Text>
                <Text mono dimColor>{`${pct(s.tokens, max).toFixed(1)}% win`.padStart(11)}</Text>
              </Text>
            </Box>
          ))}
          {dim('share of context used  ·  share of the whole window')}
        </Box>
      ) : (
        dim('Waiting for the first breakdown…')
      ),
    )

    // ------------------------------------------------ models
    // Newest first. The model of the latest request is CURRENT; every other
    // model used this session is ACTIVE, and its cost stays where it stopped
    // until it is used again.
    const modelRows = [...(models ?? [])].sort((a, b) => b.lastAt - a.lastAt)
    const curModel = currentModel(modelRows)
    const pricedUsd = modelRows.reduce((n, m) => n + m.costUsd, 0)
    const unpricedN = modelRows.filter(m => m.unpriced).length
    const modelsCard = card(
      '◆ MODELS',
      C.cyan,
      modelRows.length ? `${modelRows.length} used this session` : '',
      modelRows.length ? (
        <Box flexDirection="column">
          {modelRows.map((m, i) => {
            const isCur = m.model === curModel
            const col = isCur ? C.green : C.slate
            return (
              <Box key={m.model} flexDirection="column" marginTop={i ? 1 : 0}>
                <Box flexDirection="row" justifyContent="space-between" gap={1}>
                  <Text>
                    <Text bold color={col}>
                      {`${isCur ? '●' : '○'} ${shortModel(m.model)}`}
                    </Text>
                    <Text color={col}>{isCur ? '  CURRENT' : '  ACTIVE'}</Text>
                  </Text>
                  {m.unpriced ? (
                    <Text color={C.amber}>unpriced</Text>
                  ) : (
                    <Text>
                      <Text bold color={C.green}>
                        {fmtUsd(m.costUsd)}
                      </Text>
                      <Text dimColor> so far</Text>
                    </Text>
                  )}
                </Box>
                {dim(
                  `${m.requests} request${m.requests === 1 ? '' : 's'}  ·  fresh ${fmtTok(m.input)}  ·  cached ${fmtTok(
                    m.read,
                  )}  ·  writes ${fmtTok(m.write)}${m.write1h ? ` (${fmtTok(m.write1h)} 1h)` : ''}  ·  output ${fmtTok(m.output)}`,
                )}
                {(() => {
                  const c = prices?.find(p => p.model === m.model && p.stale)
                  return c ? (
                    <Text color={C.amber}>
                      {`⚠ list price may be stale  ·  Claude Code ${fmtUsd(c.ccUsd)} vs ${fmtUsd(c.ourUsd)} at ours`}
                    </Text>
                  ) : null
                })()}
                {dim(`last request ${fmtAgo(now - m.lastAt)}`)}
              </Box>
            )
          })}
          <Text dimColor>
            {`all priced models ${fmtUsd(pricedUsd)}${unpricedN ? `  ·  ${unpricedN} unpriced, tokens only` : ''}  ·  list prices as of ${PRICES_AS_OF}`}
          </Text>
        </Box>
      ) : (
        dim('No model request seen yet.')
      ),
    )

    // ------------------------------------------------ cache
    const c = cache ?? EMPTY_CACHE
    const heat = heatOf(c, now)
    const lifeHit = hitRate(c.input, c.read, c.write)
    const lastHit = hitRate(c.lastInput, c.lastRead, c.lastWrite)
    const heatIcon = heat.label === 'HOT' ? '🔥' : heat.label === 'WARM' ? '☀' : heat.label === 'COOLING' ? '❄' : '🧊'
    const cacheCard = card(
      '⚡ PROMPT CACHE',
      heat.color,
      `TTL ${c.isLongTtl ? '1h' : '5m'}`,
      c.requests ? (
        <Box flexDirection="column">
          <Box flexDirection="row" gap={3}>
            <Text>
              <Text bold color={lifeHit >= 80 ? C.green : lifeHit >= 50 ? C.amber : C.rose}>
                {lifeHit.toFixed(1)}%
              </Text>
              <Text dimColor>{` session hit · all ${c.requests} requests`}</Text>
            </Text>
            <Text>
              <Text bold color={lastHit >= 80 ? C.green : lastHit >= 50 ? C.amber : C.rose}>
                {lastHit.toFixed(1)}%
              </Text>
              <Text dimColor> last request</Text>
            </Text>
          </Box>
          <Text>
            <Text color={C.teal}>{spark(c.history)}</Text>
            <Text dimColor>{`  hit % per request · last ${HISTORY}${c.history.length < HISTORY ? ` (${c.history.length} so far)` : ''}`}</Text>
          </Text>
          <Progress
            label={`${heatIcon} ${heat.label}`}
            value={heat.frac}
            valueText={heat.leftMs > 0 ? `expires in ${fmtMs(heat.leftMs)}` : 'expired: next request rewrites it'}
            color={heat.color}
          />
          {dim(`last request ${fmtAgo(now - c.lastAt)}`)}
        </Box>
      ) : (
        dim('No model request seen yet.')
      ),
    )

    // ------------------------------------------------ slowest tasks
    // Columns: arrow · rank · │ · duration · tool · summary. Every column but the
    // summary is monospaced and padded, so the rows line up on every surface.
    const toolW = Math.min(18, Math.max(4, ...(tasks ?? []).map(t => toolLabel(t.tool).length)))
    const summaryW = Math.max(10, inner - (2 + 3 + 3 + 6 + 2 + toolW + 2) - 2)
    const taskRows = (tasks ?? []).map((t, i) => {
      const isOpen = expanded === t.id
      const toggle = () => update($, expandedA, cur => (cur === t.id ? '' : t.id))
      return (
        <Box flexDirection="column">
          <Box flexDirection="row">
          {/* A slot of fixed width: #9 and #10 end in the same place, whatever the font. */}
          <Box width={RANK_W} flexShrink={0}>
            <Button key={`rank-${t.id}`} plain onPress={toggle}>
              <Text mono dimColor>{`${isOpen ? '▾' : '▸'} `}</Text>
              <Text mono bold color={C.accent}>{`#${i + 1}`}</Text>
            </Button>
          </Box>
          <Button key={`task-${t.id}`} plain onPress={toggle}>
            <Text mono dimColor>{'│ '}</Text>
            <Text mono bold color={durColor(t.durationMs)}>
              {fmtMs(t.durationMs).padStart(6)}
            </Text>
            <Text mono color={t.isError ? C.rose : C.blue}>{`  ${fit(toolLabel(t.tool), toolW)}`}</Text>
            <Text dimColor>{`  ${t.summary.length > summaryW ? `${t.summary.slice(0, summaryW - 1)}…` : t.summary}`}</Text>
          </Button>
          </Box>
          {isOpen ? (
            <Box flexDirection="column" borderStyle="single" borderColor={C.slate} paddingX={1} marginY={0}>
              {dim(
                [
                  new Date(t.startedAt).toLocaleTimeString(),
                  t.agentId ? `subagent ${t.agentId}` : 'main',
                  t.isError ? 'failed' : 'ok',
                  `${t.full.length} chars`,
                ].join('  ·  '),
              )}
              {/* Why the call was made, in the assistant's own words, then the call itself. */}
              {t.request ? dim(`You asked: ${t.request}`) : null}
              {t.intent ? (
                <Box flexDirection="column" marginY={1}>
                  {dim('Intent')}
                  <Text>{t.intent}</Text>
                </Box>
              ) : (
                dim('No text from the assistant came before this call.')
              )}
              <Code source={t.full} language={t.lang} />
              {/* Only the desktop app draws a copy control on a Code block; elsewhere this button is the way to copy. */}
              {surface !== 'desktop' ? (
                <Button key={`copy-${t.id}`} label="Copy" onPress={pe => copy($, t.full, pe.surface, 'command')} />
              ) : null}
            </Box>
          ) : null}
        </Box>
      )
    })
    const tasksCard = card(
      `⏱  SLOWEST TASKS · TOP ${TOP_TASKS}`,
      C.orange,
      stats?.count
        ? `${stats.count} done · ${fmtMs(stats.totalMs)} total${stats.errors ? ` · ${stats.errors} failed` : ''}`
        : '',
      taskRows.length ? <Box flexDirection="column">{taskRows}</Box> : dim('No tool calls yet.'),
    )

    // ------------------------------------------------ failed tasks
    const failures = await read($, failuresA)
    const failRows = (failures ?? []).map(f => {
      const key = `fail:${f.id}`
      const isOpen = expanded === key
      const toggleFail = () => update($, expandedA, cur => (cur === key ? '' : key))
      return (
        <Box flexDirection="column">
          <Button key={`fail-${f.id}`} plain onPress={toggleFail}>
            <Text mono dimColor>{`${isOpen ? '▾' : '▸'} `}</Text>
            <Text mono dimColor>{`${new Date(f.startedAt).toLocaleTimeString()}  `}</Text>
            <Text mono bold color={C.rose}>{f.tool}</Text>
            <Text color={C.rose} wrap="truncate-end">{`  ${f.reason}`}</Text>
          </Button>
          {isOpen ? (
            <Box flexDirection="column" borderStyle="single" borderColor={C.rose} paddingX={1}>
              {dim(`${f.agentId ? `subagent ${f.agentId}` : 'main'}  ·  ${f.summary}`)}
              <Code source={f.full} language={f.lang} />
              {f.detail ? <Code source={f.detail} language="text" /> : null}
              {surface !== 'desktop' ? (
                <Button key={`fcopy-${f.id}`} label="Copy command" variant="primary" onPress={pe => copy($, f.full, pe.surface, 'command')} />
              ) : null}
            </Box>
          ) : null}
        </Box>
      )
    })
    const failuresCard = card(
      `✖  FAILED TASKS · LAST ${MAX_FAILURES}`,
      C.rose,
      `${stats?.errors ?? 0} in session`,
      failRows.length ? <Box flexDirection="column">{failRows}</Box> : dim('No failed tasks.'),
    )

    // ------------------------------------------------ files
    const opColor: Record<string, string> = { read: C.cyan, edit: C.amber, write: C.green, exec: C.rose, shell: C.pink }
    // As in the session file row: text is cut to the room left of the button
    // before it is drawn, so a long name or folder never pushes the button out.
    const fileRoom = Math.max(12, inner - 4)
    const fileRows = (files ?? []).map(f => {
      const tail = `${f.ops.map(o => ` ${o}`).join('')}${f.count > 1 ? ` ×${f.count}` : ''}`
      const name = trimMiddle(baseName(f.path), Math.max(8, fileRoom - 2 - tail.length))
      return (
        <Box flexDirection="row" justifyContent="space-between" gap={1}>
          <Box flexDirection="column" flexGrow={1} flexShrink={1} minWidth={0}>
            <Text wrap="truncate-end">
              {f.isScript ? <Text color={C.rose}>▶ </Text> : <Text dimColor>• </Text>}
              <Text bold>{name}</Text>
              {f.ops.map(o => (
                <Text color={opColor[o] ?? C.slate}>{` ${o}`}</Text>
              ))}
              {f.count > 1 ? <Text dimColor>{` ×${f.count}`}</Text> : null}
            </Text>
            <Text dimColor wrap="truncate-middle">
              {trimMiddle(dirName(f.path), fileRoom)}
            </Text>
          </Box>
          <Box flexShrink={0}>
            <Button key={`reveal-${f.path}`} plain label="📂" onPress={() => reveal($, f.path)} />
          </Box>
        </Box>
      )
    })
    const filesCard = card(
      `📄 FILES TOUCHED · LAST ${MAX_FILES}`,
      C.amber,
      '',
      fileRows.length ? <Box flexDirection="column">{fileRows}</Box> : dim('No files yet.'),
    )

    // ------------------------------------------------ skills + MCP
    const skillsCard = card(
      `✦  SKILLS · LAST ${MAX_SKILLS}`,
      C.pink,
      '',
      (skills ?? []).length ? (
        <Box flexDirection="column">
          {(skills ?? []).map(s => (
            <Box flexDirection="row" justifyContent="space-between">
              <Text wrap="truncate-end">
                <Text color={C.pink}>✦ </Text>
                <Text bold>{s.name}</Text>
                {s.count > 1 ? <Text dimColor>{` ×${s.count}`}</Text> : null}
              </Text>
              <Text dimColor>{`${s.source ? `${s.source} · ` : ''}${fmtAgo(now - s.lastAt)}`}</Text>
            </Box>
          ))}
        </Box>
      ) : (
        dim('No skills used yet.')
      ),
    )

    const mcpCard = card(
      `⛓  MCP SERVERS · LAST ${MAX_MCP}`,
      C.indigo,
      '',
      (mcp ?? []).length ? (
        <Box flexDirection="column">
          {(mcp ?? []).map((m, i) => (
            <Box flexDirection="column">
              <Box flexDirection="row" justifyContent="space-between">
                <Text wrap="truncate-end">
                  <Text color={SERIES[(i + 5) % SERIES.length]}>● </Text>
                  <Text bold>{m.server}</Text>
                </Text>
                <Text>
                  <Text>{`${m.calls} call${m.calls === 1 ? '' : 's'}`}</Text>
                  {m.errors ? <Text color={C.rose}>{` · ${m.errors} err`}</Text> : null}
                  <Text dimColor>{` · avg ${fmtMs(m.totalMs / m.calls)}`}</Text>
                </Text>
              </Box>
              <Text dimColor wrap="truncate-end">
                {`   ${m.tools.join(', ')}`}
              </Text>
            </Box>
          ))}
        </Box>
      ) : (
        dim('No MCP tools called yet.')
      ),
    )

    // ------------------------------------------------ session file
    const tp = usage?.transcriptPath || transcriptPath
    // ------------------------------------------------ agents
    const agentList = agents ?? []
    const running = agentList.filter(a => !a.isFinished).length
    const agentRows = agentList.map(a => {
      const took = a.isFinished ? fmtMs(Math.max(0, a.endedAt - a.startedAt)) : `running ${fmtMs(Math.max(0, now - a.startedAt))}`
      const facts = [shortModel(a.model), took, `${a.toolCalls} tool call${a.toolCalls === 1 ? '' : 's'}`, `${fmtTok(a.tokens)} context`]
        .filter(Boolean)
        .join(' · ')
      const toolLine = a.tools.map(t => (t.count > 1 ? `${toolLabel(t.name)}×${t.count}` : toolLabel(t.name))).join(', ')
      return (
        <Box flexDirection="row" justifyContent="space-between" gap={1}>
          <Box flexDirection="column" flexGrow={1} flexShrink={1} minWidth={0}>
            <Text wrap="truncate-end">
              {a.isFinished ? <Text color={C.teal}>◆ </Text> : <Text color={C.green}>● </Text>}
              <Text bold>{a.type}</Text>
              <Text dimColor>{`  ${trimMiddle(a.description, Math.max(8, fileRoom - 4 - a.type.length))}`}</Text>
            </Text>
            <Text dimColor wrap="truncate-end">
              {facts}
            </Text>
            {toolLine ? (
              <Text dimColor wrap="truncate-end">
                {trimMiddle(toolLine, fileRoom)}
              </Text>
            ) : null}
          </Box>
          <Box flexDirection="row" gap={1} flexShrink={0}>
            {a.definition ? (
              <Button key={`agent-def-${a.id}`} plain label="📄" onPress={() => reveal($, a.definition ?? '')} />
            ) : null}
            <Button key={`agent-${a.id}`} plain label="📂" onPress={() => reveal($, a.transcript)} />
          </Box>
        </Box>
      )
    })
    const agentsCard = card(
      `🤖 AGENTS · LAST ${MAX_AGENTS}`,
      C.teal,
      running ? `${running} running` : '',
      agentRows.length ? (
        <Box flexDirection="column">
          {agentRows}
          {dim('📂 its transcript  ·  📄 its definition (custom agents)')}
        </Box>
      ) : (
        dim('No subagents run yet.')
      ),
    )

    const sessionCard = card(
      '🗎  SESSION FILE',
      C.slate,
      usage?.transcriptBytes ? fmtBytes(usage.transcriptBytes) : '',
      tp ? (
        <Box flexDirection="row" justifyContent="space-between" gap={1}>
          <Box flexShrink={1}>
            <Text wrap="truncate-middle">{trimMiddle(tp, inner - 4)}</Text>
          </Box>
          <Button key="sf-reveal" plain label="📂" onPress={() => reveal($, tp)} />
        </Box>
      ) : (
        dim('This session keeps no transcript on this machine.')
      ),
    )

    return (
      <Box flexDirection="column" paddingX={1}>
        {header}
        {costCard}
        {modelsCard}
        {contextCard}
        {cacheCard}
        {tasksCard}
        {failuresCard}
        {filesCard}
        {skillsCard}
        {mcpCard}
        {agentsCard}
        {sessionCard}
      </Box>
    )
  })
}
