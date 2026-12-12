# Session Timeline (orca-timeline)

An Orca plugin that shows what your coding agents did in the focused workspace: a compact turn-by-turn
timeline of Claude Code, Codex and Antigravity sessions with injected noise removed, an Info Card summarized by
Claude Haiku with the agent's checklist progress, the questions agents wait on and the agents that seem stuck, the
files, commits and screenshots a session produced, a large view of one screenshot, and a before/after screenshot
compare. Focused on an Orca bot's home it follows that bot instead: its chats, the milestones of the work it
dispatched, what its workers produced, and the questions it waits on you for.

## Features

- **Timeline panel** (right sidebar, `Timeline`)
  - **Header**: session picker with agent badges (`CC` Claude Code, `CX` Codex, `AG` Antigravity) and a running
    dot (the most recently active session is picked automatically), `⚙` settings and `-` / `+` zoom. Under it one
    live line counts the agents working and waiting in every workspace; a press opens **Bots & Workers**.
  - **Info Card**: goal, status and next step (Claude Haiku), then one stats line (`turns · files · commits · shots ·
active time`), a segmented progress bar with `N of M steps done` taken from the agent's own checklist
    (`TodoWrite`, `TaskCreate` / `TaskUpdate`, `update_plan`, `update_steps`; a press lists the steps). Refresh
    (Haiku) sits at its bottom right. No links, PR or issue badges.
  - **Questions** (blue) and **Stuck** (red) pinned under the tabs while the session has them. Questions: a question
    tool the agent waits on (with its options, the recommended one marked), or the last message of an agent that
    waits on you. Stuck: the agent is blocked, has worked with no activity for 15 minutes, or its last 3 tool calls
    failed. A press opens the details with **Copy** for the question and each answer, and **Focus terminal**.
  - **Tabs** `Timeline [N]` · `Deliverables [N]` · `Bots & Workers [N]`.
  - **Timeline**: filter chips `All` / `Questions` / `Shots` / `Files` / `Commits`; a time column, a vertical axis
    with dots, wavy markers for long gaps, commits and screenshot cards in place, and runs of turns folded behind
    `+N`. Each turn has a header line (who, its state, `More` and the sheet button), its text, and a light meta line
    under it (tools, files written). The folded text is a plain preview: Markdown marks (`###`, `**`, backticks) are
    gone and a link shows its label or file name instead of its long path. A shortened turn opens in place with a
    click or `More` and folds with `Less`; opened, its headings, paragraphs, lists, quotes and code blocks are drawn
    as such, from text nodes only (nothing in a transcript is read as HTML). Selecting its text toggles nothing,
    and redraws keep the reading position and focus. `-` / `+` zoom changes how much detail shows.
  - **Drilldown sheets** (a turn's full text, a shot, a question, the stuck reasons, the checklist, settings) slide
    over the panel with `← Back` and `×`; closing one puts the panel back where it was.
  - **Shot sheet**: a press on a screenshot (in the Timeline or the Shots grid) shows it at the sidebar's full width
    with its title, time and note. `←` / `→` (or the arrow buttons) step to the previous or next shot; **Open in
    tab** shows it large in the Shot Compare editor, **Add to compare** marks it Before or After, **Save** saves the
    image (`files.saveAs`).
  - **Deliverables**: `All` / `Shots` / `Files` / `Commits`. In Shots a press on a shot opens the shot sheet, and the
    compare button in a shot's corner marks it for the before/after picker, the inline slider and the large compare
    tab; Files opens a written file in an Orca editor or copies its path; Commits copy their hash.
  - **Bots & Workers (N)**: the local bots and their running workers (in any mode, when the `orca` CLI answers),
    then the running agents of every workspace; click one to jump to its chat, terminal or workspace.
  - **⚙ Settings** inside the panel (`orca.settings.set`) with the screenshot rule below, ready to copy for
    `CLAUDE.md` or `AGENTS.md`.
- **Status bar**: `? 2 waiting · 3 active` while agents wait on you (warning tone when one is blocked), `3 active`
  while they work, `Timeline` when nothing runs. While a local bot waits on you it reads `? 1 needs you · 2 workers`
  first. A press toggles the sidebar.
- **Shot Compare editor**: a large before/after slider (drag, or `←` / `→`, Shift for bigger steps) with time
  badges, swap, fit / 1:1, and a side-by-side PNG export. Opened for one shot (**Open in tab**) it shows that shot
  alone with its title, time and note: Fit (`0`) or 100% (`1`), zoom with `+` / `−`, and Export of the image.

## Bot mode

When the focused workspace is an Orca bot's home (a folder with a `bot.json`, or one under `~/.orca/bots/`), the
panel switches to **bot mode** by itself and shows `Bot · <name>` in its header. Any other workspace stays in
workspace mode, exactly as above. What it adds comes from the `orca` CLI, read-only (see below and
`docs/adr/0003-bot-mode-readonly-cli-and-worker-rollup.md`):

- **Chats**: the session picker lists the bot's chats by title (`Home` / `Chat` tags), each matched to the
  transcript recorded in its terminal; the chat active last is picked automatically.
- **Milestones** between the turns of the You ↔ bot conversation: `⚙ Claude 작업 시작 · #12`,
  `✓ Claude 완료 · #12 · <report subject>`, `⎇ PR owner/repo#34 · #12`, `✓ #12 완료 · <title>`, `? #12 질문 · …`. A
  worker's own `worker_done` mail is hidden only when it stands alone in its prompt and pairs one to one with the
  milestone of that same worker (the dispatch named in the mail's payload); a prompt bundling several mails, or
  words of yours (before the mail or after its payload, which stay in the turn), always shows. A press opens the details with
  the report, the pull request and the worker's workspace and branch, and **Open workspace** / **Open PR** /
  **Copy**.
- **Deliverables** gather the chat's workers, tied to it by chat and dispatch ids (never by a chat title another
  chat may share), and only what each did for its dispatch (the transcript Orca's worker preamble handed the dispatch to, in
  the time it ran; only the preamble's header counts, so a prompt or a task that only mentions or quotes a dispatch
  id hands nothing): their shots (from that transcript, the
  hook in the worker's own terminal, or the worker's own screenshot folder, never the project folder every checkout
  shares) (one large, or two in the compare slider), the files they
  wrote (tagged with the worker; open in an editor in the worker's workspace, or copy the path), their commits, and
  the pull requests with the merge commit found in a registered repository (**Open PR** opens only
  `https://github.com/<owner>/<repo>/pull/<n>`).
- **Questions (N waiting)**: the blue pinned card lists the items of local bots that need you, and the status bar
  reads `? N needs you · M workers`. Needs you items are read page after page, so an old one never hides behind
  newer items, and a question replaced by another shows at once even when the count stays the same. With many
  questions the count stays the full total and the list says how many of them it shows. A question opens with its options (the recommended one marked), **Copy** for
  each option, a box to write your own answer and **Copy my answer**, and **Go to the chat**. The panel never
  sends anything for you: you paste the answer in the bot's chat yourself.
- **Bots & Workers** (the third tab): every local bot with its chats and waiting questions, and the running
  workers with their state, workspace and pull request; a press jumps to the chat or the workspace. It refreshes
  when a worker is replaced or changes state, even when the counts stay the same. A bot's home is found under
  `~/.orca/bots/` or in any local folder workspace whose own `bot.json` names the bot.

Without the `orca` CLI, or when it fails, bot mode still shows the chats' transcripts as a plain timeline, and
Bots & Workers says why it is empty.

## What the timeline leaves out

Agents' transcripts carry text nobody typed. The parsers of all three agents clean every message the same way
(`src/clean.ts`):

- `NO_REPLY` / `NO REPLY` answers are hidden, and turns left empty after cleaning are dropped.
- Injected blocks go with their content: `<system-reminder>`, `<SYSTEM_MESSAGE>`, `<ADDITIONAL_METADATA>`,
  `<local-command-stdout>`, `<command-name>` and the like. `<USER_REQUEST>` keeps its text but loses the tags.
- Orca notices go: `[Orca: …]` (with `<<< … >>>` quotes), `[Orca rules update: …]`, `[Your SOUL.md was updated …]`,
  `[Your MEMORY.md changed …]`.
- Agent mail (`──── From: … (kind) ────`) folds to `✉ kind · sender: subject` and the first line of its body;
  `[Payload: …]`, `[To give this worker …]` and `[Agent mail. …]` go.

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

| Capability        | Used for                                                                       |
| ----------------- | ------------------------------------------------------------------------------ |
| `workspace:read`  | the focused workspace, every workspace's status, workspace events              |
| `workspace:write` | `workspace.open`, `terminal.focus`, `editor.open` (compare tab, written files) |
| `agent:read`      | running agents and their status                                                |
| `history:read`    | session titles and running flags from Orca's history                           |
| `storage:own`     | cached summaries, hook-detected shots, the compare files it created            |
| `settings:own`    | the settings below, also changed from the panel's `⚙`                          |

- In bot mode it runs your installed `orca` CLI with five read-only commands only: `bot list`, `bot chats`,
  `bot item list`, `bot item show` and `bot work list`, always with `--json` and values joined as `--flag=value`
  (`--bot`, `--id`, `--chat`, `--status`, `--limit`, `--cursor`, `--all`; a value may not start with `-` or hold
  control characters). Anything else, such as `orchestration send` or `bot item set`, cannot be built. Only a
  verified absolute `orca` is run (`orca.exe` on Windows, a drive or UNC path, the Orca install folder first),
  without a shell, `windowsHide`, killed after 8 seconds, at most 2 MiB (UTF-8 bytes) of output, read only when it
  exited with 0, with the variables that tie a process to an Orca terminal or a
  remote server (`ORCA_TERMINAL_HANDLE`, `ORCA_AGENT_SESSION_ID`, `ORCA_PAIRING_CODE`, …) removed. Set
  `SESSION_TIMELINE_ORCA` to an absolute path to pick a specific binary. Remote bots, remote dispatches and workers
  on a paired server are left out, and a focused bot home is read only when Orca lists it on this computer and
  this computer's `orca bot list` has its bot. Every text shown from the CLI goes through the same masking as
  transcripts, before it is cut. A worker's file is opened only after the same checks as above, plus, read again
  from the CLI with no cache: the same bot and chat, the chat still links that worker's dispatch, and the worker
  still works in the same workspace (same id and path); a CLI that cannot answer refuses it. The focus is read once
  more right before the editor opens, and a focus change Orca announces at any point of the request refuses it. A failed CLI run shows a short fixed sentence, never its output, a path or
  an argument. A worker's shots get an id only after its dispatch filters keep them, and only while each is still the
  file first checked (same device, inode, size and time), tied to the focused bot home; a comparison may name
  only shots the same workspace and session listing showed.
- It never launches agents or types into terminals (no `agent:launch`, `terminal:send`) and makes no network calls.
  The status bar item is the manifest's own `statusBarItems` entry, updated with `statusBar.update`.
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
- Commits come from a read-only `git log` (at most 50, in the session's time window), run like `claude`: a
  verified absolute `git` (`git.exe` on Windows, never a `.cmd`), no shell, `windowsHide`, killed after 5 seconds,
  at most 1 MiB of output, with prompts, optional locks, pagers, fsmonitor, external diff and text conversion
  off. Variables that would point it at another repository, index, object store or config (`GIT_DIR`,
  `GIT_WORK_TREE`, `GIT_INDEX_FILE`, `GIT_CONFIG_*`, …) are removed from its environment. It runs only in a
  workspace that is itself a Git checkout reached through no symbolic link or junction, and only when
  `git rev-parse` names that workspace as the top of the checkout (a linked worktree's `.git` must point back).
- Files come from the agent's own write and edit tool calls (`Write`, `Edit`, `MultiEdit`, `apply_patch`, Codex
  file changes, Antigravity's `write_to_file` / `replace_file_content`, …). Only plain files inside the workspace
  are listed (no path outside it, no symbolic link or junction on the way, nothing under `.git/`,
  `node_modules/` or `.session-timeline/`), and only when the call's own result says it succeeded (a Codex patch
  counts only when its output shows it was applied, such as exit code 0 or `Success. Updated the following files:`,
  and says no failure; a call that never got a result counts as nothing).
  `file.open` opens only a file the Deliverables list showed, and checks everything again right before each
  `editor.open`, never from a cache: the same workspace has the focus, the session is still in a freshly listed
  set of its sessions, its transcript names the file, and the file is still the one listed (same device and inode
  as when the list was made, no link swapped in).
- Links that carry a secret (`?token=`, `&sig=`, `user:password@`, …) are left out of the Info Card data the
  worker sends, and a link in an opened turn never shows such an address as its tooltip. In text, the values of signature and
  token parameters inside URLs (`sig`, `session`, `X-Amz-Signature`, `X-Amz-Credential`, `access_token`, `api_key`,
  `key`, …) become `[REDACTED]` in the Haiku excerpt. Names are read as a
  server reads them (`%73ig` is `sig`, `token[]` is `token`), and a URL inside a parameter (`?redirect=https://…`,
  also percent-encoded) is checked the same way, for masking and for leaving links out alike. Session keys over 256 characters are
  refused, titles are cut to 300, and every answer is checked whole against its byte budget before it leaves.
- Panels and the compare editor cannot read files or name one: the worker gives each image it listed a random id
  and serves only those, in chunks of 288 KiB, after checking that the file is still the same plain file (no
  symbolic link or junction anywhere in its path, same device and inode). A shot id is tied to the workspace it
  was listed for: a panel can read or compare only shots of the focused workspace. Requests for a session check
  that it belongs to the focused workspace, and the shots a request lists are tied to that same workspace, even if
  the focus moves meanwhile. Tool-hook images are kept only when Orca names their workspace.
- Every answer to the panel stays under 512 KiB: long timelines and big shot lists come a page at a time (a
  timeline page holds at most 352 KiB of turns, 96 KiB of shots and 48 KiB of commits, attention and progress), and
  `.json`/`.txt` notes larger than 64 KiB are ignored. A turn lists at most 32 tool calls (then `+N more`), a
  workspace lists at most 1,000 shots (looking at no more than 20,000 folder entries), and an Info Card stays under
  192 KiB (40 links and 60 checklist steps at most). A failed summary never keeps the timeline from showing.

## Settings

| Key                   | Type             | Default         | Meaning                                                             |
| --------------------- | ---------------- | --------------- | ------------------------------------------------------------------- |
| `screenshotsDir`      | string           | `~/screenshots` | Root of the convention folder                                       |
| `summaryEnabled`      | boolean          | `true`          | Run Claude Haiku for the Info Card; off shows rule-based facts only |
| `summaryLanguage`     | `ko` \| `follow` | `ko`            | Summarize in Korean, or in the conversation's language              |
| `summaryEveryPrompts` | integer          | `3` (1–20)      | Summarize again after this many new user prompts                    |

Haiku starts by itself only while the panel is visible with the Timeline tab open: the first time, then every
`summaryEveryPrompts` new prompts, or right away after `summaryLanguage` changes. Changes that arrive while the
panel is hidden, or shows Deliverables or Bots & Workers, wait until the Timeline shows again; on Deliverables the
timeline itself (Questions, Stuck) still loads, so it is current as soon as the panel shows. Refresh (or **Session Timeline:
Refresh summary of the latest session**) runs it at any time. Stopping the plugin stops a running summary. Without `claude`, or
with the summary off, the card still shows the title, latest turns, stats and progress.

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
- `src/worker.ts`: request handlers, events, the tool hook, the status bar, commands
- `src/parsers/`: Claude Code, Codex and Antigravity transcript readers; `src/clean.ts`: the noise they remove
- `src/activity.ts`: checklists, written files and questions in tool calls; `src/deliverables.ts`: files, stats,
  Questions and Stuck; `src/git.ts`: session commits; `src/statusbar.ts`: the status bar text
- `src/orca-cli.ts`: the read-only `orca` runner; `src/bots.ts`: bot CLI parsers, chat matching, milestones,
  questions; `src/rollup.ts`: bot overview and the workers' roll-up
- `src/sessions.ts`, `src/shots.ts`, `src/summary.ts`, `src/redact.ts`, `src/compare.ts`, `src/exec.ts`
- `src/panel/`: the Timeline panel (`view.ts`, `timeline.ts` and `bots.ts` hold its pure helpers); `src/compare-editor/`: the Shot Compare
  editor; `src/ui/`: shared UI
- `GLOSSARY.md`, `docs/adr/`, `docs/agents/orchestration.md`

## License

MIT
