import { expect, mock, test } from 'claude-code/testing'

import { fit, heatOf, parseTranscript, scriptsInCommand, EMPTY_CACHE, revealArgv, toolLabel, trimMiddle } from './lib'

const PANE = {
  plugin: 'cc-trace',
  component: 'Pane',
  requestId: 'cc-trace',
  props: {
    title: 'Claude Trace',
    isFocused: false,
    bodyColumns: 70,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 80 },
    view: {},
  },
} as const

const T0 = Date.parse('2026-11-30T10:00:00.000Z')
const iso = (ms: number) => new Date(T0 + ms).toISOString()
const usage = (read: number, write: number) => ({
  input_tokens: 5,
  output_tokens: 100,
  cache_read_input_tokens: read,
  cache_creation_input_tokens: write,
  cache_creation: { ephemeral_1h_input_tokens: write, ephemeral_5m_input_tokens: 0 },
})
const TRANSCRIPT = [
  { type: 'user', timestamp: iso(0), message: { role: 'user', content: '<command-name>/review</command-name>' } },
  {
    type: 'assistant',
    timestamp: iso(1000),
    cwd: '/proj',
    message: {
      id: 'm1',
      model: 'claude-opus-5-5',
      usage: usage(0, 20000),
      content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'python3 ./scripts/build.py --fast', description: 'Build it' } }],
    },
  },
  { type: 'user', timestamp: iso(13000), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'ok' }] } },
  {
    type: 'assistant',
    timestamp: iso(14000),
    message: {
      id: 'm2',
      model: 'claude-opus-5-5',
      usage: usage(20000, 1000),
      content: [
        { type: 'tool_use', id: 't2', name: 'mcp__github__search_issues', input: { q: 'bug' } },
        { type: 'tool_use', id: 't3', name: 'Skill', input: { skill: 'pdf' } },
      ],
    },
  },
  {
    type: 'user',
    timestamp: iso(16500),
    message: {
      role: 'user',
      content: [
        { type: 'tool_result', tool_use_id: 't2', content: 'x', is_error: true },
        { type: 'tool_result', tool_use_id: 't3', content: 'y' },
      ],
    },
  },
]
  .map(r => JSON.stringify(r))
  .join('\n')

test('the transcript parses into tasks, usage and skills', async () => {
  const p = parseTranscript(TRANSCRIPT)
  expect(p.tasks.map(t => [t.id, t.durationMs, t.isError])).toEqual([
    ['t1', 12000, false],
    ['t2', 2500, true],
    ['t3', 2500, false],
  ])
  expect(p.usage).toHaveLength(2)
  expect(p.skills.map(s => s.name)).toEqual(['review', 'pdf'])
})

test('shell commands name the scripts they run', async () => {
  expect(scriptsInCommand('python3 ./scripts/build.py --fast && cat notes.ts | ./bin/run')).toEqual([
    { path: './scripts/build.py', op: 'exec' },
    { path: 'notes.ts', op: 'shell' },
    { path: './bin/run', op: 'exec' },
  ])
  expect(scriptsInCommand('git status; ls -la /tmp')).toEqual([])
  expect(revealArgv('windows', 'C:/x/y.ps1')).toEqual(['explorer.exe', '/select,C:\\x\\y.ps1'])
  expect(revealArgv('linux', '/a/b/c.sh')).toEqual(['xdg-open', '/a/b'])
  const short = trimMiddle('/Users/me/.claude/projects/some-long-project-name/0cb7297f.jsonl', 30)
  expect(short.length).toBe(30)
  expect(short.endsWith('0cb7297f.jsonl')).toBe(true)
  expect(fit('Bash', 6)).toBe('Bash  ')
  expect(fit('github·search_issues', 8)).toBe('github·…')
  expect(toolLabel('mcp__github__search_issues')).toBe('github·search_issues')
})

test('cache heat cools over its TTL', async () => {
  const c = { ...EMPTY_CACHE, requests: 1, lastAt: 1000, isLongTtl: false }
  expect(heatOf(c, 1000).label).toBe('HOT')
  expect(heatOf(c, 1000 + 250_000).label).toBe('COOLING')
  expect(heatOf(c, 1000 + 400_000).label).toBe('COLD')
})

test('the pane shows the backfilled session and a live call, on every surface', async ($, on) => {
  const clock = mock.clock(on)
  await clock.set(T0 + 60_000)
  on('command.register', () => ({ value: { command: 'trace' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.info', () => ({ value: { transcriptPath: '/home/me/.claude/projects/p/s.jsonl', platform: 'linux' } }))
  on('fs.stat', (_, e) => ({
    value: { kind: 'file', size: TRANSCRIPT.length, mtimeMs: 0, isLink: false, realPath: String((e as { path?: string }).path ?? '') },
  }))
  on('fs.read', () => ({ value: TRANSCRIPT }))
  on('session.usage', () => ({
    value: {
      startedAt: T0,
      rateLimits: [],
      cost: { usd: 0.4321 },
      context: {
        window: 200000,
        tokens: 50000,
        percent: 25,
        breakdown: {
          categories: [
            { name: 'System prompt', tokens: 8000, kind: 'used', color: 'x', isDeferred: false },
            { name: 'Messages', tokens: 40000, kind: 'used', color: 'x', isDeferred: false },
            { name: 'Free space', tokens: 150000, kind: 'free', color: 'x', isDeferred: false },
          ],
          totalTokens: 48000,
          maxTokens: 200000,
          rawMaxTokens: 200000,
          percentage: 24,
          model: 'claude-opus-5-5',
        } as never,
      },
    },
  }))
  on('tool.call', () => ({ result: {} }))

  await $.session.start({ cwd: '/proj', surface: 'desktop', isInteractive: true })
  await clock.advance(50)
  await $.tool.call({ tool: 'mcp__linear__list_issues', team: 'core' } as never)

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect(await ui.find({ type: 'Text', text: '$0.432' })).toBeTruthy()
    expect(await ui.find({ type: 'Text', text: /Messages/ })).toBeTruthy()
    expect(await ui.find({ type: 'Text', text: /83\.3%/ })).toBeTruthy()
    expect(await ui.find({ text: /build\.py/ })).toBeTruthy()
    expect(await ui.find({ type: 'Button', key: 'reveal-/proj/scripts/build.py' })).toBeTruthy()
    expect(await ui.find({ type: 'Text', text: 'github' })).toBeTruthy()
    expect(await ui.find({ type: 'Text', text: 'linear' })).toBeTruthy()
    expect(await ui.find({ type: 'Text', text: 'review' })).toBeTruthy()
    expect(await ui.find({ type: 'Text', text: 'pdf' })).toBeTruthy()
    expect(await ui.find({ text: /s\.jsonl/ })).toBeTruthy()
    expect(await ui.find({ type: 'Button', key: 'sf-reveal' })).toBeTruthy()
    expect(await ui.find({ type: 'Button', key: 'sf-copy' })).toBeUndefined()

    expect((await ui.find({ type: 'Button', key: 'rank-t1' }))?.text).toMatch(/#1$/)
    expect((await ui.find({ type: 'Button', key: 'task-t1' }))?.text).toMatch(/^│\s+12s\s+Bash/)
    await ui.press({ key: 'task-t1' })
    const code = await ui.find({ type: 'Code' })
    expect(code?.text).toBe('python3 ./scripts/build.py --fast')
    expect(Boolean(await ui.find({ type: 'Button', key: 'copy-t1' }))).toBe(surface === 'terminal')
    const keys = (await ui.findAll({ type: 'Button' })).map(b => b.key ?? '')
    expect(keys.filter(k => k.startsWith('cp-'))).toEqual([])
    await ui.press({ key: 'task-t1' })
    await ui.unmount()
  }
})

test('the folder button opens the complete path, never the shortened one', async ($, on) => {
  const clock = mock.clock(on)
  await clock.set(T0 + 60_000)
  const longDir = `/Users/me/${'very-long-folder-name/'.repeat(6)}scripts`
  const longPath = `${longDir}/build.py`
  const ran: string[][] = []
  const gone = new Set<string>()
  on('command.register', () => ({ value: { command: 'trace' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.toast', () => ({ value: undefined }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.info', () => ({ value: { transcriptPath: '/t/s.jsonl', platform: 'macos' } }))
  on('session.usage', () => ({ value: { startedAt: T0, rateLimits: [], context: { window: 1 } } }))
  on('fs.read', () => ({ value: '' }))
  on('fs.stat', (_, e) => {
    const path = String((e as { path?: string }).path ?? '')
    if (gone.has(path)) throw new Error('ENOENT')
    return { value: { kind: path === longPath ? 'file' : 'dir', size: 1, mtimeMs: 0, isLink: false, realPath: path } }
  })
  on('process.run', (_, e) => {
    ran.push([...e.argv])
    return { value: { exitCode: 0, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on('tool.call', () => ({ result: {} }))

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await clock.advance(50)
  await $.tool.call({ tool: 'Bash', command: `python3 ${longPath}` })

  const ui = await $.ui.mount({ ...PANE, props: { ...PANE.props, bodyColumns: 40 }, surface: 'desktop' })
  // The row shows a shortened folder...
  expect(await ui.find({ type: 'Text', text: longDir })).toBeUndefined()
  // ...but the button opens the whole path.
  await ui.press({ key: `reveal-${longPath}` })
  expect(ran.at(-1)).toEqual(['open', '-R', longPath])

  // Once the file is gone, the nearest folder that exists opens instead.
  gone.add(longPath)
  gone.add(longDir)
  await ui.press({ key: `reveal-${longPath}` })
  expect(ran.at(-1)).toEqual(['open', longDir.slice(0, longDir.lastIndexOf('/'))])
  await ui.unmount()
})
