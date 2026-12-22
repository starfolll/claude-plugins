// What a drawing is handed: the same for every surface. The hooks module reads
// the state and owns the handlers; a drawing only lays the plan out.
import type { Elements } from 'claude-code'

import type { Board, Calls, Plan, Tab, View } from '../types'

/** The elements the plugin draws with, which every surface has. */
export type Els = Pick<Elements['terminal'], 'Box' | 'Text' | 'Button'>

export type BarData = {
  plan: Plan
  now: number
  /** Opens the pane at a subtask's details. */
  open: (id: string) => Promise<unknown>
}

export type PaneData = {
  board: Board
  view: View
  calls: Calls
  now: number
}

export type PaneActions = {
  /** Shows an earlier plan in the pane; with no id, goes back to the current one. */
  showPlan: (id?: string) => Promise<unknown>
  /** Selects a subtask in the tree. */
  pick: (id: string) => Promise<unknown>
  /** Shows one subtask's details, with one of its tool calls open. */
  showSubtask: (id: string, openCall?: string) => Promise<unknown>
  setTab: (tab: Tab) => Promise<unknown>
  /** Opens a tool call's output, or closes it when it is the open one. */
  toggleCall: (id: string) => Promise<unknown>
}

/** How many of the latest tool calls the overview lists. */
export const FEED_LIMIT = 10

export const NO_PLAN = 'No plan yet. Claude makes one for work with about 3 or more steps.'

export const tabOf = (v: View): Tab => v.tab ?? 'subtask'

/**
 * The plan the pane shows: an earlier one the person opened, else the current
 * one, else the last. An earlier plan that has since been dropped reads as none opened.
 */
export function shownPlan(b: Board, v: View): { plan: Plan | undefined; isEarlier: boolean } {
  const base = b.current ?? b.past[0]
  const picked = v.plan ? b.past.find((p) => p.id === v.plan) : undefined
  return picked && picked.id !== base?.id ? { plan: picked, isEarlier: true } : { plan: base, isEarlier: false }
}
