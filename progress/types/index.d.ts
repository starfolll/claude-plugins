export type Status = 'pending' | 'running' | 'done' | 'failed' | 'skipped'
export type Size = 'S' | 'M' | 'L'

/** One subtask of a plan, or one step of a subagent's own plan. */
export type Subtask = {
  id: string
  title: string
  size: Size
  description?: string
  status: Status
  /** Why it failed or was skipped, or anything Claude added when it ended. */
  note?: string
  startedAt?: number
  endedAt?: number
  /** Subagents that worked on it, by agent id. Empty: Claude's own work. */
  agents: string[]
}

export type Milestone = { id: string; title: string; subtasks: Subtask[] }

export type AgentRun = {
  id: string
  name: string
  type: string
  /** Index into the subagent palette. */
  colorIndex: number
  status: 'running' | 'completed' | 'failed' | 'stopped'
  report?: string
  /** The subtask of the main plan it works under. */
  subtaskId: string
  /** The subagent's own plan, flattened. */
  steps?: Subtask[]
  startedAt: number
  endedAt?: number
}

export type Plan = {
  id: string
  title: string
  milestones: Milestone[]
  agents: Record<string, AgentRun>
  startedAt: number
  finishedAt?: number
}

export type Board = { current: Plan | null; past: Plan[] }

export type Call = {
  id: string
  tool: string
  arg: string
  res: string
  out: string[]
  /** `main`, or the subagent's id. */
  by: string
  isError?: boolean
  isRunning?: boolean
  /** When it started. Absent on calls stored before the overview's feed. */
  at?: number
}

/** Tool calls by `<planId>/<subtaskId>`. */
export type Calls = Record<string, Call[]>

/** The pane's tabs: every subtask's execution at once, or one subtask's details. */
export type Tab = 'overview' | 'subtask'

/**
 * `tab` absent reads as `subtask`, the pane's only view before the overview.
 * `plan` is the id of an earlier plan the person opened; absent, the pane shows the current one.
 */
export type View = {
  selected: string
  openCall: string
  isPaneOpen: boolean
  tab?: Tab
  plan?: string
  /** The person hid the bar with `/progress hide`; the plan goes on. A new plan shows its bar again. */
  isBarHidden?: boolean
}

declare module 'claude-code' {
  interface PluginState {
    progress: {
      board: Shaped<Board>
      calls: Shaped<Calls>
      view: View
      now: number
    }
  }
}
