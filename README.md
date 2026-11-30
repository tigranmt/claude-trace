# session-trace

A Claude Code mod that sits in the middle of the current session and shows, live in a side pane ("Claude Trace"):

- **Context composition**: every category in the context window (system prompt, tools, memory, skills, messages…), its tokens, its share of what is used and of the whole window, as a stacked bar.
- **Prompt cache**: session-wide and last-request hit %, a sparkline of recent requests, and a heat gauge (HOT → WARM → COOLING → COLD) counting down the cache TTL (5 min or 1 h, detected).
- **Top 10 slowest tasks** (tool calls). Click a row to expand it: the complete command or input, with a *Copy command* button.
- **Files touched**: the last 15 files read, edited, written or run. Scripts and executables (`▶`) get a *Show in folder* button that opens the OS file manager with the file selected.
- **Skills** used, **MCP servers** invoked (calls, errors, average time, tools), and the **session cost** (an estimate, with $/hour).
- **Session file**: the path of the session's JSONL transcript, with *Show in folder*, *Open* and *Copy path*.

History from before the mod loaded is rebuilt from the transcript, so it can be turned on mid-session.

Works on macOS (`open -R`), Linux (`xdg-open`, falling back to `gio open`), Windows (`explorer /select,`) and WSL (`wslpath` + `explorer.exe`).

## Use

The pane opens when a session starts. Reopen it with `/trace`.

## Install

At the prompt of a terminal session:

```
/plugin install session-trace --marketplace tigranmt/claude-trace
```

Answer `y` to add the marketplace, then pick a scope (user scope is first).

From a shell:

```
claude plugin install session-trace --marketplace tigranmt/claude-trace
```

In the desktop app, where `/plugin` does not run: click + next to the prompt box, then Plugins, Add marketplace with `tigranmt/claude-trace`, then Add plugin.

This repository is private: it installs only for people who can read it on GitHub and whose machine already holds a git credential for github.com (an SSH key, or `gh auth login` then `gh auth setup-git`).

During development: `claude --plugin-dir <this folder>`.

## Notes

Cost figures come from Claude Code's own cost ledger and are a client-side estimate, not the bill.
