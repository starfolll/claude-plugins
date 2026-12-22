# claude-plugins

My Claude Code plugins. This folder is a local plugin marketplace, `starfolll-plugins`: Claude Code
reads each plugin straight from here, so an edit takes effect after
`/reload-plugins` in a running session.

| Plugin | What it does |
| --- | --- |
| [progress](progress/) | A thin progress bar above the prompt for Claude's multi-step work. Click it for a side pane with milestones, subtasks, subagents and tool calls. |

## Install from GitHub

```sh
claude plugin install progress --marketplace starfolll/claude-plugins
```

In the desktop app: + next to the prompt box, Plugins, Add marketplace with
`starfolll/claude-plugins`, then Add plugin. This installs a copy, so it
changes only when the plugin is updated after a push.

## Setup on a new machine, from a local clone

```sh
claude plugin marketplace add ~/Code/claude-plugins
claude plugin install progress@starfolll-plugins
```
