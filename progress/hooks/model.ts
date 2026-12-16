// The plan, what changes it, and how it is laid out as a bar. No `$` here:
// every function is pure, so the tests can call them directly.
import type { AgentRun, Call, Calls, Milestone, Plan, Size, Status, Subtask } from '../types'

export const UNITS: Record<Size, number> = { S: 1, M: 2, L: 3 }
export const SIZE_WORD: Record<Size, string> = { S: 'small', M: 'medium', L: 'large' }
/** Subagent colors, in the order agents first show up. Claude's own is the theme's. */
export const PALETTE = ['#6FA8FF', '#4FC1B0', '#B48CFF', '#F07AB0', '#E5C07B', '#7FD17F']
export const MAIN_COLOR = 'claude'
export const GREY = 'inactive'
export const LINE = '━'
export const SKIPPED_LINE = '╌'
/** Seconds one size unit takes before any subtask has finished. */
export const DEFAULT_UNIT_MS = 60_000
export const PAST_LIMIT = 5
export const CALLS_PER_SUBTASK = 40

const TERMINAL: readonly Status[] = ['done', 'failed', 'skipped']
export const isTerminal = (s: Status): boolean => TERMINAL.includes(s)

export type SubtaskInput = { title?: unknown; size?: unknown; description?: unknown }
export type MilestoneInput = { title?: unknown; subtasks?: unknown }
export type UpdateInput = { id?: unknown; status?: unknown; note?: unknown }

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T
const text = (v: unknown, max: number): string =>
  typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : ''

export function sizeOf(v: unknown): Size {
  const s = typeof v === 'string' ? v.trim().toUpperCase() : ''
  return s === 'S' || s === 'L' ? s : 'M'
}

function subtaskFrom(input: SubtaskInput, id: string): Subtask | string {
  const title = text(input?.title, 120)
  if (!title) return `subtask ${id} has no title`
  const description = text(input?.description, 600)
  return { id, title, size: sizeOf(input?.size), status: 'pending', agents: [], ...(description ? { description } : {}) }
}

/**
 * A new plan from the tool's input. Where the plan it replaces is unfinished,
 * a subtask with the same title keeps its status, timing and agents, so a
 * re-sent plan reads as a change to the old one.
 */
export function buildPlan(input: { title?: unknown; milestones?: unknown }, now: number, previous: Plan | null): Plan | string {
  const milestones = Array.isArray(input.milestones) ? (input.milestones as MilestoneInput[]) : []
  if (milestones.length === 0) return 'a plan needs at least one milestone'
  const old = new Map<string, Subtask>()
  if (previous && !previous.finishedAt) for (const s of allSubtasks(previous)) old.set(s.title.toLowerCase(), s)
  const out: Milestone[] = []
  for (const [mi, m] of milestones.entries()) {
    const id = String(mi + 1)
    const title = text(m?.title, 80) || `Milestone ${id}`
    const subs = Array.isArray(m?.subtasks) ? (m.subtasks as SubtaskInput[]) : []
    if (subs.length === 0) return `milestone ${id} has no subtasks`
    const subtasks: Subtask[] = []
    for (const [si, s] of subs.entries()) {
      const made = subtaskFrom(s, `${id}.${si + 1}`)
      if (typeof made === 'string') return made
      const kept = old.get(made.title.toLowerCase())
      subtasks.push(kept ? { ...made, status: kept.status, note: kept.note, startedAt: kept.startedAt, endedAt: kept.endedAt, agents: kept.agents } : made)
    }
    out.push({ id, title, subtasks })
  }
  const carried = out.some((m) => m.subtasks.some((s) => s.status !== 'pending'))
  const keep = carried && previous && !previous.finishedAt ? previous : null
  const agents: Record<string, AgentRun> = {}
  if (keep) {
    // An agent keeps working under its subtask's new id.
    const byOldId = new Map(allSubtasks(keep).map((s) => [s.id, s.title.toLowerCase()]))
    const byTitle = new Map(out.flatMap((m) => m.subtasks).map((s) => [s.title.toLowerCase(), s.id]))
    for (const a of Object.values(keep.agents)) {
      const newId = byTitle.get(byOldId.get(a.subtaskId) ?? '')
      if (newId) agents[a.id] = { ...a, subtaskId: newId }
    }
  }
  return {
    id: keep ? keep.id : String(now),
    title: text(input.title, 100) || 'Plan',
    milestones: out,
    agents,
    startedAt: keep ? keep.startedAt : now,
  }
}

export const allSubtasks = (plan: Plan): Subtask[] => plan.milestones.flatMap((m) => m.subtasks)

export const findSubtask = (plan: Plan, id: string): Subtask | undefined => allSubtasks(plan).find((s) => s.id === id)

/** The subtask Claude started last and has not finished. */
export function activeSubtask(plan: Plan): Subtask | undefined {
  let best: Subtask | undefined
  for (const s of allSubtasks(plan)) if (s.status === 'running' && (!best || (s.startedAt ?? 0) >= (best.startedAt ?? 0))) best = s
  return best
}

export const firstPending = (plan: Plan): Subtask | undefined => allSubtasks(plan).find((s) => s.status === 'pending')

function setStatus(s: Subtask, status: Status, note: string, now: number): void {
  s.status = status
  if (note) s.note = note
  if (status === 'pending') {
    delete s.startedAt
    delete s.endedAt
  } else if (status === 'running') {
    if (!s.startedAt || s.endedAt) s.startedAt = now
    delete s.endedAt
  } else {
    s.startedAt ??= now
    s.endedAt = now
  }
}

const STATUSES: readonly Status[] = ['pending', 'running', 'done', 'failed', 'skipped']

/** Applies status changes to a list of subtasks in place; answers what it could not apply. */
function applyTo(list: Subtask[], updates: UpdateInput[], now: number): { done: string[]; errors: string[] } {
  const done: string[] = []
  const errors: string[] = []
  for (const u of updates) {
    const id = text(u?.id, 20)
    const status = STATUSES.find((s) => s === u?.status)
    const target = list.find((s) => s.id === id)
    if (!target) errors.push(`no subtask ${id || '(no id)'}`)
    else if (!status) errors.push(`${id}: status must be one of ${STATUSES.join(', ')}`)
    else {
      setStatus(target, status, text(u?.note, 300), now)
      done.push(`${id} ${status}`)
    }
  }
  return { done, errors }
}

export function applyUpdates(plan: Plan, updates: UpdateInput[], now: number): { plan: Plan; done: string[]; errors: string[] } {
  const next = clone(plan)
  const { done, errors } = applyTo(allSubtasks(next), updates, now)
  return { plan: settle(next, now), done, errors }
}

/** Marks the plan finished once every subtask has ended, and reopens it when one has not. */
export function settle(plan: Plan, now: number): Plan {
  const ended = allSubtasks(plan).every((s) => isTerminal(s.status))
  if (ended && !plan.finishedAt) return { ...plan, finishedAt: now }
  if (!ended && plan.finishedAt) {
    const { finishedAt: _, ...open } = plan
    return open
  }
  return plan
}

export function addSubtasks(plan: Plan, input: { milestone?: unknown; title?: unknown; subtasks?: unknown }, now: number): Plan | string {
  const subs = Array.isArray(input.subtasks) ? (input.subtasks as SubtaskInput[]) : []
  if (subs.length === 0) return 'add needs subtasks'
  const next = clone(plan)
  const milestoneId = text(input.milestone, 10)
  let target: Milestone | undefined
  if (milestoneId) {
    target = next.milestones.find((m) => m.id === milestoneId)
    if (!target) return `no milestone ${milestoneId}`
  } else {
    const id = String(next.milestones.length + 1)
    target = { id, title: text(input.title, 80) || `Milestone ${id}`, subtasks: [] }
    next.milestones.push(target)
  }
  for (const s of subs) {
    const made = subtaskFrom(s, `${target.id}.${target.subtasks.length + 1}`)
    if (typeof made === 'string') return made
    target.subtasks.push(made)
  }
  return settle(next, now)
}

/** Stops the plan here: whatever has not ended is skipped. */
export function finishPlan(plan: Plan, now: number, note: string): Plan {
  const next = clone(plan)
  for (const s of allSubtasks(next)) if (!isTerminal(s.status)) setStatus(s, 'skipped', note, now)
  return { ...next, finishedAt: next.finishedAt ?? now }
}

// --- A subagent's own plan: flat steps numbered 1, 2, 3 ---

export function buildSteps(input: { milestones?: unknown }): Subtask[] | string {
  const milestones = Array.isArray(input.milestones) ? (input.milestones as MilestoneInput[]) : []
  const flat = milestones.flatMap((m) => (Array.isArray(m?.subtasks) ? (m.subtasks as SubtaskInput[]) : []))
  if (flat.length === 0) return 'a plan needs at least one subtask'
  const out: Subtask[] = []
  for (const [i, s] of flat.entries()) {
    const made = subtaskFrom(s, String(i + 1))
    if (typeof made === 'string') return made
    out.push(made)
  }
  return out
}

export function applyAgentAction(agent: AgentRun, input: Record<string, unknown>, now: number): { agent: AgentRun; message: string } | string {
  const next = clone(agent)
  const action = input.action
  if (action === 'plan') {
    const steps = buildSteps(input)
    if (typeof steps === 'string') return steps
    next.steps = steps
    return { agent: next, message: `Steps set: ${steps.map((s) => `${s.id} ${s.title}`).join(' · ')}. Mark each running, then done.` }
  }
  const steps = next.steps ?? []
  if (action === 'update') {
    const updates = Array.isArray(input.updates) ? (input.updates as UpdateInput[]) : []
    const { done, errors } = applyTo(steps, updates, now)
    if (done.length === 0) return errors.join('; ') || 'no updates'
    next.steps = steps
    return { agent: next, message: `Updated ${done.join(', ')}.${errors.length ? ` Not applied: ${errors.join('; ')}.` : ''}` }
  }
  if (action === 'add') {
    const subs = Array.isArray(input.subtasks) ? (input.subtasks as SubtaskInput[]) : []
    for (const s of subs) {
      const made = subtaskFrom(s, String(steps.length + 1))
      if (typeof made === 'string') return made
      steps.push(made)
    }
    next.steps = steps
    return { agent: next, message: `Added; steps now ${steps.length}.` }
  }
  if (action === 'finish') {
    for (const s of steps) if (!isTerminal(s.status)) setStatus(s, 'skipped', text(input.note, 300), now)
    next.steps = steps
    return { agent: next, message: 'Finished.' }
  }
  return 'action must be plan, update, add or finish'
}

// --- Time ---

/** How long one size unit has taken so far in this plan. */
export function unitMs(plan: Plan): number {
  let ms = 0
  let units = 0
  for (const s of allSubtasks(plan)) {
    if (s.status === 'done' && s.startedAt && s.endedAt) {
      ms += s.endedAt - s.startedAt
      units += UNITS[s.size]
    }
  }
  return units > 0 ? Math.max(5_000, ms / units) : DEFAULT_UNIT_MS
}

export function elapsed(plan: Plan, now: number): number {
  return (plan.finishedAt ?? now) - plan.startedAt
}

/** A rough estimate of the time left, or undefined before anything has finished. */
export function timeLeft(plan: Plan, now: number): number | undefined {
  if (plan.finishedAt) return 0
  const subs = allSubtasks(plan)
  if (!subs.some((s) => s.status === 'done')) return undefined
  const per = unitMs(plan)
  let left = 0
  for (const s of subs) {
    const est = UNITS[s.size] * per
    if (s.status === 'pending') left += est
    else if (s.status === 'running') left += Math.max(est * 0.1, est - (now - (s.startedAt ?? now)))
  }
  return left
}

/** How far along a running subtask looks, from its size and the plan's pace: at most 90%. */
export function runningFraction(plan: Plan, s: Subtask, now: number): number {
  const est = UNITS[s.size] * unitMs(plan)
  return Math.min(0.9, Math.max(0, (now - (s.startedAt ?? now)) / est))
}

export function fmtDuration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000))
  if (s < 60) return `${s}s`
  const m = Math.floor(s / 60)
  if (m < 60) return `${m}m ${String(s % 60).padStart(2, '0')}s`
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`
}

export function fmtClock(ms: number): string {
  const d = new Date(ms)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

export function counts(plan: Plan): { done: number; total: number } {
  const subs = allSubtasks(plan)
  return { done: subs.filter((s) => s.status === 'done').length, total: subs.length }
}

export function statsLine(plan: Plan, now: number): string {
  const { done, total } = counts(plan)
  if (plan.finishedAt) return `${done}/${total} done · finished in ${fmtDuration(elapsed(plan, now))}`
  const left = timeLeft(plan, now)
  return `${done}/${total} done · ${fmtDuration(elapsed(plan, now))}${left === undefined ? '' : ` · ~${fmtDuration(left).replace(/ \d+s$/, '')} left`}`
}

/** What the tool answers after a plan: the ids Claude refers to from then on. */
export function planText(plan: Plan): string {
  const lines = plan.milestones.map((m) => `${m.id} ${m.title}: ${m.subtasks.map((s) => `${s.id} ${s.title} (${s.size}${s.status !== 'pending' ? `, ${s.status}` : ''})`).join(' · ')}`)
  return `Plan shown to the user. IDs:\n${lines.join('\n')}\nMark a subtask running when you start it and done when it ends.`
}

export function nextHint(plan: Plan): string {
  if (plan.finishedAt) return ' The plan is finished.'
  if (activeSubtask(plan)) return ''
  const p = firstPending(plan)
  return p ? ` Next pending: ${p.id} ${p.title}.` : ''
}

// --- Tool calls ---

export function argOf(input: Record<string, unknown>): string {
  for (const k of ['command', 'file_path', 'notebook_path', 'pattern', 'url', 'description', 'query', 'prompt', 'path']) {
    const v = input[k]
    if (typeof v === 'string' && v.trim()) return text(v, 200)
  }
  for (const [k, v] of Object.entries(input)) {
    if (k !== 'tool' && k !== 'tool_use_id' && k !== 'agentId' && typeof v === 'string' && v.trim()) return text(v, 200)
  }
  return ''
}

export function resultOf(tool: string, r: { deny?: string; text?: string; isError?: true }): Pick<Call, 'res' | 'out' | 'isError'> {
  if (typeof r.deny === 'string') return { res: 'refused', out: r.deny.split('\n').slice(0, 6).map((l) => l.slice(0, 160)), isError: true }
  const body = typeof r.text === 'string' ? r.text : ''
  const lines = body.split('\n')
  const out = lines.filter((l) => l.trim()).slice(0, 6).map((l) => l.slice(0, 160))
  let res: string
  if (tool === 'Read' && !r.isError) res = `${lines.length} lines`
  else res = (out[0] ?? (r.isError ? 'error' : 'done')).trim().slice(0, 40)
  return { res: r.isError ? `error: ${res}` : res, out, ...(r.isError ? { isError: true } : {}) }
}

export function addCall(all: Calls, key: string, call: Call): Calls {
  const list = (all[key] ?? []).filter((c) => c.id !== call.id)
  return { ...all, [key]: [...list, call].slice(-CALLS_PER_SUBTASK) }
}

export function endCall(all: Calls, key: string, id: string, patch: Partial<Call>): Calls {
  const list = all[key]
  if (!list) return all
  return { ...all, [key]: list.map((c) => (c.id === id ? { ...c, ...patch, isRunning: false } : c)) }
}

// --- The bar ---

export type Piece = { text: string; color: string; dim?: boolean }
export type BarItem = { kind: 'seg'; id: string; pieces: Piece[] } | { kind: 'sep'; text: string }

/** Splits `total` cells by weight, largest remainders first, each part at least `min`. */
export function split(total: number, weights: number[], min = 1): number[] {
  const n = weights.length
  if (n === 0) return []
  const room = Math.max(0, total - min * n)
  const sum = weights.reduce((a, b) => a + b, 0) || n
  const raw = weights.map((w) => (w * room) / sum)
  const out = raw.map((r) => Math.floor(r))
  let left = room - out.reduce((a, b) => a + b, 0)
  const order = raw.map((r, i) => [r - Math.floor(r), i] as const).sort((a, b) => b[0] - a[0])
  for (let k = 0; left > 0; k = (k + 1) % n, left--) out[order[k]![1]]! += 1
  return out.map((c) => c + min)
}

export const agentColor = (a: AgentRun): string => PALETTE[a.colorIndex % PALETTE.length]!

function stepPieces(steps: Subtask[], width: number, color: string): Piece[] {
  const cells = split(width, steps.map(() => 1))
  return steps.map((s, i) => {
    const w = cells[i]!
    if (s.status === 'done') return { text: LINE.repeat(w), color }
    if (s.status === 'running') return { text: LINE.repeat(w), color, dim: true }
    if (s.status === 'failed') return { text: LINE.repeat(w), color: 'error' }
    if (s.status === 'skipped') return { text: SKIPPED_LINE.repeat(w), color: GREY }
    return { text: LINE.repeat(w), color: GREY }
  })
}

/** One subtask's cells: its status, and a stripe for each subagent on it. */
export function subtaskPieces(plan: Plan, s: Subtask, width: number, now: number): Piece[] {
  if (width <= 0) return []
  if (s.status === 'pending') return [{ text: LINE.repeat(width), color: GREY }]
  if (s.status === 'skipped') return [{ text: SKIPPED_LINE.repeat(width), color: GREY }]
  if (s.status === 'failed') return [{ text: LINE.repeat(width), color: 'error' }]
  const agents = s.agents.map((id) => plan.agents[id]).filter((a): a is AgentRun => !!a)
  if (agents.length > 0 && width >= agents.length) {
    const cells = split(width, agents.map(() => 1))
    return agents.flatMap((a, i) => {
      const w = cells[i]!
      const color = agentColor(a)
      if (s.status === 'done' || a.status === 'completed') return [{ text: LINE.repeat(w), color }]
      if (a.status === 'failed') return [{ text: LINE.repeat(w), color: 'error' }]
      if (a.status === 'stopped') return [{ text: LINE.repeat(w), color: GREY }]
      if (a.steps && a.steps.length > 0 && w >= a.steps.length) return stepPieces(a.steps, w, color)
      return [{ text: LINE.repeat(w), color, dim: true }]
    })
  }
  if (s.status === 'done') return [{ text: LINE.repeat(width), color: MAIN_COLOR }]
  const filled = width === 1 ? 1 : Math.min(width - 1, Math.max(1, Math.round(width * runningFraction(plan, s, now))))
  return [
    { text: LINE.repeat(filled), color: MAIN_COLOR },
    { text: LINE.repeat(width - filled), color: MAIN_COLOR, dim: true },
  ]
}

/**
 * The bar across `width` cells: a segment per subtask sized by S/M/L, a blank
 * cell between subtasks and ` ◆ ` after each milestone. Short of room it drops
 * the spaces around ◆, then the blank cells.
 */
export function layoutBar(plan: Plan, width: number, now: number): BarItem[] {
  const subs = allSubtasks(plan)
  const miles = plan.milestones.length
  const inner = subs.length - miles
  const modes = [
    { mark: ' ◆ ', gap: 1 },
    { mark: '◆', gap: 1 },
    { mark: '◆', gap: 0 },
    { mark: '', gap: 0 },
  ]
  const mode = modes.find((m) => width - inner * m.gap - miles * m.mark.length >= subs.length) ?? modes[3]!
  const room = Math.max(subs.length, width - inner * mode.gap - miles * mode.mark.length)
  const cells = split(room, subs.map((s) => UNITS[s.size]))
  const dim = !!plan.finishedAt
  const items: BarItem[] = []
  let k = 0
  for (const m of plan.milestones) {
    m.subtasks.forEach((s, i) => {
      if (i > 0 && mode.gap) items.push({ kind: 'sep', text: ' '.repeat(mode.gap) })
      const pieces = subtaskPieces(plan, s, cells[k]!, now).map((p) => (dim ? { ...p, dim: true } : p))
      items.push({ kind: 'seg', id: s.id, pieces })
      k += 1
    })
    if (mode.mark) items.push({ kind: 'sep', text: mode.mark })
  }
  return items
}

export function glyphOf(status: Status): string {
  return status === 'done' ? '✓' : status === 'running' ? '▸' : status === 'failed' ? '✗' : status === 'skipped' ? '–' : '○'
}

export function fit(s: string, width: number): string {
  if (width <= 0) return ''
  if (s.length <= width) return s.padEnd(width)
  return width === 1 ? '…' : `${s.slice(0, width - 1)}…`
}
