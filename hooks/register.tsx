import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, RenderChildren } from 'claude-code'

import type { TraceAgent, TraceCategory, TraceFailure, TraceUsage } from '../types'
import {
  C,
  EMPTY_CACHE,
  EMPTY_STATS,
  SERIES,
  type FileOp,
  type Platform,
  type TaskRecord,
  type UsageRow,
  addStats,
  addUsage,
  argsOf,
  baseName,
  bumpMcp,
  bumpSkill,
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
  MAX_FAILURES,
  failureReason,
  pushFailure,
  resultText,
  HISTORY,
  MAX_AGENTS,
  MAX_FILES,
  MAX_MCP,
  MAX_SKILLS,
  TOP_TASKS,
  parseAgentTranscript,
  shortModel,
  subagentsDir,
} from './lib'

const PANE = 'cc-trace'
// Columns the arrow and the rank ("▸ #10") get, plus a gap.
const RANK_W = 7

// Bump a tag when that value's fields change: old stored values are then
// read as the initial value instead of a stale shape.
const tasksA = atom({ plugin: 'cc-trace', key: 'tasks' } as const, [], { shape: 'tasks-1' })
const statsA = atom({ plugin: 'cc-trace', key: 'stats' } as const, EMPTY_STATS, { shape: 'stats-1' })
const filesA = atom({ plugin: 'cc-trace', key: 'files' } as const, [], { shape: 'files-2' })
const skillsA = atom({ plugin: 'cc-trace', key: 'skills' } as const, [], { shape: 'skills-1' })
const mcpA = atom({ plugin: 'cc-trace', key: 'mcp' } as const, [], { shape: 'mcp-1' })
const cacheA = atom({ plugin: 'cc-trace', key: 'cache' } as const, EMPTY_CACHE, { shape: 'cache-1' })
const usageA = atom({ plugin: 'cc-trace', key: 'usage' } as const, undefined as unknown as TraceUsage, {
  shape: 'usage-1',
})
const expandedA = atom({ plugin: 'cc-trace', key: 'expanded' } as const, '', { shape: 'expanded-1' })
const nowA = atom({ plugin: 'cc-trace', key: 'now' } as const, 0, { shape: 'now-1' })
const noticeA = atom({ plugin: 'cc-trace', key: 'notice' } as const, '', { shape: 'notice-1' })
const agentsA = atom({ plugin: 'cc-trace', key: 'agents' } as const, [], { shape: 'agents-1' })
const failuresA = atom({ plugin: 'cc-trace', key: 'failures' } as const, [], { shape: 'failures-1' })

// Module state: lost on reload, which re-reads the transcript anyway.
let loadAt = Number.POSITIVE_INFINITY
let platform: Platform = 'unknown'
let transcriptPath = ''
let sessionCwd = ''
let configRoot = ''
// Parsed subagent transcripts, by id, kept while the file's size is unchanged.
const agentCache = new Map<string, { size: number; agent: TraceAgent }>()
const liveTasks: (TaskRecord & { files: FileOp[] })[] = []
const liveUsage: { at: number; usage: UsageRow }[] = []
const liveSkills: { name: string; at: number; source: string }[] = []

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

async function applyTask($: EngineInterface, rec: TaskRecord, files: FileOp[]) {
  const d = describeTask(rec.tool, rec.args)
  await update($, tasksA, list =>
    pushTop(list ?? [], {
      id: rec.id,
      tool: rec.tool,
      summary: d.summary,
      full: d.full,
      lang: d.lang,
      startedAt: rec.startedAt,
      durationMs: rec.durationMs,
      isError: rec.isError,
      agentId: rec.agentId,
    }),
  )
  await update($, statsA, s => addStats(s ?? EMPTY_STATS, rec))
  if (rec.isError) {
    await update($, failuresA, list => pushFailure(list ?? [], failureOf(rec)))
  }
  if (files.length) {
    await update($, filesA, list =>
      files.reduce((acc, f) => touchFile(acc, f, rec.startedAt + rec.durationMs), list ?? []),
    )
  }
  if (mcpSplit(rec.tool)) {
    await update($, mcpA, list =>
      bumpMcp(list ?? [], rec.tool, rec.durationMs, rec.isError, rec.startedAt),
    )
  }
}

/** Rebuilds every value from the transcript, then replays what this load saw live. */
/** A transcript's bytes from `from` to `size`, as text, read in pieces. */
function readTail($: EngineInterface, path: string, from: number, size: number): Promise<string> {
  return readLinesFrom((offset, length) => $.fs.read(path, { as: 'text', offset, length }), from, size)
}

async function backfill($: EngineInterface) {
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
    const LIMIT = 48 * 1024 * 1024
    const offset = Math.max(0, st.size - LIMIT)
    const text = await readTail($, transcriptPath, offset, st.size)
    const parsed = parseTranscript(text, loadAt)
    await update($, noticeA, () => '')

    // Subagents' own tool calls live in their transcripts, not the main one.
    try {
      const dir = subagentsDir(transcriptPath)
      const sep = dir.includes('\\') && !dir.includes('/') ? '\\' : '/'
      const subs = (await $.fs.list(dir))
        .filter(f => /^agent-.+\.jsonl$/.test(f.name))
        .sort((a, b) => b.mtimeMs - a.mtimeMs)
        .slice(0, 30)
      for (const f of subs) {
        const agentId = f.name.slice(6, -6)
        const path = `${dir}${sep}${f.name}`
        const size = (await $.fs.stat(path)).size
        const from = Math.max(0, size - 16 * 1024 * 1024)
        const sub = parseTranscript(await readTail($, path, from, size), loadAt)
        for (const t of sub.tasks) parsed.tasks.push({ ...t, agentId })
        parsed.skills.push(...sub.skills)
      }
      parsed.tasks.sort((a, b) => a.startedAt + a.durationMs - (b.startedAt + b.durationMs))
    } catch {
      // No subagents folder yet.
    }

    // Resolve files only for the most recent tasks that could touch any.
    const touching = parsed.tasks.filter(t => pathsOf(t.tool, t.args).length > 0).slice(-60)
    const filesById = new Map<string, FileOp[]>()
    for (const t of touching) filesById.set(t.id, await resolveFiles($, t))

    let tasks = [] as ReturnType<typeof pushTop>
    let failures = [] as TraceFailure[]
    let stats = { ...EMPTY_STATS }
    let files = [] as ReturnType<typeof touchFile>
    let mcp = [] as ReturnType<typeof bumpMcp>
    let skills = [] as ReturnType<typeof bumpSkill>
    let cache = EMPTY_CACHE
    // A call seen live is also in a transcript once written: count it once.
    const liveIds = new Set(liveTasks.map(t => t.id))
    const all = [
      ...parsed.tasks.filter(t => !liveIds.has(t.id)).map(t => ({ ...t, files: filesById.get(t.id) ?? [] })),
      ...liveTasks,
    ]
    for (const t of all) if (t.isError) failures = pushFailure(failures, failureOf(t))
    for (const t of all) {
      const d = describeTask(t.tool, t.args)
      tasks = pushTop(tasks, { ...d, id: t.id, tool: t.tool, startedAt: t.startedAt, durationMs: t.durationMs, isError: t.isError, agentId: t.agentId })
      stats = addStats(stats, t)
      for (const f of t.files) files = touchFile(files, f, t.startedAt + t.durationMs)
      if (mcpSplit(t.tool)) mcp = bumpMcp(mcp, t.tool, t.durationMs, t.isError, t.startedAt)
    }
    for (const s of [...parsed.skills, ...liveSkills].sort((a, b) => a.at - b.at)) {
      skills = bumpSkill(skills, s.name, s.at, s.source)
    }
    for (const u of [...parsed.usage, ...liveUsage]) cache = addUsage(cache, u.usage, u.at)

    const running = (await read($, statsA))?.running ?? 0
    await update($, tasksA, () => tasks)
    await update($, failuresA, () => failures)
    await update($, statsA, () => ({ ...stats, running }))
    await update($, filesA, () => files)
    await update($, mcpA, () => mcp)
    await update($, skillsA, () => skills)
    await update($, cacheA, () => cache)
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
  } catch {
    // The figures stay as last read.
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

/** Reads every subagent this session ran from its files on disk. */
async function scanAgents($: EngineInterface) {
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
    const agents: TraceAgent[] = []
    for (const entry of entries) {
      const m = /^agent-(.+)\.meta\.json$/.exec(entry.name)
      if (!m?.[1]) continue
      const id = m[1]
      const transcript = `${dir}${sep}agent-${id}.jsonl`
      let size = 0
      try {
        size = (await $.fs.stat(transcript)).size
      } catch {
        continue
      }
      let meta: Record<string, unknown> = {}
      try {
        meta = JSON.parse(await $.fs.read(`${dir}${sep}${entry.name}`)) as Record<string, unknown>
      } catch {
        meta = {}
      }
      const isFinished = meta.finished === true
      const cached = agentCache.get(id)
      if (cached && cached.size === size && cached.agent.isFinished === isFinished) {
        agents.push(cached.agent)
        continue
      }
      const offset = Math.max(0, size - 16 * 1024 * 1024)
      const text = await readTail($, transcript, offset, size)
      const stats = parseAgentTranscript(text)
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
        definition: isBuiltIn ? undefined : await findDefinition($, type),
      }
      agentCache.set(id, { size, agent })
      agents.push(agent)
    }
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
    await backfill($)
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
    liveTasks.length = 0
    liveUsage.length = 0
    liveSkills.length = 0
    await $.command.register({
      name: 'trace',
      description: 'Open the Claude Trace pane (live session tracer)',
    })
    void $.ui.open({ id: PANE, title: 'Claude Trace' })
    $.clock.after(10, () => {
      void backfill($)
        .then(() => refreshUsage($))
        .then(() => scanAgents($))
    })
    $.clock.every(5_000, () => {
      void $.clock.now().then(t => update($, nowA, () => t))
    })
    $.clock.every(20_000, () => {
      void refreshUsage($)
      void scanAgents($)
    })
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
    await update($, statsA, s => ({ ...(s ?? EMPTY_STATS), running: (s?.running ?? 0) + 1 }))
    let result: Awaited<ReturnType<typeof next>> | undefined
    try {
      result = await next(e)
      return result
    } finally {
      try {
        const end = await $.clock.now()
        const raw = e as unknown as Record<string, unknown>
        const rec: TaskRecord = {
          id: e.tool_use_id,
          tool: String(e.tool),
          args: argsOf(raw),
          startedAt,
          durationMs: end - startedAt,
          isError: !result || result.isError === true || typeof result.deny === 'string',
          agentId: e.agentId,
          cwd: sessionCwd,
          error: failMessage(result),
        }
        await update($, statsA, s => ({ ...(s ?? EMPTY_STATS), running: Math.max(0, (s?.running ?? 1) - 1) }))
        const files = await resolveFiles($, rec)
        liveTasks.push({ ...rec, files })
        await applyTask($, rec, files)
        if (rec.tool === 'Skill' && typeof rec.args.skill === 'string') {
          const s = { name: rec.args.skill, at: startedAt, source: 'tool' }
          liveSkills.push(s)
          await update($, skillsA, list => bumpSkill(list ?? [], s.name, s.at, s.source))
        }
      } catch {
        // Tracing never gets in the way of a tool call.
      }
    }
  }).catch(($, e, next) => next(e))

  // Skills invoked any way (slash command, Skill tool, another skill).
  on('skill.prompt', async ($, e, next) => {
    const r = await next(e)
    try {
      const at = await $.clock.now()
      const s = { name: e.skill, at, source: String(e.source ?? '') }
      liveSkills.push(s)
      await update($, skillsA, list => bumpSkill(list ?? [], s.name, s.at, s.source))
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
        liveUsage.push({ at, usage: u })
        await update($, cacheA, c => addUsage(c ?? EMPTY_CACHE, u, at))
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

    const [tasks, stats, files, skills, mcp, cache, usage, expanded, tick, notice, agents] = await Promise.all([
      read($, tasksA),
      read($, statsA),
      read($, filesA),
      read($, skillsA),
      read($, mcpA),
      read($, cacheA),
      read($, usageA),
      read($, expandedA),
      read($, nowA),
      read($, noticeA),
      read($, agentsA),
    ])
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
