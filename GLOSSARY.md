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
The summary at the top of a Session's Timeline: goal, status, next step, pull request and issue badges, and shared links. Its goal, status and next step come from Claude Haiku; everything else from rules.
_Avoid_: summary panel, recap

**Shot**
A screenshot with a title, a note and a time, from the screenshots folder or detected in what an agent did.
_Avoid_: image, capture, asset (a repository's own images are never Shots)

**Compare Session**
Two Shots, Before and After, opened side by side in a large editor tab through a temporary compare file that is removed afterwards. The file holds only a random token and a format version; the worker knows which two Shots it stands for, and the editor can read only those two.
_Avoid_: diff, comparison file
