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

**Bot Mode**
How the panel works while the focused Workspace is an Orca bot's home (it holds a `bot.json`, or sits in `~/.orca/bots/<bot>`): Sessions are the bot's Bot Chats, the Timeline adds Milestones, Deliverables add the Worker Roll-up, and the bot's Needs You Questions are pinned. Any other Workspace is in _workspace mode_, as before.
_Avoid_: bot view, assistant mode

**Bot Chat**
One conversation the owner has with a bot in Orca (its Home Chat or another chat), as `orca bot chats` lists it. Its id is the Orca terminal handle, so it is matched to the Session transcript recorded in that terminal, else by its last words or its last activity time.
_Avoid_: thread, conversation, session (a Bot Chat is shown through a Session)

**Milestone**
One row the Timeline draws between Turns from the bot's items: a worker started, finished or failed, a pull request was linked, an item was done, or an item asks the owner. It replaces the worker's own `worker_done` mail when both tell the same thing.
_Avoid_: event, notification, status update

**Worker**
An agent a bot dispatched into its own Workspace to do one item. Its Workspace, branch, state and pull request come from `orca bot work list` and the item's dispatch links.
_Avoid_: child, sub-agent, helper

**Worker Roll-up**
The Deliverables of a Bot Chat gathered from its Workers: their Shots, the files they wrote (tagged with the Worker), their commits and pull requests, and the merge commit of a pull request found in a registered repository.
_Avoid_: aggregate, summary

**Needs You Question**
An item of a local bot in the `needs_you` state: what the bot asks the owner, with its options. The panel lets the owner copy an answer and go to the chat; it never answers for them.
_Avoid_: prompt, approval, request
