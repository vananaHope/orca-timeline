# Glossary

**Workspace**
A folder Orca shows in its sidebar (a Git worktree or a plain folder) that agents work in. The Timeline always follows the focused one.
_Avoid_: project, repo, folder (a project can hold many workspaces)

**Session**
One conversation of one coding agent (Claude Code, Codex or Antigravity) recorded in one Workspace, identified by the agent and its session id.
_Avoid_: chat, thread, run, terminal (a terminal can host several sessions over time)

**Turn**
What one speaker said or did before the other spoke again: the person's prompt, or one agent message with the tool calls that followed it. A Turn can be _asked_ (the agent asked the person something) or _waiting_ (the agent waits on the person now).
_Avoid_: message, step, event

**Info Card**
The summary at the top of a Session's Timeline: goal, status and next step, Session Stats and the Progress bar. Its goal, status and next step come from Claude Haiku; everything else from rules. It shows no links and no pull request or issue badges.
_Avoid_: summary panel, recap

**Session Stats**
The counts on the Info Card: Turns, files written, commits made while the Session ran, Shots, and active time (gaps longer than five minutes left out).
_Avoid_: metrics, usage

**Progress**
The agent's own latest checklist (`TodoWrite`, `TaskCreate`/`TaskUpdate`, `update_plan`, `update_steps`) drawn as a segmented bar: done, in progress, blocked and pending steps, with "N of M steps done". Absent when the agent never kept one.
_Avoid_: tasks, todo (the agent's tool names), percent complete

**Attention**
What in a Session needs the person now. A **Question** is a question tool the agent waits on, or the last message of an agent that waits; a **Stuck** agent is blocked, has worked with no activity for 15 minutes, or failed its last 3 tool calls in a row. Questions are blue, Stuck is red.
_Avoid_: alert, notification, blocker

**Deliverables**
What a Session produced: its Shots, the workspace files its tools wrote or edited, and the commits made while it ran.
_Avoid_: artifacts, outputs, changes

**Noise**
Text in a transcript nobody typed to the conversation: injected reminders and metadata, Orca notices, `NO_REPLY` answers and agent-mail wrappers. Removed from Turns before they are shown or summarized; agent mail folds to its subject.
_Avoid_: system messages, garbage

**Shot**
A screenshot with a title, a note and a time, from the screenshots folder or detected in what an agent did.
_Avoid_: image, capture, asset (a repository's own images are never Shots)

**Compare Session**
Two Shots, Before and After, opened side by side in a large editor tab through a temporary compare file that is removed afterwards; or one Shot opened alone in that tab to see it large (its single mode). The file holds only a random token and a format version; the worker knows which Shots it stands for, and the editor can read only those.
_Avoid_: diff, comparison file
