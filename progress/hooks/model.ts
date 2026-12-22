// The plan, what changes it, and how it is laid out as a bar. No `$` here:
// every function is pure, so the tests can call them directly.
import type { AgentRun, Call, Calls, Milestone, Plan, Size, Status, Subtask } from '../types'

export const UNITS: Record<Size, number> = { S: 1, M: 2, L: 3 }
export const SIZE_WORD: Record<Size, string> = { S: 'small', M: 'medium', L: 'large' }
/** Subagent colors, in the order agents first show up. Claude's own is the theme's. */
export const PALETTE = ['#6FA8FF', '#4FC1B0', '#B48CFF', '#F07AB0', '#E5C07B', '#7FD17F']
export const MAIN_COLOR = 'claude'
export const GREY = 'inactive'
/** Pending segments: a darker grey than GREY, so work not started stays in the background. */
export const PENDING_COLOR = 'subtle'
export const BLOCK = '■'
export const SKIPPED_BLOCK = '⠶'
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
 * Pairs each new subtask with at most one old one of the same title: first
 * within a milestone of the same title, then anywhere. Answers new id → old.
 */
function matchTitles(previous: Milestone[], next: Milestone[]): Map<string, Subtask> {
  const pool = previous.flatMap((m) => m.subtasks.map((s) => ({ s, milestone: m.title.toLowerCase(), isUsed: false })))
  const pairs = new Map<string, Subtask>()
  const pass = (sameMilestone: boolean) => {
    for (const m of next) {
      for (const s of m.subtasks) {
        if (pairs.has(s.id)) continue
        const title = s.title.toLowerCase()
        const hit = pool.find((o) => !o.isUsed && o.s.title.toLowerCase() === title && (!sameMilestone || o.milestone === m.title.toLowerCase()))
        if (!hit) continue
        hit.isUsed = true
        pairs.set(s.id, hit.s)
      }
    }
  }
  pass(true)
  pass(false)
  return pairs
}

/**
 * A new plan from the tool's input, and where each carried subtask moved
 * (old id → new id). Where the plan it replaces is unfinished, a subtask with
 * the same title keeps its status, timing and agents, so a re-sent plan reads
 * as a change to the old one.
 */
export function replan(
  input: { title?: unknown; milestones?: unknown },
  now: number,
  previous: Plan | null,
): { plan: Plan; moved: Record<string, string> } | string {
  const milestones = Array.isArray(input.milestones) ? (input.milestones as MilestoneInput[]) : []
  if (milestones.length === 0) return 'a plan needs at least one milestone'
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
      subtasks.push(made)
    }
    out.push({ id, title, subtasks })
  }
  const open = previous && !previous.finishedAt ? previous : null
  const pairs = open ? matchTitles(open.milestones, out) : new Map<string, Subtask>()
  const moved: Record<string, string> = {}
  for (const m of out) {
    m.subtasks = m.subtasks.map((s) => {
      const kept = pairs.get(s.id)
      if (!kept) return s
      moved[kept.id] = s.id
      const timing = { ...(kept.startedAt ? { startedAt: kept.startedAt } : {}), ...(kept.endedAt ? { endedAt: kept.endedAt } : {}) }
      return { ...s, status: kept.status, ...(kept.note ? { note: kept.note } : {}), ...timing, agents: [...kept.agents] }
    })
  }
  const carried = out.some((m) => m.subtasks.some((s) => s.status !== 'pending'))
  const keep = carried ? open : null
  const agents: Record<string, AgentRun> = {}
  if (keep) {
    // An agent keeps working under its subtask's new id.
    for (const a of Object.values(keep.agents)) {
      const newId = moved[a.subtaskId]
      if (newId) agents[a.id] = { ...a, subtaskId: newId }
    }
  }
  const plan: Plan = {
    id: keep ? keep.id : String(now),
    title: text(input.title, 100) || 'Plan',
    milestones: out,
    agents,
    startedAt: keep ? keep.startedAt : now,
  }
  return { plan, moved: keep ? moved : {} }
}

export function buildPlan(input: { title?: unknown; milestones?: unknown }, now: number, previous: Plan | null): Plan | string {
  const r = replan(input, now, previous)
  return typeof r === 'string' ? r : r.plan
}

/**
 * Tool calls follow their subtask when a re-sent plan renumbers it. A plan's
 * calls under an id no subtask carried over are dropped, so a new subtask that
 * took that id starts with none.
 */
export function rekeyCalls(all: Calls, planId: string, moved: Record<string, string>): Calls {
  const prefix = `${planId}/`
  const out: Calls = {}
  for (const [key, list] of Object.entries(all)) {
    if (!key.startsWith(prefix)) out[key] = list
    else {
      const to = moved[key.slice(prefix.length)]
      if (to) out[`${prefix}${to}`] = list
    }
  }
  return out
}

export const allSubtasks = (plan: Plan): Subtask[] => plan.milestones.flatMap((m) => m.subtasks)

/** How a milestone stands, for its heading: `done`, `2 of 3` once it has started, nothing before. */
export function milestoneState(m: Milestone): string {
  const n = m.subtasks.filter((s) => s.status === 'done').length
  return n === m.subtasks.length ? 'done' : m.subtasks.some((s) => s.status !== 'pending') ? `${n} of ${m.subtasks.length}` : ''
}

export const findSubtask = (plan: Plan, id: string): Subtask | undefined => allSubtasks(plan).find((s) => s.id === id)

/** The subtask Claude started last and has not finished. */
export function activeSubtask(plan: Plan): Subtask | undefined {
  let best: Subtask | undefined
  for (const s of allSubtasks(plan)) if (s.status === 'running' && (!best || (s.startedAt ?? 0) >= (best.startedAt ?? 0))) best = s
  return best
}

export const firstPending = (plan: Plan): Subtask | undefined => allSubtasks(plan).find((s) => s.status === 'pending')

/** The subtask the pane shows before the person picks one: the running one, else the last that started, else the first. */
export function defaultSelection(plan: Plan): string {
  const subs = allSubtasks(plan)
  return (activeSubtask(plan) ?? [...subs].reverse().find((s) => s.status !== 'pending') ?? subs[0])?.id ?? ''
}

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
    // One that ends without having run keeps no start: it was never timed.
    s.endedAt = now
  }
}

/** Ran for a measurable time: marked running, then ended later. */
export const isTimed = (s: Subtask): boolean => s.startedAt !== undefined && s.endedAt !== undefined && s.endedAt > s.startedAt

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

/** Puts a plan away: one still open ends now, and what has not ended is skipped. */
export function retire(plan: Plan, now: number, note: string): Plan {
  return plan.finishedAt ? plan : finishPlan(plan, now, note)
}

// --- Which subtask a subagent works on ---

const words = (s: string): Set<string> => new Set(s.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 3))

/**
 * The subtask a new subagent is filed under: its parent agent's; else the
 * subtask id its description starts with ("2.1 Review the model"); else, with
 * several running, the one whose title shares the most words with the
 * description; else the one Claude started last; else the first pending.
 */
export function hostFor(plan: Plan, description: string, parent?: AgentRun): Subtask | undefined {
  const viaParent = parent ? findSubtask(plan, parent.subtaskId) : undefined
  if (viaParent) return viaParent
  const named = /^\s*[[(]?(\d+\.\d+)(?![.\d]*\d)/.exec(description)?.[1]
  const byId = named ? findSubtask(plan, named) : undefined
  if (byId) return byId
  const running = allSubtasks(plan).filter((s) => s.status === 'running')
  if (running.length > 1) {
    const asked = words(description)
    const score = (s: Subtask) => [...words(s.title)].filter((w) => asked.has(w)).length
    const ranked = running.map((s) => ({ s, n: score(s) })).sort((a, b) => b.n - a.n)
    if (ranked[0]!.n > 0 && ranked[0]!.n > (ranked[1]?.n ?? 0)) return ranked[0]!.s
  }
  return activeSubtask(plan) ?? firstPending(plan)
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
    if (s.status === 'done' && isTimed(s)) {
      ms += s.endedAt! - s.startedAt!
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
  if (!subs.some((s) => s.status === 'done' && isTimed(s))) return undefined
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

/** How long a plan that has ended ran for. */
export const ranFor = (plan: Plan): number => (plan.finishedAt ?? plan.startedAt) - plan.startedAt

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

/** A subtask in one line of text: how it stands, what it is, its size and time, and why it ended as it did. */
function subtaskLine(plan: Plan, s: Subtask, now: number): string {
  const time = rowTime(plan, s, now)
  return `${glyphOf(s.status)} ${s.id} ${s.title} · ${s.size}${time ? ` · ${time}` : ''}${s.note ? ` · ${s.note}` : ''}`
}

const agentsOf = (plan: Plan, s: Subtask): AgentRun[] => s.agents.map((id) => plan.agents[id]).filter((a): a is AgentRun => !!a)

/**
 * The plan in text, for the chat: where no pane is drawn it is the whole view.
 * Lists and blank lines only, so it reads the same as plain lines and as Markdown.
 */
export function statusText(plan: Plan, now: number): string {
  const out = [`${plan.title} · ${statsLine(plan, now)}`]
  for (const m of plan.milestones) {
    out.push('', `${m.id} ${m.title}`)
    for (const s of m.subtasks) {
      out.push(`- ${subtaskLine(plan, s, now)}`)
      for (const a of agentsOf(plan, s)) out.push(`  - ${glyphOf(AGENT_STATUS[a.status])} ${a.name} (${a.type}) · ${a.status} · ${fmtDuration((a.endedAt ?? now) - a.startedAt)}`)
    }
  }
  return out.join('\n')
}

/** A file name from a plan's title: its letters and digits, lowercase, at most 48 characters. */
export function slugOf(title: string): string {
  return (
    title
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48)
      .replace(/-+$/, '') || 'plan'
  )
}

/** One line of a table cell or list item: no line breaks, and no pipe or backtick to end it early. */
const flat = (s: string) => s.replace(/[|`]/g, ' ').replace(/\s+/g, ' ').trim()

/** The plan as a Markdown document: every subtask with its timing, who worked on it and the tool calls made under it. */
export function exportMarkdown(plan: Plan, all: Calls, now: number): string {
  const out = [`# ${plan.title}`, '', statsLine(plan, now), '', `Started ${new Date(plan.startedAt).toISOString()}${plan.finishedAt ? `, finished ${new Date(plan.finishedAt).toISOString()}` : ', still running'}.`]
  for (const m of plan.milestones) {
    out.push('', `## ${m.id} ${m.title}`)
    for (const s of m.subtasks) {
      out.push('', `### ${glyphOf(s.status)} ${s.id} ${s.title}`, '', `${s.status} · ${s.size} ${SIZE_WORD[s.size]} · ${timingText(plan, s, now)}`)
      if (s.description) out.push('', s.description)
      if (s.note) out.push('', `Note: ${s.note}`)
      for (const a of agentsOf(plan, s)) {
        out.push('', `**${flat(a.name)}** (${a.type}) · ${a.status} · ${fmtDuration((a.endedAt ?? now) - a.startedAt)}`)
        if (a.steps?.length) out.push('', ...a.steps.map((st) => `- ${glyphOf(st.status)} ${flat(st.title)}`))
        if (a.report) out.push('', ...a.report.split('\n').map((l) => `> ${l}`))
      }
      const list = all[`${plan.id}/${s.id}`] ?? []
      if (list.length) {
        out.push('', '| Tool | Given | Result |', '| --- | --- | --- |')
        for (const c of list) out.push(`| ${flat(c.tool)} | ${flat(c.arg)} | ${flat(c.res)} |`)
      }
    }
  }
  return `${out.join('\n')}\n`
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

/** Ends a call where it was filed, or wherever a re-sent plan moved it since. */
export function endCall(all: Calls, key: string, id: string, patch: Partial<Call>): Calls {
  const where = all[key]?.some((c) => c.id === id) ? key : Object.keys(all).find((k) => all[k]!.some((c) => c.id === id))
  if (!where) return all
  return { ...all, [where]: all[where]!.map((c) => (c.id === id ? { ...c, ...patch, isRunning: false } : c)) }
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
    if (s.status === 'done') return { text: BLOCK.repeat(w), color }
    if (s.status === 'running') return { text: BLOCK.repeat(w), color, dim: true }
    if (s.status === 'failed') return { text: BLOCK.repeat(w), color: 'error' }
    if (s.status === 'skipped') return { text: SKIPPED_BLOCK.repeat(w), color: GREY }
    return { text: BLOCK.repeat(w), color: PENDING_COLOR }
  })
}

/** One subtask's cells: its status, and a stripe for each subagent on it. */
export function subtaskPieces(plan: Plan, s: Subtask, width: number, now: number): Piece[] {
  if (width <= 0) return []
  if (s.status === 'pending') return [{ text: BLOCK.repeat(width), color: PENDING_COLOR }]
  if (s.status === 'skipped') return [{ text: SKIPPED_BLOCK.repeat(width), color: GREY }]
  if (s.status === 'failed') return [{ text: BLOCK.repeat(width), color: 'error' }]
  const agents = s.agents.map((id) => plan.agents[id]).filter((a): a is AgentRun => !!a)
  if (agents.length > 0 && width >= agents.length) {
    const cells = split(width, agents.map(() => 1))
    return agents.flatMap((a, i) => {
      const w = cells[i]!
      const color = agentColor(a)
      if (s.status === 'done' || a.status === 'completed') return [{ text: BLOCK.repeat(w), color }]
      if (a.status === 'failed') return [{ text: BLOCK.repeat(w), color: 'error' }]
      if (a.status === 'stopped') return [{ text: BLOCK.repeat(w), color: GREY }]
      if (a.steps && a.steps.length > 0 && w >= a.steps.length) return stepPieces(a.steps, w, color)
      return [{ text: BLOCK.repeat(w), color, dim: true }]
    })
  }
  if (s.status === 'done') return [{ text: BLOCK.repeat(width), color: MAIN_COLOR }]
  const filled = width === 1 ? 1 : Math.min(width - 1, Math.max(1, Math.round(width * runningFraction(plan, s, now))))
  return [
    { text: BLOCK.repeat(filled), color: MAIN_COLOR },
    { text: BLOCK.repeat(width - filled), color: PENDING_COLOR },
  ]
}

/**
 * The bar across `width` cells: a segment per subtask sized by S/M/L, a blank
 * cell between subtasks and ` ◆ ` after each milestone. Short of room it drops
 * the spaces around ◆, then the blank cells; with fewer cells than subtasks,
 * it samples the plan (sampleBar).
 */
export function layoutBar(plan: Plan, width: number, now: number): BarItem[] {
  const subs = allSubtasks(plan)
  if (width < subs.length) return sampleBar(plan, subs, width, now)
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
  const items: BarItem[] = []
  let k = 0
  for (const m of plan.milestones) {
    m.subtasks.forEach((s, i) => {
      if (i > 0 && mode.gap) items.push({ kind: 'sep', text: ' '.repeat(mode.gap) })
      // A finished plan keeps its colors: each done segment stays in the color of who did it.
      items.push({ kind: 'seg', id: s.id, pieces: subtaskPieces(plan, s, cells[k]!, now) })
      k += 1
    })
    if (mode.mark) items.push({ kind: 'sep', text: mode.mark })
  }
  return items
}

/** How a sampled cell ranks a subtask's status: a failure first, then work running, then the rest. */
const CELL_RANK: Record<Status, number> = { failed: 2, running: 1, done: 0, skipped: 0, pending: 0 }

/**
 * The bar when not every subtask can have a cell. Each cell covers an equal
 * share of the plan's S/M/L units and shows the status covering most of it, so
 * the done cells follow the done units. Then every failed, then running,
 * subtask still without a cell takes the one it covers most, so neither is
 * ever hidden. A subtask's cells run together as one segment.
 */
function sampleBar(plan: Plan, subs: Subtask[], width: number, now: number): BarItem[] {
  if (width <= 0 || subs.length === 0) return []
  const total = subs.reduce((n, s) => n + UNITS[s.size], 0)
  const spans: { s: Subtask; a: number; b: number }[] = []
  for (const s of subs) {
    const a = spans.length ? spans[spans.length - 1]!.b : 0
    spans.push({ s, a, b: a + UNITS[s.size] })
  }
  // What each cell covers: subtask and units, in plan order.
  const cells = Array.from({ length: width }, (_, i) => {
    const a = (i * total) / width
    const b = ((i + 1) * total) / width
    return spans.map((sp) => ({ s: sp.s, u: Math.min(b, sp.b) - Math.max(a, sp.a) })).filter((o) => o.u > 1e-9)
  })
  const most = (list: { s: Subtask; u: number }[]) => list.reduce((x, y) => (y.u > x.u ? y : x)).s
  const shows = cells.map((over) => {
    const by = new Map<Status, number>()
    for (const o of over) by.set(o.s.status, (by.get(o.s.status) ?? 0) + o.u)
    // A tie goes to the status met first, earlier in the plan.
    const top = [...by].reduce((x, y) => (y[1] > x[1] ? y : x))[0]
    return most(over.filter((o) => o.s.status === top))
  })
  for (const status of ['failed', 'running'] as const) {
    for (const s of subs) {
      if (s.status !== status || shows.includes(s)) continue
      // Only a cell showing something of lower rank is taken. Such a cell sits at
      // the end of its subtask's run, since s covers part of it.
      const at = cells
        .map((over, i) => ({ i, u: over.find((o) => o.s === s)?.u ?? 0 }))
        .filter((c) => c.u > 0 && CELL_RANK[shows[c.i]!.status] < CELL_RANK[status])
        .sort((x, y) => y.u - x.u)[0]
      if (at) shows[at.i] = s
    }
  }
  const runs: { s: Subtask; cells: number }[] = []
  for (const s of shows) {
    const last = runs[runs.length - 1]
    if (last && last.s === s) last.cells += 1
    else runs.push({ s, cells: 1 })
  }
  return runs.map(({ s, cells: n }) => ({ kind: 'seg', id: s.id, pieces: subtaskPieces(plan, s, n, now) }))
}

// --- The pane ---

/** Who a subtask's row is drawn for: its first subagent, else Claude; grey before it runs. */
export function whoColor(plan: Plan, s: Subtask): string {
  if (s.status === 'failed') return 'error'
  if (s.status === 'pending' || s.status === 'skipped') return GREY
  const first = s.agents[0] ? plan.agents[s.agents[0]] : undefined
  return first ? agentColor(first) : MAIN_COLOR
}

/** A row's time: how long it ran or has run, an estimate before it starts, blank if never timed. */
export function rowTime(plan: Plan, s: Subtask, now: number): string {
  if (s.startedAt) return fmtDuration((s.endedAt ?? now) - s.startedAt)
  return isTerminal(s.status) ? '' : `~${fmtDuration(UNITS[s.size] * unitMs(plan)).replace(/ \d+s$/, '')}`
}

/** A subtask's timing in words: when it started and how long it took, or its estimate. */
export function timingText(plan: Plan, s: Subtask, now: number): string {
  const ran = s.startedAt ? fmtDuration((s.endedAt ?? now) - s.startedAt) : ''
  const est = fmtDuration(UNITS[s.size] * unitMs(plan))
  if (!s.startedAt) {
    if (!s.endedAt) return `not started · estimate ~${est}`
    return `${s.status} at ${fmtClock(s.endedAt)}${s.status === 'done' ? ' · not timed: never marked running' : ''}`
  }
  return s.endedAt ? `started ${fmtClock(s.startedAt)} · took ${ran}` : `started ${fmtClock(s.startedAt)} · ${ran} so far · estimate ~${est}`
}

/** The overview's empty track: where nothing ran. */
export const TRACK = '·'

const AGENT_STATUS: Record<AgentRun['status'], Status> = { running: 'running', completed: 'done', failed: 'failed', stopped: 'skipped' }

/**
 * From this many columns a lane is one row: its name, its track, its time.
 * Under it the track wraps to a row of its own beneath the name, the pane wide.
 */
export const ONE_ROW_FROM = 36

/** Whether a pane this many columns wide has room for a lane on one row. */
export const isOneRow = (columns: number): boolean => columns >= ONE_ROW_FROM

/**
 * How many columns the lanes' names take when a lane is one row: the longest
 * name's (a subagent's is indented by two), so the tracks start right after
 * the names and all at the same place; at most 30, and no more than 45% of
 * the pane, which leaves the track its room and cuts a longer name short.
 * `perChar` is how much of a column a character takes: 1 in the terminal's
 * cells, less in a proportional font.
 */
export function laneLabelColumns(lanes: Lane[], columns: number, perChar = 1): number {
  const longest = Math.max(0, ...lanes.map((l) => 2 + (l.isAgent ? 2 : 0) + Math.ceil(l.label.length * perChar)))
  return Math.max(6, Math.min(longest, 30, Math.floor(columns * 0.45)))
}

/** One row of the overview's timeline: a subtask, or a subagent under it. */
export type Lane = {
  key: string
  subtaskId: string
  isAgent: boolean
  label: string
  status: Status
  color: string
  track: Piece[]
  time: string
}

/**
 * The cells [a, b) that `from`..`to` covers on a track of `width` cells
 * running from `t0` to `t1`: at least one, so a short span still shows.
 */
export function spanCells(from: number, to: number, t0: number, t1: number, width: number): [number, number] {
  const span = Math.max(1, t1 - t0)
  const at = (t: number) => ((Math.min(t1, Math.max(t0, t)) - t0) / span) * width
  const a = Math.max(0, Math.min(width - 1, Math.floor(at(from))))
  const b = Math.max(a + 1, Math.min(width, Math.ceil(at(to))))
  return [a, b]
}

type Span = { from: number; to: number; color: string; dim?: boolean }

function trackPieces(width: number, t0: number, t1: number, span?: Span): Piece[] {
  if (width <= 0) return []
  if (!span) return [{ text: TRACK.repeat(width), color: PENDING_COLOR }]
  const [a, b] = spanCells(span.from, span.to, t0, t1, width)
  const out: Piece[] = []
  if (a > 0) out.push({ text: TRACK.repeat(a), color: PENDING_COLOR })
  out.push({ text: BLOCK.repeat(b - a), color: span.color, ...(span.dim ? { dim: true } : {}) })
  if (b < width) out.push({ text: TRACK.repeat(width - b), color: PENDING_COLOR })
  return out
}

/** Where a subtask sits in time: from its start to its end, or to now while it runs. */
function subtaskSpan(s: Subtask, t1: number, color: string): Span | undefined {
  if (s.status === 'pending') return undefined
  if (s.startedAt) return { from: s.startedAt, to: s.endedAt ?? t1, color }
  // Ended without being marked running: one faint cell where it ended.
  if (s.endedAt && (s.status === 'done' || s.status === 'failed')) return { from: s.endedAt, to: s.endedAt, color, dim: true }
  return undefined
}

/**
 * The overview's timeline: a lane per subtask, and one per subagent under the
 * subtask it worked on, each a track of `width` cells across the plan's time,
 * from its start to its end or to now.
 */
export function layoutTimeline(plan: Plan, width: number, now: number): { start: number; end: number; lanes: Lane[] } {
  const t0 = plan.startedAt
  const t1 = Math.max(t0 + 1, plan.finishedAt ?? now)
  const lanes: Lane[] = []
  for (const s of allSubtasks(plan)) {
    const color = whoColor(plan, s)
    lanes.push({
      key: `lane-${s.id}`,
      subtaskId: s.id,
      isAgent: false,
      label: `${s.id} ${s.title}`,
      status: s.status,
      color,
      track: trackPieces(width, t0, t1, subtaskSpan(s, t1, color)),
      time: rowTime(plan, s, now),
    })
    for (const id of s.agents) {
      const a = plan.agents[id]
      if (!a) continue
      const c = a.status === 'failed' ? 'error' : a.status === 'stopped' ? GREY : agentColor(a)
      const end = a.endedAt ?? t1
      lanes.push({
        key: `lane-agent-${a.id}`,
        subtaskId: s.id,
        isAgent: true,
        // Under its subtask's lane, the id it was sent with ("2.1 Review") says nothing more.
        label: a.name.replace(/^\s*[[(]?\d+\.\d+[\])]?[\s:.-]+(?=\S)/, '') || a.name,
        status: AGENT_STATUS[a.status],
        color: c,
        track: trackPieces(width, t0, t1, { from: a.startedAt, to: end, color: c }),
        time: fmtDuration(end - a.startedAt),
      })
    }
  }
  return { start: t0, end: t1, lanes }
}

export type FiledCall = { call: Call; subtaskId: string }

/** Every tool call of a plan with the subtask it is filed under, newest first. */
export function planCalls(all: Calls, planId: string): FiledCall[] {
  const prefix = `${planId}/`
  const out: { f: FiledCall; i: number }[] = []
  for (const [key, list] of Object.entries(all)) {
    if (!key.startsWith(prefix)) continue
    for (const call of list) out.push({ f: { call, subtaskId: key.slice(prefix.length) }, i: out.length })
  }
  // Calls stored before `at` was kept sort after the timed ones, in filing order.
  return out.sort((x, y) => (y.f.call.at ?? 0) - (x.f.call.at ?? 0) || y.i - x.i).map((x) => x.f)
}

export function glyphOf(status: Status): string {
  return status === 'done' ? '✓' : status === 'running' ? '▸' : status === 'failed' ? '✗' : status === 'skipped' ? '–' : '○'
}

export function fit(s: string, width: number): string {
  if (width <= 0) return ''
  if (s.length <= width) return s.padEnd(width)
  return width === 1 ? '…' : `${s.slice(0, width - 1)}…`
}
