import { expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { AgentInfo, On, ToolCallInput } from 'claude-code'

import { buildPlan, layoutBar } from '../hooks/model'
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
  on('command.register', () => ({ value: { command: 'progress' } }))
  on('tool.register', () => ({ value: { tool: TOOL } }))
  on('ui.open', (_, e) => {
    opened.push(e.id)
    return { value: { isPlaced: true } }
  })
  on('ui.close', () => ({ value: undefined }))
  on('agent.list', () => ({ value: agents.map((a) => ({ ...a, status: 'running' })) as unknown as AgentInfo[] }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('tool.call', (_, e) => ({ result: {}, text: `ran ${String(e.tool)}\nsecond line` }))
  on('agent.report', (_, e) => ({ text: e.text }))
  return { opened }
}

test('a plan draws one segment per subtask and ◆ after each milestone', async ($, on) => {
  mock.clock(on, { now: 1_000_000 })
  engine(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const r = (await run($, PLAN)) as { result?: unknown }
  // The engine refuses a plugin tool's result unless it is text.
  expect(typeof r.result).toBe('string')
  expect(r.result as string).toContain('1.1 Run it 20 times')

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...BAND, surface })
    expect(await ui.find({ key: 'seg-1.1' })).toBeDefined()
    expect(await ui.find({ key: 'seg-1.2' })).toBeDefined()
    expect(await ui.find({ key: 'seg-2.1' })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: ' ◆ ' })).toBeDefined()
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
