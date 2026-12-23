# progress

A minimal progress bar for Claude Code. When Claude takes on work with about
three or more steps, or uses subagents, it sends a plan through the plugin's
`progress` tool: milestones holding subtasks, each sized S, M or L. The plugin
draws that plan as one bar of squares above the prompt and keeps it current as
Claude works.

## Install

```
/plugin install progress --marketplace starfolll/claude-plugins
```

Needs a recent Claude Code: it loads on 2.1.355 and not on 2.1.292.

## The bar

```
■■■■ ■■■■■■■■■ ◆ ■■■■■■■■■■■■ ■■■■■■■■ ■■■■■■■■ ◆ ■■■■■■■■ ■■■■ ◆
```

- A segment's width follows its size (S : M : L = 1 : 2 : 3). With more
  subtasks than columns, each cell covers an equal share of the plan and
  shows what most of that share is doing; running and failed subtasks always
  keep a cell.
- Color says who did the work: Claude in the theme's accent, each subagent in
  its own color. A subtask shared by subagents splits into a stripe for each;
  a subagent that planned its own steps shows them inside its stripe.
- Fill says how far along it is: solid is done; a running subtask fills
  from the left over dark grey, the same grey as pending; a subagent's
  running stripe is dimmed in its color; red is failed; a dotted grid (⠶)
  is skipped.
- ` ◆ ` marks the end of each milestone.

Click any segment (or press ctrl+x tab, then the arrow keys and Enter) to open
the side pane at that subtask: its description, status and timing, the
subagents on it with their reports, and every tool call made under it (click a
call for its output). While the pane is open the bar steps aside, since the
pane shows the same plan in full; it comes back when you close the pane.
`/progress` opens the pane on its overview. A word after it does the rest:

| Command | What it does |
| --- | --- |
| `/progress subtasks` | Opens the pane on the subtasks. |
| `/progress 2.1` | Opens the pane at that subtask's details. |
| `/progress last` | Opens the plan before this one; `/progress 2`, `3` and so on open the ones before that, and `/progress current` goes back. |
| `/progress status` | Prints the plan in the chat: each subtask with its state, size, time and note, and the subagents under it. |
| `/progress hide` | Hides the bar while the plan goes on. `/progress show`, or a new plan, brings it back. |
| `/progress close` | Closes the pane. |
| `/progress export` | Writes the plan to `progress-export.md` in the working folder, with its timings, subagent reports and tool calls, over the file of an earlier export. It takes no path. |
| `/progress clear` | Ends the plan and hides its bar. |
| `/progress forget` | Drops the earlier plans and the tool calls made under them. |
| `/progress help` | Lists these. |

The pane has two tabs. **Subtasks** is the plan's tree with one subtask's
details. **Overview** shows every subtask's execution at once:

```
Timeline                          16:02 – now
◆ 1 Explore                              done
✓ 1.1 Read the code                    1m 00s
  ■■■■■■■■■■································
✓ 1.2 Plan the pane                    1m 30s
  ··········■■■■■■■■■■■■■■■·················
◆ 2 Build                              0 of 1
▸ 2.1 Overview tab                     2m 00s
  ·························■■■■■■■■■■■■■■■■■
  ✓ Review the model                   1m 30s
  ·························■■■■■■■■■■■■■····
◆ 3 Verify
○ 3.1 Tests                               ~1m
  ··········································
Tool calls · 4
■ 2.1  Bash   claude plugin test .           12 passed
■ 1.2  Read   hooks/model.ts                 542 lines
```

- A timeline with a lane for each subtask, and one under it for each subagent
  that worked on it, under the same milestone headings the Subtasks tab has. A lane is two lines, so it fits a narrow pane: its name
  and time, then its run placed across the plan's time, from its start to its
  end, or to now while it runs. Lanes that overlap ran in parallel. In a pane
  36 columns wide or more a lane is one row instead: its name, its track,
  its time, the names in a column as wide as the longest of them.
- The latest tool calls from every subtask, newest first, each with the
  subtask it was filed under.

Click a lane or a call to open that subtask's details, with the call open.

A subagent is filed under the subtask it was sent for: Claude starts its
description with the subtask id ("2.1 Review the model"), so parallel
subagents on different subtasks each land on their own.

A plan carries over your follow-up messages and comes back with `--resume`. A
finished plan's bar stays, in full color, until the next one starts; the
pane lists the earlier plans, the last five. Click one to open it in the pane,
with its own subtasks, timeline and tool calls; the link over its title, or
the current plan's row in the list, goes back. Opening the pane from the bar
or with `/progress`, and a new plan, show the current plan again.

## In the desktop app

The Claude desktop app draws in pixels and a proportional font, so it gets a
drawing of its own; the terminal's is unchanged, and VS Code and the mobile
apps draw the terminal's.

- Above the prompt there is only the bar: a row of thin lines, one per subtask
  sized by S, M or L, with a small diamond between milestones, all on one
  middle. A running subtask fills from the left over its own color let
  through; a subagent still running is let through whole, and one that planned
  its own steps shows each of them; a skipped subtask is a dashed line. Under
  the pointer a line lifts over an underline, in a square block whose corners
  are round only at the bar's two ends. The blocks of a milestone touch, so
  there is no dead room between two lines. Click a line to open the pane at
  that subtask.
- The pane puts the same bar in its header, the subtask shown staying lifted.
  Two tabs in one grey track switch the view. **Subtasks** lists them as rows,
  each with its own short line, the selected row in the shape the app lights
  under the pointer, and the selected one's details are under the list, as in
  the terminal: status and timing, description, a card per subagent, and its
  tool calls (a call opens its output in the app's code block). **Overview**
  draws the timeline as in the terminal, a lane's name and time over its line
  across the plan's time, then the latest tool calls.
- Minimized to a widget, the pane shows what is running, the bar and the
  count.

## What the plugin hooks, keeps and writes

The plugin is one hooks module. It makes no network request, starts no
process, reads no file, and changes no setting, permission or instruction.
Every hook on an event that is not its own passes the event on unchanged.

| Event | What the hook does |
| --- | --- |
| `session.start` | Registers the `progress` tool and the `/progress` command, and starts a 2-second timer that moves the elapsed times while work runs. |
| `session.end` | On `/clear`, ends the plan and drops the recorded tool calls. |
| `tool.run`, on its own `progress` tool only | The tool's body: reads the plan or update Claude sent and answers with text. It runs for no other tool. |
| `tool.call` | While a plan runs, records each tool call under the running subtask: the tool's name, a short form of its argument, and a short form of its result. The call's input and result pass through unchanged, and no call is allowed, refused or rewritten. |
| `agent.spawn` | Reads the new subagent's id to file it under its subtask. The spawn passes through unchanged. |
| `agent.report` | Keeps the first 600 characters of a subagent's report for the pane. What the parent receives is unchanged. |
| `ui.close` | Notes that its own pane closed. The event passes through unchanged. |
| `command.run`, on `/progress` only | Answers the plugin's own command. |
| `ui.render`, on the band above the prompt and on its own pane | Draws the bar and the pane. |

- **Kept:** the plan, with the conversation, so `--resume` brings it back;
  and the recorded tool calls and the pane's view, for the session.
  `/progress forget` drops the earlier plans and their tool calls; `/clear`
  ends the plan and drops the recorded tool calls.
- **Written:** one file, and only when you run `/progress export`:
  `progress-export.md` in the working folder. It holds the plan, its timings,
  the subagents' reports and the recorded tool calls, so look through it
  before you share it.

## Development

- `claude plugin validate .` checks the manifest and the hooks module.
- `claude plugin test .` runs `tests/progress.test.tsx`.
- Files: `hooks/register.tsx` (hooks and tool; picks a drawing by surface),
  `hooks/terminal.tsx` and `hooks/desktop.tsx` (the two drawings),
  `hooks/draw.ts` (what a drawing is handed), `hooks/model.ts` (plan logic and
  bar layout, pure), `types/index.d.ts` (state contract).
- The tests check the tree each surface is given, not how the desktop app
  paints it: look at a change to `hooks/desktop.tsx` in the app.

## License

MIT. See [LICENSE](LICENSE).
