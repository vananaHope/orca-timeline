# Session Timeline (orca-timeline)

An Orca plugin that shows what your coding agents did in the focused workspace: a turn-by-turn
timeline of Claude Code, Codex and Antigravity sessions, an Info Card summarized by Claude Haiku,
pull request and issue badges, shared links, and screenshots you can compare before and after.

## Features

- **Timeline panel** (right sidebar, `Timeline`)
  - Session picker with agent badges (`CC` Claude Code, `CX` Codex, `AG` Antigravity) and a running dot; the most
    recently active session is picked automatically.
  - **Info Card**: goal, status and next step (Claude Haiku), clickable PR and issue badges, and shared links with
    the time they appeared. Refresh it by hand at any time.
  - **Timeline**: `Now` and date headers, a vertical line, wavy markers for long gaps (`(1h 2m)`), `You` /
    `Claude` / `Codex` / `Antigravity` turns with the tools they called, questions and waits highlighted in red,
    runs of turns folded behind `+N` (`Hide N` folds them again), and screenshot cards in place. A shortened turn
    opens in place with a click or `More` and folds with `Less`; selecting its text to copy toggles nothing, and
    redraws keep the scroll position. `-` / `+` zoom changes how much detail shows.
  - **Shots** tab: every screenshot of the workspace; pick two for an inline before/after slider or a large tab.
  - **All active (N)**: running agents of every workspace; click one to jump to its terminal or workspace.
- **Shot Compare editor**: a large before/after slider (drag, or `←` / `→`, Shift for bigger steps) with time
  badges, swap, fit / 1:1, and a side-by-side PNG export.

## How it reads sessions

Orca's history API lists sessions but not their conversations, and leaves out Antigravity, so the worker reads the
agents' own local transcripts, read-only (see `docs/adr/0002-local-transcript-reading-and-haiku-summary.md`):

| Agent       | Transcripts                                                                                                    |
| ----------- | -------------------------------------------------------------------------------------------------------------- |
| Claude Code | `~/.claude/projects/<encoded cwd>/<session>.jsonl` (the recorded `cwd` must equal the workspace)               |
| Codex       | `~/.codex/sessions/**/rollout-*.jsonl` matched by `session_meta.cwd`, titled by `~/.codex/session_index.jsonl` |
| Antigravity | `<Orca data>/agy-sessions/<hash>/brain/<id>/.system_generated/logs/transcript.jsonl`                           |

Sessions recorded in an Orca bot home (`~/.orca/bots/<bot>`) only show when that bot folder itself is focused.

## Screenshots (Shots)

Shots come from two places:

1. **The convention folder**: `<screenshotsDir>/<project or workspace name>/` and its direct subfolders
   (`.png`, `.jpg`, `.jpeg`, `.webp`). Title and note come from a sibling `<name>.json`
   (`{ "title": "...", "note": "...", "url": "https://..." }`), else a sibling `<name>.txt` (first line title, the
   rest the note), else the file name (`2026-12-12-1155-dashboard-dark.png` → 11:55, "dashboard dark").
2. **Detection**: image paths an agent mentions in its transcript or in a tool call (the `agent.tool.after` hook).
   Only files that exist are kept, and never a repository's own assets (`src/`, `public/`, `assets/`, `static/`,
   `dist/`, `build/`, `node_modules/`, `.git/`).

### Rule snippet for `CLAUDE.md` / `AGENTS.md`

Paste this into a project's agent instructions so agents save screenshots the Timeline can show:

```markdown
## Screenshots

When you take a screenshot to check UI work, save it under `~/screenshots/<project name>/` as
`YYYY-MM-DD-HHMM-<short-kebab-title>.png` (local time), and write a sibling `.json` with the same name:
`{ "title": "<what the screen shows>", "note": "<what changed or what to look at>" }`.
Save one before and one after a visual change, and mention the saved path in your reply.
```

## Trust boundary and permissions

The plugin runs as a `trusted-worker` (its own Node process with your user account's access) and asks for:

| Capability        | Used for                                                              |
| ----------------- | --------------------------------------------------------------------- |
| `workspace:read`  | the focused workspace, every workspace's status, workspace events     |
| `workspace:write` | `workspace.open`, `terminal.focus`, `editor.open` for the compare tab |
| `agent:read`      | running agents and their status                                       |
| `history:read`    | session titles and running flags from Orca's history                  |
| `storage:own`     | cached summaries, hook-detected shots, the compare files it created   |
| `settings:own`    | the settings below                                                    |

- It never launches agents or types into terminals (no `agent:launch`, `terminal:send`) and makes no network calls.
- Transcripts and screenshots are only read. The only files it writes are temporary compare files in
  `<workspace>/.session-timeline/` (which ignores itself with a `.gitignore` of `*`, and is added once to the
  repository's `info/exclude`). They are created only as new files, never through a symbolic link or junction, and
  only the files the worker recorded as its own (same path and inode) are removed: all but the newest 5 on the next
  compare (a tab may still be opening a recent one), all of them when the worker stops (no compare file is created
  after that), and when it starts again after a crash. A compare file holds only a random token and a format
  version: no title, note, file name or path. The editor asks the worker which two shots the token stands for, and
  can read only those two images.
- The summary runs your installed Claude Code: `claude -p --model haiku --no-session-persistence --tools ""
--strict-mcp-config`, from a scratch folder, with the prompt on stdin. Only a verified absolute executable is run
  (`claude.exe` on Windows, never a `.cmd` shim), without a shell. The excerpt (first prompt and the latest turns)
  has API keys, tokens, cloud keys, `.env` secrets, private keys and URL credentials masked first. Each summary uses
  your Claude plan's usage. Set `SESSION_TIMELINE_CLAUDE` to an absolute path to pick a specific `claude` binary.
- Panels and the compare editor cannot read files or name one: the worker gives each image it listed a random id
  and serves only those, in chunks of 288 KiB, after checking that the file is still the same plain file (no
  symbolic link or junction anywhere in its path, same device and inode). A shot id is tied to the workspace it
  was listed for: a panel can read or compare only shots of the focused workspace. Requests for a session check
  that it belongs to the focused workspace, and the shots a request lists are tied to that same workspace, even if
  the focus moves meanwhile. Tool-hook images are kept only when Orca names their workspace.
- Every answer to the panel stays under 512 KiB: long timelines and big shot lists come a page at a time, and
  `.json`/`.txt` notes larger than 64 KiB are ignored. A turn lists at most 32 tool calls (then `+N more`), a
  workspace lists at most 1,000 shots (looking at no more than 20,000 folder entries), and an Info Card stays under
  192 KiB (40 links and 40 PR/issue badges at most). A failed summary never keeps the timeline from showing.

## Settings

| Key                   | Type             | Default         | Meaning                                                             |
| --------------------- | ---------------- | --------------- | ------------------------------------------------------------------- |
| `screenshotsDir`      | string           | `~/screenshots` | Root of the convention folder                                       |
| `summaryEnabled`      | boolean          | `true`          | Run Claude Haiku for the Info Card; off shows rule-based facts only |
| `summaryLanguage`     | `ko` \| `follow` | `ko`            | Summarize in Korean, or in the conversation's language              |
| `summaryEveryPrompts` | integer          | `3` (1–20)      | Summarize again after this many new user prompts                    |

Haiku starts by itself only while the panel is visible with the Timeline tab open: the first time, then every
`summaryEveryPrompts` new prompts, or right away after `summaryLanguage` changes. Changes that arrive while the
panel is hidden, or shows Shots or All active, wait until the Timeline shows again. Refresh (or **Session Timeline:
Refresh summary of the latest session**) runs it at any time. Stopping the plugin stops a running summary. Without `claude`, or
with the summary off, the card still shows the title, latest turns, PR and issue badges and links.

## Commands

- **Session Timeline: Toggle right sidebar**
- **Session Timeline: Refresh summary of the latest session**
- **Session Timeline: Remove temporary compare files**

## Development

```sh
npm install                 # .npmrc keeps bin-links=false: Orca refuses plugin folders with symlinks
orca plugin types .         # writes .orca/types (not committed); CI uses scripts/orca-types.sh
npm run check               # Prettier + tsc --noEmit
npm test                    # orca plugin test . (synthetic fixtures only)
orca plugin validate . --json
orca plugin check . --json
orca plugin dev watch . --check   # load into Orca; the first load asks you to approve its access
```

Layout:

- `src/protocol.ts`: the panel / editor ↔ worker contract
- `src/worker.ts`: request handlers, events, the tool hook, commands
- `src/parsers/`: Claude Code, Codex and Antigravity transcript readers
- `src/sessions.ts`, `src/shots.ts`, `src/summary.ts`, `src/redact.ts`, `src/compare.ts`, `src/exec.ts`
- `src/panel/`: the Timeline panel; `src/compare-editor/`: the Shot Compare editor; `src/ui/`: shared UI
- `GLOSSARY.md`, `docs/adr/`, `docs/agents/orchestration.md`

## License

MIT
