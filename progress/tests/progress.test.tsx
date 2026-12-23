import { expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { AgentInfo, On, ToolCallInput } from 'claude-code'

import { BAND_TOP, CLEAR, EMPTY, MARK, MIN_FILL, tint } from '../hooks/desktop'
import { GREY, MAIN_COLOR, PALETTE, ONE_ROW_FROM, SKIPPED_BLOCK, TRACK, applyUpdates, buildPlan, hostFor, layoutBar, layoutTimeline, planCalls, rekeyCalls, replan, laneLabelColumns, timeLeft, unitMs } from '../hooks/model'
import type { Plan } from '../types'

const TOOL = 'mcp__progress__progress'

const BAND = {
  plugin: 'progress',
  component: 'AbovePrompt',
  props: {
    hasSurvey: false,
    isCollapsed: false,
    isWorking: true,
    maxRows: 10,
    bodyColumns: 81,
    scroll: { offset: 0, bodyRows: 10 },
    view: {},
  },
} as const

const PANE = {
  plugin: 'progress',
  component: 'Pane',
  requestId: 'progress',
  props: {
    title: 'Progress',
    isFocused: false,
    bodyColumns: 60,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 40 },
    view: {},
  },
} as const

const PLAN = {
  action: 'plan',
  title: 'Fix the flaky test',
  milestones: [
    { title: 'Reproduce', subtasks: [{ title: 'Run it 20 times', size: 'S' }, { title: 'Find the race', size: 'M' }] },
    { title: 'Fix', subtasks: [{ title: 'Await the mock', size: 'L' }] },
  ],
}

let n = 0
/** The plugin's own tool, run as the engine runs it once a call is allowed. */
const run = ($: Engine, input: Record<string, unknown>) =>
  $.tool.run({ tool: TOOL, tool_use_id: `t${++n}`, ...input } as unknown as ToolCallInput)

/** The engine beneath the plugin: registrations, panes, the agent list and the tools. */
function engine(on: On, agents: { id: string; description: string; type: string; parentId?: string }[] = []) {
  const opened: string[] = []
  const shown = new Set<string>()
  on('command.register', () => ({ value: { command: 'progress' } }))
  on('tool.register', () => ({ value: { tool: TOOL } }))
  on('ui.open', (_, e) => {
    opened.push(e.id)
    shown.add(e.id)
    return { value: { isPlaced: true } }
  })
  on('ui.close', (_, e) => {
    shown.delete(e.id)
    return { value: undefined }
  })
  on('ui.panes', () => ({ value: [...shown].map((id) => ({ id, title: 'Progress', isShown: true, isFocused: false })) as never }))
  on('agent.list', () => ({ value: agents.map((a) => ({ ...a, status: 'running' })) as unknown as AgentInfo[] }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('tool.call', (_, e) => ({ result: {}, text: `ran ${String(e.tool)}\nsecond line` }))
  on('agent.report', (_, e) => ({ text: e.text }))
  // The Agent tool: starts the listed agent its description names.
  on('agent.spawn', (_, e) => ({ model: 'opus', agentId: agents.find((a) => a.description === e.description)?.id }))
  return { opened, shown }
}

test('a plan draws one segment per subtask and ◆ after each milestone', async ($, on) => {
  mock.clock(on, { now: 1_000_000 })
  engine(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const r = (await run($, PLAN)) as { result?: unknown }
  // The engine refuses a plugin tool's result unless it is text.
  expect(typeof r.result).toBe('string')
  expect(r.result as string).toContain('1.1 Run it 20 times')

  for (const surface of ['terminal', 'desktop', 'vscode', 'mobile'] as const) {
    const ui = await $.ui.mount({ ...BAND, surface })
    expect(await ui.find({ key: 'seg-1.1' })).toBeDefined()
    expect(await ui.find({ key: 'seg-1.2' })).toBeDefined()
    expect(await ui.find({ key: 'seg-2.1' })).toBeDefined()
    // Only the desktop app has a drawing of its own; the rest draw the terminal's cells.
    expect(await ui.find({ type: 'Text', text: surface === 'desktop' ? MARK : ' ◆ ' })).toBeDefined()
    await ui.unmount()
  }
})

test('no plan, no band', async ($, on) => {
  mock.clock(on)
  engine(on)
  on('ui.render', ($, e) => {
    const { Text } = $.ui.resolve(e)
    return <Text>engine</Text>
  })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect((await ui.find({ type: 'Text' }))?.text).toBe('engine')
  await ui.unmount()
})

test('a narrow bar fills its columns exactly, and a sampled segment still opens its subtask', async ($, on) => {
  mock.clock(on, { now: 1_000_000 })
  const { shown } = engine(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const subtasks = Array.from({ length: 12 }, (_, i) => ({ title: `step ${i + 1}`, size: 'S' }))
  await run($, { action: 'plan', title: 'Many steps', milestones: [{ title: 'All', subtasks }] })
  // 19 cells fit all 12 with ◆ and no gaps; 5 cells sample the plan.
  for (const [cols, segments] of [[20, 12], [6, 5]] as const) {
    const band = await $.ui.mount({ ...BAND, surface: 'terminal', props: { ...BAND.props, bodyColumns: cols } })
    const cells = (await band.findAll({ type: 'Text' })).reduce((n, t) => n + t.text.length, 0)
    expect(cells).toBe(cols - 1)
    expect((await band.findAll({ type: 'Button' })).length).toBe(segments)
    await band.unmount()
  }
  const band = await $.ui.mount({ ...BAND, surface: 'terminal', props: { ...BAND.props, bodyColumns: 6 } })
  const key = (await band.findAll({ type: 'Button' }))[2]!.key!
  await band.press({ key })
  expect(shown.has('progress')).toBe(true)
  await band.unmount()
  const pane = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await pane.find({ type: 'Text', text: `${key.slice('seg-'.length)} · S small · pending` })).toBeDefined()
  await pane.unmount()
})

test('pressing a segment opens the pane at that subtask, with its tool calls', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const { opened } = engine(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await run($, PLAN)
  await run($, { action: 'update', updates: [{ id: '1.1', status: 'running' }] })
  await $.tool.call({ tool: 'Bash', command: 'npx jest checkout', tool_use_id: 'b1' })
  await clock.advance(30_000)
  await run($, { action: 'update', updates: [{ id: '1.1', status: 'done' }, { id: '1.2', status: 'running' }] })

  const band = await $.ui.mount({ ...BAND, surface: 'terminal' })
  await band.press({ key: 'seg-1.1' })
  expect(opened).toContain('progress')
  await band.unmount()

  for (const surface of ['terminal', 'desktop'] as const) {
    const pane = await $.ui.mount({ ...PANE, surface })
    expect(await pane.find({ type: 'Text', text: 'Fix the flaky test' })).toBeDefined()
    expect(await pane.find({ type: 'Text', text: /took 30s/ })).toBeDefined()
    const call = await pane.find({ key: 'call-b1' })
    expect(call?.text).toContain('npx jest checkout')
    await pane.unmount()
  }
})

test('the bar hides while the pane is open and comes back when it closes', async ($, on) => {
  mock.clock(on, { now: 1_000_000 })
  const { shown } = engine(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await run($, PLAN)
  const band = await $.ui.mount({ ...BAND, surface: 'terminal' })
  await band.press({ key: 'seg-1.2' })
  expect(shown.has('progress')).toBe(true)
  expect(await band.find({ key: 'seg-1.1' })).toBeUndefined()
  let pane = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await pane.find({ key: 'row-1.2' })).toBeDefined()
  await pane.unmount()
  await band.unmount()
  // Closed by its mark (a test cannot raise the engine's close, so the pane just
  // goes): the next drawing asks the engine, shows the bar, and a click reopens.
  shown.delete('progress')
  const again = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect(await again.find({ key: 'seg-1.1' })).toBeDefined()
  await again.press({ key: 'seg-1.1' })
  expect(shown.has('progress')).toBe(true)
  expect(await again.find({ key: 'seg-1.1' })).toBeUndefined()
  await again.unmount()
  // /progress opens the overview and hides the bar; /progress clear brings a new plan's bar back.
  await $.command.run({ command: 'progress', args: '' } as never)
  pane = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await pane.find({ key: 'lane-1.1' })).toBeDefined()
  await pane.unmount()
  const hidden = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect(await hidden.find({ key: 'seg-1.1' })).toBeUndefined()
  await hidden.unmount()
  await $.command.run({ command: 'progress', args: 'clear' } as never)
  await run($, PLAN)
  const fresh = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect(await fresh.find({ key: 'seg-1.1' })).toBeDefined()
  await fresh.unmount()
})

test('a subagent is filed under the running subtask in its own color, with its report', async ($, on) => {
  mock.clock(on, { now: 1_000_000 })
  engine(on, [{ id: 'a1', description: 'Find the race', type: 'Explore' }])
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await run($, PLAN)
  await run($, { action: 'update', updates: [{ id: '1.2', status: 'running' }] })
  await $.tool.call({ tool: 'Read', file_path: '/repo/tests/checkout.test.ts', agentId: 'a1' })
  const steps = await run($, {
    agentId: 'a1',
    action: 'plan',
    milestones: [{ title: 'x', subtasks: [{ title: 'Grep for sleeps', size: 'S' }, { title: 'Read the mock', size: 'S' }] }],
  })
  expect(typeof (steps as { result?: unknown }).result).toBe('string')
  expect(JSON.stringify(steps)).toContain('1 Grep for sleeps')
  await $.agent.report({ agentId: 'a1', subagentType: 'Explore', provider: { plugin: 'engine', tier: 'builtin' } as never, status: 'completed', text: 'The test sleeps 500 ms.' })

  const pane = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await pane.press({ key: 'row-1.2' })
  expect(await pane.find({ type: 'Text', text: 'The test sleeps 500 ms.' })).toBeDefined()
  expect(await pane.find({ type: 'Text', text: /Grep for sleeps/ })).toBeDefined()
  await pane.unmount()
})

test('bad input is refused with the reason', async ($, on) => {
  mock.clock(on)
  engine(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const r = await run($, { action: 'update', updates: [{ id: '1.1', status: 'done' }] })
  expect(r).toEqual({ deny: 'There is no plan yet: send action "plan" first.' })
  const bad = await run($, { action: 'plan', milestones: [] })
  expect(bad).toEqual({ deny: 'a plan needs at least one milestone' })
})

test('updates the plan cannot apply are refused, and the rest still go through', async ($, on) => {
  mock.clock(on)
  engine(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await run($, PLAN)
  expect(await run($, { action: 'update', updates: [{ id: '9.9', status: 'done' }] })).toEqual({ deny: 'no subtask 9.9' })
  expect(await run($, { action: 'update', updates: [{ id: '1.1', status: 'finished' }] })).toEqual({
    deny: '1.1: status must be one of pending, running, done, failed, skipped',
  })
  expect(await run($, { action: 'update', updates: [] })).toEqual({ deny: 'update needs updates: [{ id, status }]' })
  expect(await run($, { action: 'add', milestone: '7', subtasks: [{ title: 'x', size: 'S' }] })).toEqual({ deny: 'no milestone 7' })
  expect(await run($, { action: 'restart' })).toEqual({ deny: 'action must be plan, update, add or finish' })
  // None of those changed the plan: 1.1 is still pending, so it can start now.
  const mixed = (await run($, { action: 'update', updates: [{ id: '1.1', status: 'running' }, { id: '9.9', status: 'done' }] })) as { result?: string }
  expect(mixed.result).toBe('Updated 1.1 running. Not applied: no subtask 9.9.')
})

test('the bar fits its width: S, M, L take 1:2:3, and narrow drops the spaces first', () => {
  const plan = buildPlan(PLAN, 0, null) as Plan
  const width = (items: ReturnType<typeof layoutBar>) =>
    items.reduce((n, it) => n + (it.kind === 'sep' ? it.text.length : it.pieces.reduce((m, p) => m + p.text.length, 0)), 0)
  const wide = layoutBar(plan, 80, 0)
  expect(width(wide)).toBe(80)
  const segs = wide.filter((it) => it.kind === 'seg').map((it) => (it.kind === 'seg' ? it.pieces.reduce((m, p) => m + p.text.length, 0) : 0))
  expect(segs[1]! / segs[0]!).toBeGreaterThan(1.8)
  expect(segs[2]! / segs[0]!).toBeGreaterThan(2.7)
  const narrow = layoutBar(plan, 7, 0)
  expect(width(narrow)).toBe(7)
  expect(narrow.some((it) => it.kind === 'sep' && it.text === ' ◆ ')).toBe(false)
})

test('with fewer cells than subtasks the bar samples the plan and keeps its width', () => {
  const many = { title: 'x', milestones: [{ title: 'm', subtasks: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].map((title, i) => ({ title, size: i === 7 ? 'L' : 'S' })) }] }
  const plan = applyUpdates(buildPlan(many, 1_000, null) as Plan, [{ id: '1.1', status: 'done' }, { id: '1.2', status: 'done' }], 1_000).plan
  for (const w of [1, 3, 5, 7]) {
    const items = layoutBar(plan, w, 1_000)
    expect(items.every((it) => it.kind === 'seg')).toBe(true)
    expect(items.reduce((n, it) => n + (it.kind === 'seg' ? it.pieces.reduce((m, p) => m + p.text.length, 0) : 0), 0)).toBe(w)
    // In plan order, each subtask once.
    const ids = items.map((it) => (it.kind === 'seg' ? it.id : ''))
    expect(new Set(ids).size).toBe(ids.length)
    expect([...ids].sort((a, b) => Number(a.split('.')[1]) - Number(b.split('.')[1]))).toEqual(ids)
  }
  // 10 units in 5 cells of 2: the done 1.1–1.2, then 1.3–1.4, 1.5–1.6, 1.7 with half of 1.8, the rest of 1.8.
  const five = layoutBar(plan, 5, 1_000)
  expect(five.map((it) => (it.kind === 'seg' ? `${it.id}×${it.pieces.reduce((m, p) => m + p.text.length, 0)}` : ''))).toEqual(['1.1×1', '1.3×1', '1.5×1', '1.7×1', '1.8×1'])
  expect(five[0]!.kind === 'seg' && five[0]!.pieces[0]!.color).toBe(MAIN_COLOR)
  expect(layoutBar(plan, 0, 1_000)).toEqual([])
})

test('a sampled bar never hides running or failed work, and its done cells follow the done units', () => {
  const twelve = { title: 'x', milestones: [{ title: 'm', subtasks: Array.from({ length: 12 }, (_, i) => ({ title: `s${i + 1}`, size: 'S' })) }] }
  const plan = buildPlan(twelve, 1_000, null) as Plan
  const shown = (items: ReturnType<typeof layoutBar>) => items.map((it) => (it.kind === 'seg' ? it.id : ''))
  // 1.3 sits between two cells' shares and is outweighed in both; it still gets one.
  let p = applyUpdates(plan, [{ id: '1.1', status: 'done' }, { id: '1.2', status: 'done' }, { id: '1.3', status: 'running' }], 1_000).plan
  expect(shown(layoutBar(p, 5, 1_000))).toEqual(['1.1', '1.3', '1.6', '1.9', '1.11'])
  p = applyUpdates(p, [{ id: '1.3', status: 'failed' }], 2_000).plan
  const failed = layoutBar(p, 5, 2_000).find((it) => it.kind === 'seg' && it.id === '1.3')
  expect(failed?.kind === 'seg' && failed.pieces.map((x) => x.color)).toEqual(['error'])
  // Finishing in order: done cells = done units scaled to the width, rounded.
  for (let k = 0; k <= 12; k++) {
    const done = applyUpdates(plan, Array.from({ length: k }, (_, i) => ({ id: `1.${i + 1}`, status: 'done' })), 1_000).plan
    const cells = layoutBar(done, 5, 1_000).reduce((n, it) => {
      if (it.kind !== 'seg' || done.milestones[0]!.subtasks.find((x) => x.id === it.id)!.status !== 'done') return n
      return n + it.pieces.reduce((m, x) => m + x.text.length, 0)
    }, 0)
    expect(cells).toBe(Math.round((k * 5) / 12))
  }
  // Any mix of sizes and statuses, any width: each subtask at most once, in order, and the width exactly.
  let seed = 7
  const rand = (n: number) => (seed = (seed * 1103515245 + 12345) % 2 ** 31) % n
  const statuses = ['pending', 'running', 'done', 'failed', 'skipped'] as const
  for (let round = 0; round < 300; round++) {
    const n = 2 + rand(20)
    const mixed = buildPlan({ title: 'x', milestones: [{ title: 'm', subtasks: Array.from({ length: n }, (_, i) => ({ title: `s${i}`, size: 'SML'[rand(3)] })) }] }, 1_000, null) as Plan
    const q = applyUpdates(mixed, mixed.milestones[0]!.subtasks.map((x) => ({ id: x.id, status: statuses[rand(5)] })), 1_000).plan
    const w = 1 + rand(n - 1)
    const items = layoutBar(q, w, 1_000)
    const ids = shown(items).map((id) => Number(id.split('.')[1]))
    expect(ids).toEqual([...new Set(ids)].sort((x, y) => x - y))
    expect(items.reduce((m, it) => m + (it.kind === 'seg' ? it.pieces.reduce((k2, x) => k2 + x.text.length, 0) : 0), 0)).toBe(w)
  }
})

test('re-sending a plan with the same titles keeps their progress', () => {
  const first = buildPlan(PLAN, 0, null) as Plan
  first.milestones[0]!.subtasks[0]!.status = 'done'
  const again = buildPlan(
    { ...PLAN, milestones: [...PLAN.milestones, { title: 'Verify', subtasks: [{ title: 'Run it 50 times', size: 'M' }] }] },
    5,
    first,
  ) as Plan
  expect(again.id).toBe(first.id)
  expect(again.milestones[0]!.subtasks[0]!.status).toBe('done')
  expect(again.milestones[2]!.subtasks[0]!.id).toBe('3.1')
})

test('a re-sent plan that renumbers subtasks keeps their tool calls with them', async ($, on) => {
  mock.clock(on, { now: 1_000_000 })
  engine(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await run($, PLAN)
  await run($, { action: 'update', updates: [{ id: '1.2', status: 'running' }] })
  await $.tool.call({ tool: 'Bash', command: 'grep -rn sleep tests', tool_use_id: 'race1' })
  // "Add logging" goes in before "Find the race", which becomes 1.3.
  const again = { ...PLAN, milestones: [{ ...PLAN.milestones[0]!, subtasks: [PLAN.milestones[0]!.subtasks[0]!, { title: 'Add logging', size: 'S' }, PLAN.milestones[0]!.subtasks[1]!] }, PLAN.milestones[1]!] }
  expect(String((await run($, again) as { result?: unknown }).result)).toContain('1.3 Find the race (M, running)')

  const pane = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await pane.press({ key: 'row-1.3' })
  expect((await pane.find({ key: 'call-race1' }))?.text).toContain('grep -rn sleep tests')
  await pane.press({ key: 'row-1.2' })
  expect(await pane.find({ key: 'call-race1' })).toBeUndefined()
  expect(await pane.find({ type: 'Text', text: 'No tool calls yet' })).toBeDefined()
  await pane.unmount()

  // The pure step: ids no subtask carried are dropped, other plans' are kept.
  const c = { id: 'x', tool: 'Bash', arg: '', res: '', out: [], by: 'main' }
  expect(rekeyCalls({ 'p/1.2': [c], 'p/1.3': [c], 'q/1.2': [c] }, 'p', { '1.2': '1.3' })).toEqual({ 'p/1.3': [c], 'q/1.2': [c] })
})

test('subagents spawned for different running subtasks are each filed under their own', async ($, on) => {
  mock.clock(on, { now: 1_000_000 })
  engine(on, [
    { id: 'a1', description: '1.1 Loop the test', type: 'Explore' },
    { id: 'a2', description: 'Find the race in checkout', type: 'Explore' },
    { id: 'a3', description: 'Await the mock properly', type: 'general-purpose' },
  ])
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await run($, PLAN)
  await run($, { action: 'update', updates: [{ id: '1.1', status: 'running' }, { id: '1.2', status: 'running' }, { id: '2.1', status: 'running' }] })
  for (const description of ['1.1 Loop the test', 'Find the race in checkout', 'Await the mock properly']) {
    const call = { tool_use_id: `spawn-${description}`, prompt: 'go', description, subagentType: 'Explore', parentModel: 'opus', background: false, fork: false }
    await $.agent.spawn({ ...call, provider: { plugin: 'engine', tier: 'builtin' } } as never)
  }
  // Claude moves on before a1's first call: it stays where it was sent.
  await run($, { action: 'update', updates: [{ id: '1.1', status: 'done' }] })
  await $.tool.call({ tool: 'Bash', command: 'npx jest checkout', tool_use_id: 'a1call', agentId: 'a1' })

  // Each segment is drawn in its own agent's color: a1, a2, a3 in that order.
  const band = await $.ui.mount({ ...BAND, surface: 'terminal' })
  for (const [seg, color] of [['seg-1.1', PALETTE[0]], ['seg-1.2', PALETTE[1]], ['seg-2.1', PALETTE[2]]] as const) {
    expect(colorsOf(await band.find({ key: seg }))).toEqual([color])
  }
  await band.unmount()
  const pane = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await pane.press({ key: 'row-1.1' })
  expect(await pane.find({ key: 'call-a1call' })).toBeDefined()
  await pane.unmount()
})

/** The colors a drawn node's text is in. */
function colorsOf(node: unknown): string[] {
  const out = new Set<string>()
  const walk = (n: unknown) => {
    if (!n || typeof n !== 'object') return
    const { props, children } = n as { props?: { color?: string }; children?: unknown[] }
    if (props?.color) out.add(props.color)
    for (const c of children ?? []) walk(c)
  }
  walk(node)
  return [...out]
}

test('which subtask a subagent is filed under', () => {
  const plan = buildPlan(PLAN, 0, null) as Plan
  const all = applyUpdates(plan, [{ id: '1.1', status: 'running' }, { id: '1.2', status: 'running' }], 10).plan
  expect(hostFor(all, '2.1 Fix it')?.id).toBe('2.1')
  expect(hostFor(all, '[1.1] Loop')?.id).toBe('1.1')
  expect(hostFor(all, 'Look for the race')?.id).toBe('1.2')
  // No word in common, or a version number: the subtask started last.
  expect(hostFor(all, 'Check v1.2.3 notes')?.id).toBe('1.2')
  expect(hostFor(plan, 'anything')?.id).toBe('1.1')
})

test('a subtask marked done without running is not timed, and does not skew the pace', () => {
  const plan = buildPlan(
    { title: 'x', milestones: [{ title: 'm', subtasks: [{ title: 'a', size: 'M' }, { title: 'b', size: 'S' }, { title: 'c', size: 'S' }, { title: 'd', size: 'L' }] }] },
    0,
    null,
  ) as Plan
  let p = applyUpdates(plan, [{ id: '1.1', status: 'running' }], 1_000).plan
  p = applyUpdates(p, [{ id: '1.1', status: 'done' }, { id: '1.2', status: 'done' }, { id: '1.3', status: 'skipped' }], 241_000).plan
  expect(p.milestones[0]!.subtasks[1]!.startedAt).toBeUndefined()
  expect(p.milestones[0]!.subtasks[2]!.startedAt).toBeUndefined()
  expect(unitMs(p)).toBe(120_000)
  expect(timeLeft(p, 241_000)).toBe(360_000)
  // Nothing timed yet: no estimate rather than a wrong one.
  const direct = applyUpdates(plan, [{ id: '1.1', status: 'done' }], 5_000).plan
  expect(timeLeft(direct, 5_000)).toBeUndefined()
})

test('a cleared plan ends: its clock stops and what was open is skipped', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  engine(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await run($, PLAN)
  await run($, { action: 'update', updates: [{ id: '1.1', status: 'running' }] })
  await clock.advance(60_000)
  await $.command.run({ command: 'progress', args: 'clear' } as never)
  await clock.advance(600_000)
  await $.command.run({ command: 'progress', args: '' } as never)
  const pane = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await pane.find({ type: 'Text', text: /0\/3 done · finished in 1m 00s/ })).toBeDefined()
  expect(await pane.find({ type: 'Text', text: /left/ })).toBeUndefined()
  await pane.unmount()
})

test('repeated titles are matched one to one when a plan is re-sent', () => {
  const twice = {
    title: 'x',
    milestones: [
      { title: 'Build', subtasks: [{ title: 'Run tests', size: 'S' }] },
      { title: 'Ship', subtasks: [{ title: 'Run tests', size: 'S' }] },
    ],
  }
  const first = buildPlan(twice, 0, null) as Plan
  const p = applyUpdates(first, [{ id: '1.1', status: 'running' }], 0).plan
  const done = applyUpdates(p, [{ id: '1.1', status: 'done' }], 30_000).plan
  done.milestones[0]!.subtasks[0]!.agents = ['a1']
  const again = replan(twice, 40_000, done)
  if (typeof again === 'string') throw new Error(again)
  const [build, ship] = again.plan.milestones.map((m) => m.subtasks[0]!)
  expect(build!.status).toBe('done')
  expect(ship!.status).toBe('pending')
  expect(ship!.agents).toEqual([])
  expect(build!.agents).not.toBe(done.milestones[0]!.subtasks[0]!.agents)
  // Milestones swapped: each "Run tests" still keeps its own state.
  const swapped = replan({ ...twice, milestones: [twice.milestones[1]!, twice.milestones[0]!] }, 50_000, done)
  if (typeof swapped === 'string') throw new Error(swapped)
  expect(swapped.plan.milestones.map((m) => `${m.title}:${m.subtasks[0]!.status}`)).toEqual(['Ship:pending', 'Build:done'])
  expect(swapped.moved).toEqual({ '1.1': '2.1', '2.1': '1.1' })
})

test('the overview draws a timeline lane per subtask and subagent, and the latest calls from all of them', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const { opened } = engine(on, [{ id: 'a1', description: '1.2 Find the race', type: 'Explore' }])
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await run($, PLAN)
  await run($, { action: 'update', updates: [{ id: '1.1', status: 'running' }] })
  await $.tool.call({ tool: 'Bash', command: 'npx jest checkout', tool_use_id: 'early' })
  await clock.advance(30_000)
  await run($, { action: 'update', updates: [{ id: '1.1', status: 'done' }, { id: '1.2', status: 'running' }] })
  await $.agent.spawn({ tool_use_id: 'sp', prompt: 'go', description: '1.2 Find the race', subagentType: 'Explore', parentModel: 'opus', background: false, fork: false, provider: { plugin: 'engine', tier: 'builtin' } } as never)
  await clock.advance(10_000)
  await $.tool.call({ tool: 'Read', file_path: '/repo/tests/checkout.test.ts', tool_use_id: 'late', agentId: 'a1' })

  await $.command.run({ command: 'progress', args: '' } as never)
  expect(opened).toContain('progress')

  for (const surface of ['terminal', 'desktop'] as const) {
    let pane = await $.ui.mount({ ...PANE, surface })
    // Every subtask at once, the subagent under the one it works on.
    for (const key of ['lane-1.1', 'lane-1.2', 'lane-agent-a1', 'lane-2.1']) expect(await pane.find({ key })).toBeDefined()
    expect((await pane.find({ key: 'lane-1.1' }))?.text).toContain('30s')
    // The lanes stand under their milestones' headings, the ones the subtasks tab has, in the plan's order.
    const said = (await pane.findAll({ type: 'Text' })).map((x) => x.text).join('\n')
    let from = 0
    for (const s of ['1 Reproduce', '1.1 Run it 20 times', '1.2 Find the race', '2 Fix', '2.1 Await the mock']) {
      // Each is found after the one before it (the legend over the tabs names the subagent too).
      from = said.indexOf(s, from)
      expect(from).toBeGreaterThanOrEqual(0)
      from += s.length
    }
    // A narrow pane has a lane on two lines: its name and time, then its track wrapped under them, the pane wide.
    const narrow = ONE_ROW_FROM - 1
    await pane.unmount()
    pane = await $.ui.mount({ ...PANE, props: { ...PANE.props, bodyColumns: narrow }, surface })
    if (surface === 'terminal') {
      const lane = (await pane.find({ key: 'lane-1.1' }))!.text
      expect(lane).toMatch(/^✓ 1\.1 Run it 20 times\s+30s$/)
      expect(lane.length).toBe(narrow)
      const runs = (await pane.findAll({ type: 'Text' })).map((x) => x.text).filter((x) => new RegExp(`^  [■${TRACK}]+$`).test(x))
      expect(runs.length).toBe(4)
      for (const r of runs) expect(r.length).toBe(narrow)
      expect(runs[0]).toMatch(new RegExp(`^  ■+${TRACK}+$`))
    } else {
      const card = (await pane.find({ key: 'lane-1.1' }))!
      expect(fillsIn(card).map((f) => f.color)).toContain(MAIN_COLOR)
      expect(nameColumns(card)).toEqual([])
    }
    // The subagent's lane drops the subtask id it sits under.
    expect((await pane.find({ key: 'lane-agent-a1' }))?.text).toMatch(/^\s*▸ Find the race/)
    // Calls from both subtasks, newest first, each with its subtask id.
    const feed = (await pane.findAll({ type: 'Button' })).filter((b) => b.key?.startsWith('feed-'))
    expect(feed.map((b) => b.key)).toEqual(['feed-late', 'feed-early'])
    expect(feed[0]!.text).toContain('1.2')
    expect(await pane.find({ key: 'row-1.1' })).toBeUndefined()
    await pane.unmount()
    // A pane with the room has a lane on one row: its name, its track, its time.
    const wide = await $.ui.mount({ ...PANE, props: { ...PANE.props, bodyColumns: 80 }, surface })
    if (surface === 'terminal') {
      const lane = (await wide.find({ key: 'lane-1.1' }))!.text
      expect(lane).toMatch(new RegExp(`^✓ 1\\.1 Run it 20 times\\s+■+${TRACK}+\\s+30s$`))
      expect(lane.length).toBe(80)
      // The names' column is as wide as the longest name needs (this one's, after its glyph), and the track starts a cell after it.
      expect(lane.search(new RegExp(`[■${TRACK}]{4}`))).toBe(2 + '1.1 Run it 20 times'.length + 1)
      // Every lane's track starts in the same column, the subagent's too, and no track stands on a line of its own.
      const starts = ['lane-1.1', 'lane-1.2', 'lane-agent-a1', 'lane-2.1'].map(async (key) => (await wide.find({ key }))!.text.search(new RegExp(`[■${TRACK}]{4}`)))
      expect(new Set(await Promise.all(starts)).size).toBe(1)
      expect((await wide.findAll({ type: 'Text' })).map((x) => x.text).filter((x) => new RegExp(`^  [■${TRACK}]+$`).test(x)).length).toBe(0)
    } else {
      expect(fillsIn(await wide.find({ key: 'lane-1.1' })).map((f) => f.color)).toContain(MAIN_COLOR)
      // The name's column has the same width in each of the four lanes.
      const columns = (await Promise.all(['lane-1.1', 'lane-1.2', 'lane-agent-a1', 'lane-2.1'].map((key) => wide.find({ key })))).map((n) => nameColumns(n)[0])
      expect(columns[0]).toBeGreaterThan(6)
      expect(new Set(columns).size).toBe(1)
    }
    await wide.unmount()
    // The narrowest pane that still has a lane on one row.
    const least = await $.ui.mount({ ...PANE, props: { ...PANE.props, bodyColumns: ONE_ROW_FROM }, surface })
    if (surface === 'terminal') {
      expect((await least.find({ key: 'lane-1.1' }))!.text).toMatch(new RegExp(`^✓ 1\\.1 .*… ■+${TRACK}+\\s+30s$`))
      expect((await least.find({ key: 'lane-1.1' }))!.text.length).toBe(ONE_ROW_FROM)
    } else {
      expect(nameColumns(await least.find({ key: 'lane-1.1' }))).toEqual([Math.floor(ONE_ROW_FROM * 0.45)])
    }
    await least.unmount()
  }

  // A call in the feed opens its subtask's details with that call open.
  const pane = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await pane.press({ key: 'feed-early' })
  expect(await pane.find({ key: 'row-1.1' })).toBeDefined()
  expect(await pane.find({ key: 'call-early' })).toBeDefined()
  expect(await pane.find({ type: 'Text', text: 'second line' })).toBeDefined()
  expect(await pane.find({ key: 'lane-1.1' })).toBeUndefined()
  // The tabs switch back and forth.
  await pane.press({ key: 'tab-overview' })
  expect(await pane.find({ key: 'lane-2.1' })).toBeDefined()
  await pane.press({ key: 'lane-1.2' })
  expect(await pane.find({ type: 'Text', text: /Find the race/ })).toBeDefined()
  expect(await pane.find({ key: 'call-late' })).toBeDefined()
  await pane.unmount()
})

test('the timeline places each run along the plan\'s time', () => {
  const T = 1_000_000
  const plan = buildPlan(PLAN, T, null) as Plan
  let p = applyUpdates(plan, [{ id: '1.1', status: 'running' }], T).plan
  p = applyUpdates(p, [{ id: '1.1', status: 'done' }, { id: '1.2', status: 'running' }], T + 50_000).plan
  p.agents.a1 = { id: 'a1', name: 'Explore', type: 'Explore', colorIndex: 0, status: 'completed', subtaskId: '1.2', startedAt: T + 60_000, endedAt: T + 80_000 }
  p.milestones[0]!.subtasks[1]!.agents = ['a1']
  const tl = layoutTimeline(p, 10, T + 100_000)
  const lane = (key: string) => tl.lanes.find((l) => l.key === key)!
  const cells = (key: string) => lane(key).track.map((x) => x.text).join('')
  expect(tl.lanes.map((l) => l.key)).toEqual(['lane-1.1', 'lane-1.2', 'lane-agent-a1', 'lane-2.1'])
  for (const l of tl.lanes) expect(l.track.reduce((n, x) => n + x.text.length, 0)).toBe(10)
  // The first half, the second half to now, the subagent's 60–80s, nothing yet.
  expect(cells('lane-1.1')).toBe('■■■■■' + TRACK.repeat(5))
  expect(cells('lane-1.2')).toBe(TRACK.repeat(5) + '■■■■■')
  expect(cells('lane-agent-a1')).toBe(TRACK.repeat(6) + '■■' + TRACK.repeat(2))
  expect(cells('lane-2.1')).toBe(TRACK.repeat(10))
  expect(lane('lane-1.1').track[0]!.color).toBe(MAIN_COLOR)
  expect(lane('lane-agent-a1').track[1]!.color).toBe(PALETTE[0])
  expect(lane('lane-1.2').track[1]!.color).toBe(PALETTE[0])
  expect(lane('lane-1.1').time).toBe('50s')
  expect(lane('lane-agent-a1').time).toBe('20s')

  // Calls of other plans stay out; untimed ones sort after timed ones.
  const c = (id: string, at?: number) => ({ id, tool: 'Bash', arg: '', res: '', out: [], by: 'main', ...(at ? { at } : {}) })
  const all = { 'p/1.1': [c('old'), c('a', 10)], 'p/1.2': [c('b', 20)], 'q/1.1': [c('x', 99)] }
  expect(planCalls(all, 'p').map((f) => `${f.subtaskId}:${f.call.id}`)).toEqual(['1.2:b', '1.1:a', '1.1:old'])
})

test('done stays in the color of who did it, also once the plan is finished', () => {
  const plan = buildPlan(PLAN, 1_000, null) as Plan
  const running = applyUpdates(plan, [{ id: '1.1', status: 'running' }], 1_000).plan
  const one = applyUpdates(running, [{ id: '1.1', status: 'done' }], 31_000).plan
  const seg = (items: ReturnType<typeof layoutBar>, id: string) => items.find((it) => it.kind === 'seg' && it.id === id)
  const colors = (items: ReturnType<typeof layoutBar>, id: string) => {
    const s = seg(items, id)
    return s?.kind === 'seg' ? [...new Set(s.pieces.map((p) => p.color))] : []
  }
  expect(colors(layoutBar(one, 40, 31_000), '1.1')).toEqual([MAIN_COLOR])
  // Finished: Claude's work stays orange, a subagent's in its color, not dimmed; skipped keeps its dots.
  one.agents.a1 = { id: 'a1', name: 'Fix', type: 'general-purpose', colorIndex: 0, status: 'completed', subtaskId: '2.1', startedAt: 32_000, endedAt: 60_000 }
  one.milestones[1]!.subtasks[0]!.agents = ['a1']
  const over = applyUpdates(one, [{ id: '1.2', status: 'skipped' }, { id: '2.1', status: 'done' }], 61_000).plan
  expect(over.finishedAt).toBe(61_000)
  const bar = layoutBar(over, 40, 61_000)
  expect(colors(bar, '1.1')).toEqual([MAIN_COLOR])
  expect(colors(bar, '2.1')).toEqual([PALETTE[0]])
  const done = seg(bar, '2.1')
  expect(done?.kind === 'seg' && done.pieces.every((p) => !p.dim && /^■+$/.test(p.text))).toBe(true)
  const skipped = seg(bar, '1.2')
  expect(skipped?.kind === 'seg' && skipped.pieces[0]!.color === GREY && skipped.pieces[0]!.text.startsWith(SKIPPED_BLOCK)).toBe(true)
})

/** The colored Boxes a drawn node holds, in order: each one's width and color. */
function fillsIn(node: unknown): { width: string; color: string }[] {
  const out: { width: string; color: string }[] = []
  const walk = (n: unknown) => {
    if (!n || typeof n !== 'object') return
    const { type, props, children } = n as { type?: string; props?: { width?: unknown; backgroundColor?: string }; children?: unknown[] }
    if (type === 'Box' && props?.backgroundColor) out.push({ width: String(props.width), color: props.backgroundColor })
    for (const c of children ?? []) walk(c)
  }
  walk(node)
  return out
}

/** The widths, in columns, of the fixed columns a drawn lane holds for its name: none when its track is wrapped under the name. */
function nameColumns(node: unknown): number[] {
  const out: number[] = []
  const walk = (n: unknown) => {
    if (!n || typeof n !== 'object') return
    const { type, props, children } = n as { type?: string; props?: { width?: unknown; flexShrink?: number; justifyContent?: string }; children?: unknown[] }
    if (type === 'Box' && typeof props?.width === 'number' && props.flexShrink === 0 && props.justifyContent === undefined) out.push(props.width)
    for (const c of children ?? []) walk(c)
  }
  walk(node)
  return out
}

/** The Boxes a drawn node holds that the pointer restyles, in order: each one's width, and its color at rest and under the pointer. */
function hoversIn(node: unknown): { width: string; from: string | undefined; to: string }[] {
  const out: { width: string; from: string | undefined; to: string }[] = []
  const walk = (n: unknown) => {
    if (!n || typeof n !== 'object') return
    const { type, props, hover, children } = n as { type?: string; props?: { width?: unknown; backgroundColor?: string }; hover?: { backgroundColor?: string }; children?: unknown[] }
    if (type === 'Box' && hover?.backgroundColor) out.push({ width: String(props?.width), from: props?.backgroundColor, to: hover.backgroundColor })
    for (const c of children ?? []) walk(c)
  }
  walk(node)
  return out
}

test('the desktop app draws the bar alone, as thin lines sized in percent with a mark between milestones', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const { shown } = engine(on, [{ id: 'a1', description: '1.2 Find the race', type: 'Explore' }])
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await run($, PLAN)
  await run($, { action: 'update', updates: [{ id: '1.1', status: 'running' }] })

  let band = await $.ui.mount({ ...BAND, surface: 'desktop' })
  // Nothing but the bar: its only text is the mark between the two milestones, with none after the last.
  expect((await band.findAll({ type: 'Text' })).map((x) => x.text)).toEqual([MARK])
  expect((await band.findAll({ type: 'Button' })).map((x) => x.key)).toEqual(['seg-1.1', 'seg-1.2', 'seg-2.1'])
  // Just started: the fill is small but there, the rest Claude's color let through.
  expect(fillsIn(await band.find({ key: 'seg-1.1' }))).toEqual([
    { width: `${MIN_FILL}%`, color: MAIN_COLOR },
    { width: `${100 - MIN_FILL}%`, color: 'rgba(217, 119, 87, 0.35)' },
  ])
  expect(fillsIn(await band.find({ key: 'seg-2.1' }))).toEqual([{ width: '100%', color: EMPTY }])
  // The app lights a button in a shape with round corners. Each line's column cuts its button square,
  // and one frame around the lines cuts the bar's two ends round.
  const boxes = await band.findAll({ type: 'Box' })
  expect(boxes.filter((x) => x.props.overflow === 'hidden').length).toBe(1 + 3)
  expect(boxes.filter((x) => x.props.borderStyle !== undefined).map((x) => x.props.borderColor)).toEqual([CLEAR])
  // The band's bar is out of the flow, so its row takes no height, and stands up in the room the app keeps over the row.
  expect(boxes.filter((x) => x.props.position === 'absolute').map((x) => [x.props.borderStyle, x.props.top, x.props.left, x.props.right])).toEqual([['single', BAND_TOP, 0, 0]])
  expect(boxes[0]!.props.position).toBe('relative')
  expect(boxes[1]!.props.position).toBe('absolute')
  // No color is ever `transparent`: the app does not read that name.
  expect(JSON.stringify(boxes)).not.toContain('transparent')
  // Under the pointer a line lifts: the row above takes its colors, its own row
  // gives them up, and an underline shows. The surface does it; no hook runs.
  expect(hoversIn(await band.find({ key: 'seg-1.1' }))).toEqual([
    { width: `${MIN_FILL}%`, from: undefined, to: MAIN_COLOR },
    { width: `${100 - MIN_FILL}%`, from: undefined, to: 'rgba(217, 119, 87, 0.35)' },
    { width: `${MIN_FILL}%`, from: MAIN_COLOR, to: CLEAR },
    { width: `${100 - MIN_FILL}%`, from: 'rgba(217, 119, 87, 0.35)', to: CLEAR },
    { width: '100%', from: undefined, to: 'text' },
  ])
  await band.unmount()

  // Done in Claude's color; a subagent still running is its own color let through, then solid.
  await clock.advance(30_000)
  await run($, { action: 'update', updates: [{ id: '1.1', status: 'done' }, { id: '1.2', status: 'running' }] })
  await $.tool.call({ tool: 'Read', file_path: '/repo/tests/checkout.test.ts', tool_use_id: 'r1', agentId: 'a1' })
  band = await $.ui.mount({ ...BAND, surface: 'desktop' })
  expect(fillsIn(await band.find({ key: 'seg-1.1' }))).toEqual([{ width: '100%', color: MAIN_COLOR }])
  expect(fillsIn(await band.find({ key: 'seg-1.2' }))).toEqual([{ width: '100%', color: tint(PALETTE[0]!, 0.5) }])
  await band.unmount()
  // Its own steps show inside its line: done solid, running half through, pending faint.
  await run($, {
    agentId: 'a1',
    action: 'plan',
    milestones: [{ title: 'x', subtasks: [{ title: 'Grep', size: 'S' }, { title: 'Read', size: 'S' }, { title: 'Report', size: 'S' }, { title: 'Recheck', size: 'S' }] }],
  })
  await run($, { agentId: 'a1', action: 'update', updates: [{ id: '1', status: 'done' }, { id: '2', status: 'running' }] })
  band = await $.ui.mount({ ...BAND, surface: 'desktop' })
  expect(fillsIn(await band.find({ key: 'seg-1.2' }))).toEqual([
    { width: '25%', color: PALETTE[0] },
    { width: '25%', color: tint(PALETTE[0]!, 0.5) },
    { width: '25%', color: tint(PALETTE[0]!, 0.18) },
    { width: '25%', color: tint(PALETTE[0]!, 0.18) },
  ])
  await band.unmount()
  await $.agent.report({ agentId: 'a1', subagentType: 'Explore', provider: { plugin: 'engine', tier: 'builtin' } as never, status: 'completed', text: 'Found it.' })
  await run($, { action: 'update', updates: [{ id: '2.1', status: 'skipped', note: 'not needed' }] })
  band = await $.ui.mount({ ...BAND, surface: 'desktop' })
  expect(fillsIn(await band.find({ key: 'seg-1.2' }))).toEqual([{ width: '100%', color: PALETTE[0] }])
  // Skipped: a dashed line.
  expect(fillsIn(await band.find({ key: 'seg-2.1' })).map((f) => f.color)).toEqual([GREY, GREY, GREY, GREY, GREY])

  // A line opens the pane at its subtask, and the bar steps aside.
  await band.press({ key: 'seg-1.2' })
  expect(shown.has('progress')).toBe(true)
  expect(await band.find({ key: 'seg-1.2' })).toBeUndefined()
  await band.unmount()
  const pane = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await pane.find({ type: 'Text', text: '1.2 · M medium' })).toBeDefined()
  // In the pane's own bar the subtask shown stays lifted over its underline; the others lift under the pointer.
  expect(fillsIn(await pane.find({ key: 'seg-1.2' }))).toEqual([{ width: '100%', color: PALETTE[0] }, { width: '100%', color: 'text' }])
  expect(hoversIn(await pane.find({ key: 'seg-1.2' }))).toEqual([])
  expect(fillsIn(await pane.find({ key: 'seg-1.1' }))).toEqual([{ width: '100%', color: MAIN_COLOR }])
  expect(hoversIn(await pane.find({ key: 'seg-1.1' })).length).toBe(3)
  await pane.unmount()
})

test('in the desktop pane the selected subtask\'s details are under the list, as in the terminal', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  engine(on)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await run($, PLAN)
  await run($, { action: 'update', updates: [{ id: '1.1', status: 'running' }] })
  await $.tool.call({ tool: 'Bash', command: 'npx jest checkout', tool_use_id: 'b1' })
  await clock.advance(30_000)
  await run($, { action: 'update', updates: [{ id: '1.1', status: 'done' }, { id: '1.2', status: 'running' }] })

  const pane = await $.ui.mount({ ...PANE, surface: 'desktop' })
  const texts = async () => (await pane.findAll({ type: 'Text' })).map((x) => x.text)
  // The running subtask is the one shown.
  expect(await pane.find({ type: 'Text', text: '1.2 · M medium' })).toBeDefined()
  expect(await pane.find({ type: 'Text', text: /^▸ running · started .* so far/ })).toBeDefined()
  expect(await pane.find({ key: 'call-b1' })).toBeUndefined()
  // Picking the first row shows its details after the last row, not under its own.
  await pane.press({ key: 'row-1.1' })
  const shownNow = await texts()
  expect(shownNow).toContain('1.1 · S small')
  expect(shownNow).not.toContain('1.2 · M medium')
  expect(shownNow.indexOf('1.1 · S small')).toBeGreaterThan(shownNow.indexOf('Await the mock'))
  expect(await pane.find({ type: 'Text', text: /^✓ done · started .* took 30s/ })).toBeDefined()
  // A call opens its output in the app's code block and closes it again.
  expect(await pane.find({ type: 'Code' })).toBeUndefined()
  await pane.press({ key: 'call-b1' })
  expect((await pane.find({ type: 'Code' }))?.props.source).toBe('npx jest checkout\nran Bash\nsecond line')
  await pane.press({ key: 'call-b1' })
  expect(await pane.find({ type: 'Code' })).toBeUndefined()
  // The tabs: both the same shape, the active one filled.
  expect((await pane.find({ key: 'tabbox-subtask' }))?.props.backgroundColor).toBeDefined()
  expect((await pane.find({ key: 'tabbox-overview' }))?.props.backgroundColor).toBeUndefined()
  expect(JSON.stringify(await pane.findAll({ type: 'Box' }))).not.toContain('transparent')
  // A line of the header's bar opens its subtask, from the overview too.
  await pane.press({ key: 'tab-overview' })
  expect((await pane.find({ key: 'tabbox-overview' }))?.props.backgroundColor).toBeDefined()
  expect(await pane.find({ key: 'row-1.1' })).toBeUndefined()
  expect(await texts()).not.toContain('1.1 · S small')
  await pane.press({ key: 'seg-2.1' })
  expect(await pane.find({ type: 'Text', text: '2.1 · L large' })).toBeDefined()
  expect(await pane.find({ type: 'Text', text: /^○ pending · not started/ })).toBeDefined()
  await pane.unmount()

  // Minimized, it is a glance: what is running, the bar and the count, nothing to press.
  const widget = await $.ui.mount({ ...PANE, surface: 'desktop', props: { ...PANE.props, placement: 'widget' } })
  expect((await widget.findAll({ type: 'Button' })).length).toBe(0)
  expect(await widget.find({ type: 'Text', text: /Find the race/ })).toBeDefined()
  expect(await widget.find({ type: 'Text', text: /^1\/3 done/ })).toBeDefined()
  await widget.unmount()
})

test('an earlier plan opens from the list under the pane, with its own subtasks and calls, and the way back', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  engine(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await run($, PLAN)
  await run($, { action: 'update', updates: [{ id: '1.1', status: 'running' }] })
  await $.tool.call({ tool: 'Bash', command: 'npx jest checkout', tool_use_id: 'old1' })
  await clock.advance(30_000)
  await run($, { action: 'finish' })
  await clock.advance(5_000)
  // A new task replaces it: the first plan joins the earlier ones.
  await run($, { action: 'plan', title: 'Write the changelog', milestones: [{ title: 'Write', subtasks: [{ title: 'Draft it', size: 'S' }, { title: 'Proofread', size: 'S' }, { title: 'Post it', size: 'S' }] }] })
  await run($, { action: 'update', updates: [{ id: '1.1', status: 'running' }] })

  for (const surface of ['terminal', 'desktop'] as const) {
    const pane = await $.ui.mount({ ...PANE, surface })
    const texts = async () => (await pane.findAll({ type: 'Text' })).map((x) => x.text).join('\n')
    const others = async () => (await pane.findAll({ type: 'Button' })).filter((b) => b.key?.startsWith('plan-') && b.key !== 'plan-back')
    expect(await texts()).toContain('Write the changelog')
    expect(await pane.find({ key: 'plan-back' })).toBeUndefined()
    const [earlier, ...rest] = await others()
    expect(rest.length).toBe(0)
    expect(earlier!.text).toContain('Fix the flaky test')
    // Opened, the pane is that plan's: its title, its subtasks, the calls made under it.
    await pane.press({ key: earlier!.key! })
    expect(await texts()).toContain('Fix the flaky test')
    expect(await texts()).toContain('earlier plan')
    expect(await pane.find({ key: 'row-2.1' })).toBeDefined()
    await pane.press({ key: 'row-1.1' })
    expect(await pane.find({ key: 'call-old1' })).toBeDefined()
    await pane.press({ key: 'tab-overview' })
    expect(await pane.find({ key: 'feed-old1' })).toBeDefined()
    // The current plan heads the list of the others, and the button over the title goes back to it too.
    const back = await others()
    expect(back.map((b) => b.text).join('\n')).toContain('Write the changelog')
    expect(back.map((b) => b.text).join('\n')).toContain('current')
    await pane.press({ key: 'plan-back' })
    expect(await pane.find({ key: 'plan-back' })).toBeUndefined()
    expect(await pane.find({ key: 'feed-old1' })).toBeUndefined()
    expect(await pane.find({ key: 'lane-1.3' })).toBeDefined()
    // From the list as well.
    await pane.press({ key: earlier!.key! })
    expect(await pane.find({ key: 'plan-back' })).toBeDefined()
    await pane.press({ key: back[0]!.key! })
    expect(await pane.find({ key: 'plan-back' })).toBeUndefined()
    await pane.press({ key: 'tab-subtask' })
    await pane.unmount()
  }

  // Opening the pane from the bar or the command shows the current plan, whatever was open.
  const pane = await $.ui.mount({ ...PANE, surface: 'desktop' })
  const earlier = (await pane.findAll({ type: 'Button' })).find((b) => b.key?.startsWith('plan-'))!
  await pane.press({ key: earlier.key! })
  expect(await pane.find({ key: 'plan-back' })).toBeDefined()
  await $.command.run({ command: 'progress', args: '' } as never)
  expect(await pane.find({ key: 'plan-back' })).toBeUndefined()
  // So does a new plan.
  await pane.press({ key: earlier.key! })
  await run($, { action: 'plan', title: 'A third task', milestones: [{ title: 'Do', subtasks: [{ title: 'One', size: 'S' }, { title: 'Two', size: 'S' }, { title: 'Three', size: 'S' }] }] })
  expect(await pane.find({ key: 'plan-back' })).toBeUndefined()
  expect((await pane.findAll({ type: 'Text' })).map((x) => x.text).join('\n')).toContain('A third task')
  await pane.unmount()
})

test('/progress takes a word: where the pane opens, the plan as text or as a file, the bar hidden, the earlier plans', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const { shown } = engine(on, [{ id: 'a1', description: '1.2 Find the race', type: 'Explore' }])
  const written: { path: string; data: string }[] = []
  let refuseWrites = false
  on('fs.write', (_, e) => {
    const w = e as unknown as { path: string; text: string }
    // Thrown, the hook is skipped and nothing answers the write: the call rejects, as in a folder that cannot be written.
    if (refuseWrites) throw new Error('read-only folder')
    written.push({ path: w.path, data: w.text })
    return { value: undefined } as never
  })
  on('session.cwd', () => ({ value: '/repo' }) as never)
  const say = async (args: string) => (await $.command.run({ command: 'progress', args } as never)).text ?? ''
  await $.session.start({ cwd: '/repo', surface: 'desktop', isInteractive: true })

  expect(await say('status')).toContain('No plan yet')
  expect(await say('hide')).toContain('no plan is running')
  expect(await say('help')).toContain('- status:')
  expect(await say('nonsense')).toMatch(/does not know "nonsense"[\s\S]*- status:/)

  await run($, PLAN)
  await run($, { action: 'update', updates: [{ id: '1.1', status: 'running' }] })
  await $.tool.call({ tool: 'Bash', command: 'npx jest | tee `log`', tool_use_id: 'c1' })
  await clock.advance(30_000)
  await run($, { action: 'update', updates: [{ id: '1.1', status: 'done' }, { id: '1.2', status: 'running' }, { id: '2.1', status: 'skipped', note: 'not needed' }] })
  await $.tool.call({ tool: 'Read', file_path: '/repo/a.ts', tool_use_id: 'c2', agentId: 'a1' })

  // The plan as text: a line per subtask under its milestone, a subagent under its subtask.
  const status = await say('status')
  expect(status.split('\n')[0]).toMatch(/^Fix the flaky test · 1\/3 done/)
  expect(status).toContain('\n\n1 Reproduce\n- ✓ 1.1 Run it 20 times · S · 30s\n- ▸ 1.2 Find the race · M · ')
  expect(status).toMatch(/\n {2}- ▸ 1\.2 Find the race \(Explore\) · running · /)
  expect(status).toContain('- – 2.1 Await the mock · L · not needed')

  // Where the pane opens.
  const pane = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await say('subtasks')).toContain('on the subtasks')
  expect(await pane.find({ key: 'row-1.1' })).toBeDefined()
  expect(await say('')).toBe('Progress pane opened.')
  expect(await pane.find({ key: 'lane-1.1' })).toBeDefined()
  expect(await say('1.1')).toBe('Progress pane opened at 1.1 Run it 20 times.')
  expect(await pane.find({ key: 'call-c1' })).toBeDefined()
  expect(await say('9.9')).toBe('No subtask 9.9 in this plan.')
  expect(await say('close')).toBe('Progress pane closed.')
  expect(shown.has('progress')).toBe(false)

  // The bar hides while the plan goes on, and comes back when asked or with a new plan.
  const band = await $.ui.mount({ ...BAND, surface: 'desktop' })
  expect(await band.find({ key: 'seg-1.1' })).toBeDefined()
  expect(await say('hide')).toContain('hidden')
  expect(await band.find({ key: 'seg-1.1' })).toBeUndefined()
  await run($, { action: 'update', updates: [{ id: '1.2', status: 'done' }] })
  expect(await band.find({ key: 'seg-1.1' })).toBeUndefined()
  expect(await say('show')).toBe('Progress bar shown.')
  expect(await band.find({ key: 'seg-1.1' })).toBeDefined()
  await say('hide')

  // The plan as a file: always the one fixed name in the working folder, whatever comes after the word.
  expect(await say('export')).toBe('Plan written to progress-export.md in /repo.')
  expect(await say('export /tmp/out.md')).toBe('Plan written to progress-export.md in /repo. export takes no path: it always writes that file.')
  // The engine hands a hook the path in full: a bare name is under the working folder.
  expect(written.length).toBe(2)
  for (const w of written) expect(w.path).toMatch(/(^|\/)progress-export\.md$/)
  refuseWrites = true
  expect(await say('export')).toMatch(/^Could not write progress-export\.md: /)
  refuseWrites = false
  expect(written.length).toBe(2)
  const md = written[0]!.data
  expect(md).toMatch(/^# Fix the flaky test\n\n2\/3 done/)
  expect(md).toContain('## 1 Reproduce')
  expect(md).toContain('### ✓ 1.1 Run it 20 times\n\ndone · S small · started ')
  expect(md).toContain('**1.2 Find the race** (Explore) · running')
  // A call's text cannot break the table's row.
  expect(md).toContain('| Bash | npx jest tee log | ran Bash |')
  expect(md).toContain('Note: not needed')

  // A new plan shows its bar again. The first is now the earlier one.
  await run($, { action: 'plan', title: 'Write the changelog', milestones: [{ title: 'Write', subtasks: [{ title: 'Draft it', size: 'S' }, { title: 'Proofread', size: 'S' }, { title: 'Post it', size: 'S' }] }] })
  expect(await band.find({ key: 'seg-1.1' })).toBeDefined()
  await band.unmount()
  expect(await say('2')).toBe('There is one earlier plan: /progress last.')
  expect(await say('last')).toBe('Progress pane opened on an earlier plan: Fix the flaky test.')
  expect(await pane.find({ key: 'plan-back' })).toBeDefined()
  expect(await pane.find({ key: 'feed-c1' })).toBeDefined()
  expect(await say('current')).toBe('Progress pane opened.')
  expect(await pane.find({ key: 'plan-back' })).toBeUndefined()

  // Forgetting drops the earlier plans and their calls, and keeps the current plan's.
  await run($, { action: 'update', updates: [{ id: '1.1', status: 'running' }] })
  await $.tool.call({ tool: 'Bash', command: 'git log', tool_use_id: 'c3' })
  expect(await say('forget')).toBe('Forgot 1 earlier plan and the tool calls made under it.')
  expect((await pane.findAll({ type: 'Button' })).filter((b) => b.key?.startsWith('plan-')).length).toBe(0)
  expect(await pane.find({ key: 'feed-c3' })).toBeDefined()
  expect(await say('last')).toBe('No earlier plans.')
  expect(await say('forget')).toBe('No earlier plans to forget.')
  await pane.unmount()
})

test('the names of lanes on one row take the longest name\'s columns, within bounds', () => {
  const lane = (label: string, isAgent = false) => ({ key: label, subtaskId: '1.1', isAgent, label, status: 'done' as const, color: 'x', track: [], time: '' })
  // The glyph and its space, then the name; a subagent's is indented by two more.
  expect(laneLabelColumns([lane('1.1 Read'), lane('1.2 Read the model')], 120)).toBe(2 + 18)
  expect(laneLabelColumns([lane('1.1 Read'), lane('Explore it', true)], 120)).toBe(2 + 2 + 10)
  // A proportional font needs less than a column a character.
  expect(laneLabelColumns([lane('1.2 Read the model')], 120, 0.5)).toBe(2 + 9)
  // At most 30, and no more than 45% of the pane; never under 6.
  expect(laneLabelColumns([lane('x'.repeat(80))], 120)).toBe(30)
  expect(laneLabelColumns([lane('x'.repeat(80))], 40)).toBe(18)
  expect(laneLabelColumns([], 120)).toBe(6)
})
