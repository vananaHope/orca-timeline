// Panel styles: every colour comes from Orca's `--orca-*` theme variables.
import { SLIDER_CSS } from '../ui/slider'

export const PANEL_CSS = `
:root { color-scheme: light dark; --danger: var(--orca-destructive, #e5484d); --ok: #30a46c; --ask: #3b82f6; --claude: #d97757; --codex: #10a37f; --agy: #4f86f7; --you: var(--orca-primary); --tw: 34px; --line: color-mix(in srgb, var(--orca-border) 85%, transparent); --soft: var(--orca-muted-foreground); }
* { box-sizing: border-box; }
html, body { margin: 0; height: 100%; }
body { font: 12.5px/1.45 var(--orca-font-sans, system-ui, sans-serif); color: var(--orca-foreground); background: var(--orca-background); overflow: hidden; }
button, input, select { font: inherit; color: inherit; }
button { background: none; border: 0; padding: 0; cursor: pointer; }
button:focus-visible, [tabindex]:focus-visible, input:focus-visible, select:focus-visible { outline: 2px solid var(--orca-ring); outline-offset: 1px; border-radius: 4px; }
.icon { flex: none; vertical-align: -2px; }
#app { position: relative; display: flex; flex-direction: column; height: 100%; }
.chrome { display: contents; }

/* ---- header ---- */
.top { display: flex; align-items: center; gap: 4px; padding: 6px 6px 4px 8px; }
.session-row { position: relative; flex: 1; min-width: 0; }
.picker { width: 100%; display: flex; align-items: center; gap: 6px; padding: 4px 7px; border-radius: 6px; border: 1px solid var(--orca-input); background: var(--orca-card); text-align: left; }
.picker:disabled { opacity: .7; cursor: default; }
.picker .title { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 600; }
.picker .meta { color: var(--soft); font-size: 11px; white-space: nowrap; }
.menu { position: absolute; left: 0; right: -60px; top: calc(100% + 4px); z-index: 20; max-height: 320px; overflow: auto; padding: 4px; border-radius: 8px; background: var(--orca-popover); color: var(--orca-popover-foreground); border: 1px solid var(--orca-border); box-shadow: 0 8px 24px rgb(0 0 0 / .25); }
.menu-item { width: 100%; display: flex; align-items: center; gap: 6px; padding: 5px 6px; border-radius: 5px; text-align: left; }
.menu-item:hover, .menu-item.on { background: var(--orca-accent); color: var(--orca-accent-foreground); }
.menu-item .title { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.menu-item .meta { font-size: 11px; opacity: .7; white-space: nowrap; }
.iconbtn { display: inline-flex; align-items: center; justify-content: center; width: 24px; height: 24px; border-radius: 5px; color: var(--soft); flex: none; }
.iconbtn:hover:not(:disabled), .tab:hover, .strip:hover, .chipbtn:hover { background: var(--orca-accent); color: var(--orca-accent-foreground); }
.iconbtn:disabled { opacity: .4; cursor: default; }
.zoom { display: inline-flex; align-items: center; gap: 0; }

.strip { display: flex; align-items: center; gap: 6px; margin: 0 6px 2px 8px; padding: 2px 6px; border-radius: 5px; font-size: 11.5px; color: var(--soft); text-align: left; min-width: 0; }
.strip.on { background: var(--orca-accent); color: var(--orca-accent-foreground); }
.strip .txt { white-space: nowrap; color: var(--orca-foreground); font-weight: 500; }
.strip .where { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.live { width: 7px; height: 7px; border-radius: 50%; flex: none; background: var(--soft); opacity: .5; }
.live.working { background: var(--ok); opacity: 1; box-shadow: 0 0 0 3px color-mix(in srgb, var(--ok) 22%, transparent); animation: breathe 2s ease-in-out infinite; }
.live.waiting { background: var(--ask); opacity: 1; box-shadow: 0 0 0 3px color-mix(in srgb, var(--ask) 25%, transparent); }
@keyframes breathe { 50% { box-shadow: 0 0 0 5px color-mix(in srgb, var(--ok) 8%, transparent); } }

.tabs { display: flex; gap: 2px; padding: 0 8px; border-bottom: 1px solid var(--orca-border); }
.tab { display: inline-flex; align-items: center; gap: 5px; padding: 5px 8px 6px; border-bottom: 2px solid transparent; margin-bottom: -1px; color: var(--soft); font-weight: 500; white-space: nowrap; border-radius: 5px 5px 0 0; }
.tab.on { color: var(--orca-foreground); border-bottom-color: var(--orca-primary); }
.count { display: inline-flex; align-items: center; justify-content: center; min-width: 16px; height: 15px; padding: 0 4px; border-radius: 999px; font: 600 10px/1 var(--orca-font-sans); background: var(--orca-muted); color: var(--soft); }
.tab.on .count, .chipbtn.on .count { background: color-mix(in srgb, var(--orca-primary) 18%, transparent); color: var(--orca-foreground); }

.attn-row { display: flex; flex-direction: column; gap: 4px; padding: 6px 8px; border-bottom: 1px solid var(--orca-border); }
.attn { display: flex; align-items: center; gap: 6px; padding: 4px 8px; border-radius: 6px; border: 1px solid; background: var(--orca-card); text-align: left; min-width: 0; font-size: 11.5px; }
.attn.question { border-color: var(--ask); color: var(--ask); background: color-mix(in srgb, var(--ask) 7%, var(--orca-card)); }
.attn.stuck { border-color: var(--danger); color: var(--danger); background: color-mix(in srgb, var(--danger) 7%, var(--orca-card)); }
.attn .txt { font-weight: 700; white-space: nowrap; }
.attn .first { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--orca-foreground); opacity: .85; }
.attn:hover { filter: brightness(1.08); }

.badge { display: inline-flex; align-items: center; justify-content: center; min-width: 18px; height: 17px; padding: 0 4px; border-radius: 4px; font: 700 9.5px/1 var(--orca-font-sans); color: #fff; letter-spacing: .02em; flex: none; }
.badge.claude { background: var(--claude); }
.badge.codex { background: var(--codex); }
.badge.antigravity { background: var(--agy); }
.run-dot { width: 7px; height: 7px; border-radius: 50%; background: var(--soft); opacity: .45; flex: none; }
.run-dot.working { background: var(--ok); opacity: 1; box-shadow: 0 0 0 3px color-mix(in srgb, var(--ok) 25%, transparent); }
.run-dot.waiting, .run-dot.blocked { background: var(--danger); opacity: 1; box-shadow: 0 0 0 3px color-mix(in srgb, var(--danger) 25%, transparent); }
.run-dot.done { background: var(--soft); opacity: .8; }

/* ---- body ---- */
.body { flex: 1; overflow: auto; overflow-anchor: none; padding: 8px 8px 72px; }
.empty { padding: 24px 12px; text-align: center; color: var(--soft); }
.empty.small { padding: 12px; }
.empty b { display: block; color: var(--orca-foreground); margin-bottom: 4px; }
.empty code, .hint code { font-family: var(--orca-font-mono, monospace); font-size: 11px; padding: 0 3px; border-radius: 3px; background: var(--orca-muted); }
.hint { color: var(--soft); font-size: 11px; margin: 0 0 8px; }
.notice { margin-top: 8px; font-size: 11px; color: var(--soft); padding: 4px 6px; border-radius: 4px; background: var(--orca-muted); }

/* ---- Info Card ---- */
.card { word-break: keep-all; overflow-wrap: anywhere; border: 1px solid var(--orca-border); background: var(--orca-card); color: var(--orca-card-foreground); border-radius: calc(var(--orca-radius, 6px) + 2px); padding: 9px 10px 7px; margin-bottom: 8px; }
.card-head { display: flex; align-items: flex-start; gap: 6px; }
.card-head .goal { flex: 1; font-weight: 600; font-size: 13px; line-height: 1.35; }
.card-head .goal .label { display: block; font: 600 9.5px/1.4 var(--orca-font-sans); text-transform: uppercase; letter-spacing: .07em; color: var(--soft); }
.card-icon { color: var(--orca-primary); margin-top: 2px; }
.spin .icon { animation: spin 1s linear infinite; }
@keyframes spin { to { transform: rotate(360deg); } }
.card-row { display: flex; gap: 6px; margin-top: 6px; }
.card-row .icon { color: var(--soft); margin-top: 2px; }
.card-row .k { font-weight: 600; margin-right: 4px; }
.card-row.muted { color: var(--soft); }
.stats { margin-top: 7px; font-size: 11px; color: var(--soft); font-variant-numeric: tabular-nums; }
.progress-btn { display: block; width: 100%; margin-top: 7px; padding: 3px 4px; border-radius: 5px; text-align: left; }
.progress-btn:hover { background: var(--orca-accent); }
.progress { display: grid; gap: 3px; }
.progress .bar { display: flex; gap: 2px; height: 7px; border-radius: 4px; overflow: hidden; background: var(--orca-muted); }
.seg { min-width: 4px; height: 100%; }
.seg.done { background: var(--ok); }
.seg.in_progress { background: var(--ask); }
.seg.blocked { background: var(--danger); }
.seg.pending { background: color-mix(in srgb, var(--soft) 35%, transparent); }
.plabel { font-size: 11px; color: var(--soft); font-variant-numeric: tabular-nums; }
.card-actions { display: flex; justify-content: flex-end; align-items: center; gap: 4px; margin-top: 4px; }

.btn { display: inline-flex; align-items: center; gap: 5px; padding: 4px 10px; border-radius: 6px; background: var(--orca-secondary); color: var(--orca-secondary-foreground); border: 1px solid var(--orca-border); font-weight: 500; }
.btn.small { padding: 2px 8px; font-size: 11.5px; }
.btn.primary { background: var(--orca-primary); color: var(--orca-primary-foreground); border-color: transparent; }
.btn:hover:not(:disabled) { filter: brightness(1.06); }
.btn:disabled { opacity: .45; cursor: default; }
.btn.more { display: flex; justify-content: center; width: 100%; margin: 8px 0 4px; }

/* ---- filter chips ---- */
.chips { display: flex; flex-wrap: wrap; gap: 4px; margin: 2px 0 8px; }
.chipbtn { display: inline-flex; align-items: center; gap: 4px; padding: 2px 9px; border-radius: 999px; border: 1px solid var(--orca-border); color: var(--soft); font-size: 11.5px; }
.chipbtn.on { border-color: var(--orca-primary); color: var(--orca-foreground); background: color-mix(in srgb, var(--orca-primary) 10%, transparent); }

/* ---- compact timeline: time | axis | content ---- */
.tl { list-style: none; margin: 0; padding: 0; position: relative; }
.tl::before { content: ''; position: absolute; left: calc(var(--tw) + 11px); top: 8px; bottom: 6px; width: 1.5px; background: var(--line); border-radius: 1px; }
.row { display: grid; grid-template-columns: var(--tw) 12px minmax(0, 1fr); column-gap: 5px; position: relative; padding: 3px 0; }
.row.turn { padding: 5px 0 6px; }
.row > .t { font-size: 10.5px; line-height: 17px; color: var(--soft); text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
.row > .dot { justify-self: center; margin-top: 5px; width: 8px; height: 8px; border-radius: 50%; background: var(--orca-background); border: 2px solid var(--soft); position: relative; z-index: 1; }
.row > .dot.small { width: 6px; height: 6px; margin-top: 6px; border-width: 1.5px; opacity: .7; }
.row > .c { min-width: 0; }
.now > .c { font-weight: 700; font-size: 10.5px; color: var(--orca-primary); text-transform: uppercase; letter-spacing: .07em; line-height: 17px; }
.now > .dot { border-color: var(--orca-primary); background: var(--orca-primary); }
.date { margin: 10px 0 4px; padding-left: calc(var(--tw) + 22px); font: 600 10px/1.6 var(--orca-font-sans); color: var(--soft); text-transform: uppercase; letter-spacing: .07em; position: relative; }
.gap > .t { display: flex; justify-content: flex-end; color: var(--soft); opacity: .8; }
.gap > .c { font-size: 10.5px; color: var(--soft); line-height: 17px; }
.turn-head { display: flex; align-items: center; gap: 5px; min-width: 0; font-size: 10.5px; line-height: 17px; color: var(--soft); }
.turn-head .who { font-weight: 600; }
.turn.user .turn-head .who { color: var(--you); }
.turn-text { margin-top: 1px; white-space: pre-wrap; word-break: keep-all; overflow-wrap: anywhere; display: -webkit-box; -webkit-box-orient: vertical; overflow: hidden; border-radius: 4px; line-height: 18px; }
.turn-text.open { display: block; white-space: normal; padding: 2px 0; }
.turn-meta { margin-top: 3px; }
.turn-text.placeholder { color: var(--soft); font-style: italic; }
.turn.clamped .turn-text, .turn.open .turn-text { cursor: pointer; }
.turn.clamped .turn-text:hover, .turn.open .turn-text:hover { background: color-mix(in srgb, var(--orca-accent) 60%, transparent); }
.turn.user .turn-text { font-weight: 500; }
.turn.user > .dot { border-color: var(--you); background: var(--you); }
.turn.claude > .dot { border-color: var(--claude); }
.turn.codex > .dot { border-color: var(--codex); }
.turn.antigravity > .dot { border-color: var(--agy); }
.meta { display: flex; align-items: center; flex-wrap: wrap; gap: 0 5px; font-size: 10.5px; color: var(--soft); line-height: 16px; min-height: 16px; }
.meta .who { font-weight: 600; }
.meta .sep { opacity: .6; }
.tl-tools { font-family: var(--orca-font-mono, monospace); font-size: 10px; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 60%; }
.more-tools { font: 600 10px/1.4 var(--orca-font-sans); padding: 0 4px; border-radius: 3px; background: var(--orca-muted); color: var(--soft); }
.turn-toggle, .details { display: none; align-items: center; gap: 2px; padding: 0 4px; border-radius: 4px; font-size: 10.5px; color: var(--soft); }
.turn-toggle { margin-left: auto; }
.turn.clamped .turn-toggle, .turn.open .turn-toggle { display: inline-flex; }
.row.turn:hover .details, .row.turn:focus-within .details, .turn.open .details { display: inline-flex; }
.turn:not(.clamped):not(.open) .details { margin-left: auto; }
.turn.open .turn-toggle .icon { transform: rotate(180deg); }
.turn-toggle:hover, .more-tools:hover, .details:hover { background: var(--orca-accent); color: var(--orca-accent-foreground); }
.tools { display: flex; flex-wrap: wrap; gap: 3px; margin-top: 3px; }
.chip { font: 500 10px/1.5 var(--orca-font-mono, monospace); padding: 0 5px; border-radius: 3px; background: var(--orca-muted); color: var(--soft); }
.flag { font: 700 9.5px/1.5 var(--orca-font-sans); padding: 0 6px; border-radius: 999px; background: var(--danger); color: #fff; text-transform: uppercase; letter-spacing: .03em; }
.turn.asked > .dot, .turn.waiting > .dot { border-color: var(--danger); background: var(--danger); box-shadow: 0 0 0 3px color-mix(in srgb, var(--danger) 22%, transparent); }
.turn.asked .turn-text, .turn.waiting .turn-text { color: var(--danger); font-weight: 500; }
.turn.asked .who, .turn.waiting .who { color: var(--danger); }
.fold { font-size: 10.5px; font-weight: 600; padding: 0 8px; border-radius: 999px; border: 1px dashed var(--orca-border); color: var(--soft); line-height: 16px; }
.fold:hover, .fold.open { color: var(--orca-foreground); border-style: solid; }
.commit > .dot { border-radius: 2px; border-color: #8e4ec6; }
.commit-line { display: flex; gap: 6px; align-items: baseline; width: 100%; text-align: left; min-width: 0; line-height: 17px; border-radius: 4px; }
.commit-line:hover { background: var(--orca-accent); }
.commit-line code { font: 600 10.5px/17px var(--orca-font-mono, monospace); color: #8e4ec6; }
.commit-line .subject { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.shot > .dot { border-color: var(--orca-primary); }

.shot-card { display: flex; gap: 8px; padding: 5px; border-radius: 8px; border: 1px solid var(--orca-border); background: var(--orca-card); text-align: left; width: 100%; margin: 1px 0 2px; }
.shot-card:hover { border-color: var(--orca-ring); }
.shot-card.sel { border-color: var(--orca-primary); box-shadow: 0 0 0 1px var(--orca-primary); }
.thumb { flex: none; border-radius: 5px; background: var(--orca-muted); object-fit: cover; display: block; }
.thumb.loading { animation: pulse 1.2s ease-in-out infinite; }
.thumb.broken { opacity: .3; }
@keyframes pulse { 50% { opacity: .5; } }
.shot-meta { min-width: 0; flex: 1; }
.shot-title { font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.shot-note { color: var(--soft); font-size: 11px; display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; white-space: pre-wrap; }
.sel-tag { font: 700 9.5px/1.5 var(--orca-font-sans); padding: 0 5px; border-radius: 3px; background: var(--orca-primary); color: var(--orca-primary-foreground); margin-left: 4px; }
.src { font-size: 10px; color: var(--soft); }

/* ---- Deliverables ---- */
.dsec { margin-bottom: 12px; }
.dsec h3, .sheet h3 { display: flex; align-items: center; gap: 6px; margin: 4px 0 6px; font: 600 10.5px/1.6 var(--orca-font-sans); text-transform: uppercase; letter-spacing: .07em; color: var(--soft); }
.dlist { display: grid; gap: 1px; }
.drow { display: flex; align-items: center; gap: 2px; border-radius: 6px; }
.drow:hover { background: color-mix(in srgb, var(--orca-accent) 70%, transparent); }
.dmain { flex: 1; min-width: 0; display: grid; grid-template-columns: 16px minmax(0, auto) minmax(0, 1fr); grid-template-rows: auto auto; column-gap: 5px; padding: 4px 6px; text-align: left; border-radius: 6px; align-items: center; }
.dmain .icon { grid-row: 1 / 3; color: var(--soft); align-self: start; margin-top: 2px; }
.dname { font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
code.dname, .dname .dhash { font: 600 11px var(--orca-font-mono, monospace); color: #8e4ec6; }
.dpath { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--soft); font-size: 11px; }
.dmeta { grid-column: 2 / 4; font-size: 10.5px; color: var(--soft); }
.dmain.static { cursor: default; }

.grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(var(--tile, 120px), 1fr)); gap: 6px; }
.tile { position: relative; display: flex; flex-direction: column; border-radius: 8px; border: 1px solid var(--orca-border); background: var(--orca-card); overflow: hidden; text-align: left; }
.tile-main { display: flex; flex-direction: column; text-align: left; min-width: 0; width: 100%; }
.tile .pick { position: absolute; top: 4px; right: 4px; display: inline-flex; align-items: center; justify-content: center; min-width: 22px; height: 20px; padding: 0 5px; border-radius: 4px; font: 700 9.5px/1 var(--orca-font-sans); background: color-mix(in srgb, var(--orca-background) 80%, transparent); color: var(--orca-foreground); border: 1px solid var(--orca-border); }
.tile .pick:hover { border-color: var(--orca-ring); }
.tile .pick.on { background: var(--orca-primary); color: var(--orca-primary-foreground); border-color: transparent; }
.tile:hover { border-color: var(--orca-ring); }
.tile.sel { border-color: var(--orca-primary); box-shadow: 0 0 0 1px var(--orca-primary); }
.tile img { width: 100%; aspect-ratio: 16 / 10; object-fit: cover; background: var(--orca-muted); display: block; }
.tile .cap { padding: 4px 6px; min-width: 0; }
.tile .cap div { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.tile .cap time { font-size: 10.5px; color: var(--soft); }
.pickbox { border: 1px solid var(--orca-border); border-radius: 8px; padding: 8px; margin-bottom: 8px; background: var(--orca-card); }
.slots { display: grid; grid-template-columns: 1fr auto 1fr; gap: 6px; align-items: center; }
.slot { min-width: 0; padding: 4px 6px; border-radius: 6px; border: 1px dashed var(--orca-border); font-size: 11.5px; }
.slot b { display: block; font-size: 10px; text-transform: uppercase; letter-spacing: .06em; color: var(--soft); }
.slot span { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.actions { display: flex; gap: 6px; margin-top: 8px; flex-wrap: wrap; }
.inline-compare { margin: 8px 0; }
.inline-compare .cmp { max-height: 420px; }

.compare-bar { position: absolute; left: 8px; right: 8px; bottom: 8px; display: flex; align-items: center; gap: 6px; padding: 6px 8px; border-radius: 8px; background: var(--orca-popover); color: var(--orca-popover-foreground); border: 1px solid var(--orca-border); box-shadow: 0 6px 20px rgb(0 0 0 / .22); z-index: 10; }
.compare-bar .txt { flex: 1; min-width: 0; font-size: 11.5px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

.ws { border: 1px solid var(--orca-border); border-radius: 8px; background: var(--orca-card); margin-bottom: 8px; overflow: hidden; }
.ws-head { width: 100%; display: flex; align-items: center; gap: 6px; padding: 7px 8px; text-align: left; border-bottom: 1px solid var(--orca-border); }
.ws-head:hover, .ws-agent:hover { background: var(--orca-accent); color: var(--orca-accent-foreground); }
.ws-head .name { font-weight: 600; flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ws-head .meta, .ws-agent .meta { font-size: 11px; color: var(--soft); white-space: nowrap; }
.ws-agent { width: 100%; display: flex; align-items: center; gap: 6px; padding: 5px 8px; text-align: left; }
.ws-agent .title { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.toast { position: absolute; left: 50%; bottom: 60px; transform: translateX(-50%); max-width: 90%; padding: 5px 10px; border-radius: 6px; background: var(--orca-popover); color: var(--orca-popover-foreground); border: 1px solid var(--orca-border); box-shadow: 0 4px 14px rgb(0 0 0 / .2); font-size: 11.5px; z-index: 50; }

/* ---- drill-down sheets ---- */
.sheet { position: absolute; inset: 0; z-index: 40; display: flex; flex-direction: column; background: var(--orca-background); }
.sheet[hidden] { display: none; }
.sheet-head { display: flex; align-items: center; gap: 6px; padding: 6px 8px; border-bottom: 1px solid var(--orca-border); }
.sheet-title { flex: 1; min-width: 0; font-weight: 600; text-align: center; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sheet-body { flex: 1; overflow: auto; padding: 10px; }
.full-text { word-break: keep-all; overflow-wrap: anywhere; user-select: text; margin: 6px 0; line-height: 1.55; }
.full-text.muted { color: var(--soft); font-style: italic; }

/* ---- a turn's text drawn as blocks ---- */
.md { display: grid; gap: 6px; min-width: 0; }
.md-p, .md-quote { margin: 0; }
.md-h { font-weight: 700; line-height: 1.35; margin-top: 4px; }
.md > .md-h:first-child { margin-top: 0; }
.md-h1 { font-size: 1.12em; }
.md-h2 { font-size: 1.05em; }
.md-h3 { font-size: 1em; color: var(--orca-foreground); }
.md-list { margin: 0; padding: 0; list-style: none; display: grid; gap: 3px; }
.md-li { display: grid; grid-template-columns: auto minmax(0, 1fr); column-gap: 6px; }
.md-li.d1 { margin-left: 14px; }
.md-li.d2 { margin-left: 28px; }
.md-li.d3 { margin-left: 42px; }
.md-marker { color: var(--soft); font-variant-numeric: tabular-nums; min-width: 8px; }
.md-quote { padding-left: 8px; border-left: 2px solid var(--orca-border); color: var(--soft); }
.md-code { font: 0.92em/1.4 var(--orca-font-mono, monospace); padding: 0 4px; border-radius: 3px; background: var(--orca-muted); overflow-wrap: anywhere; }
.md-pre { margin: 0; padding: 6px 8px; border-radius: 5px; background: var(--orca-muted); font: 11px/1.5 var(--orca-font-mono, monospace); white-space: pre-wrap; overflow-wrap: anywhere; }
.md-link { color: var(--orca-primary); }
.md-table { display: grid; gap: 2px; font-size: .95em; }
.md-tr { display: flex; flex-wrap: wrap; gap: 0 10px; padding: 2px 0; border-bottom: 1px solid var(--line); }
.md-td { min-width: 0; overflow-wrap: anywhere; }
.md-hr { border: 0; border-top: 1px solid var(--orca-border); margin: 2px 0; width: 100%; }
.turn-sheet > .meta { margin-bottom: 4px; }
.shot-sheet { display: grid; gap: 8px; }
.shot-view { border-radius: 6px; background: var(--orca-muted); overflow: hidden; display: flex; justify-content: center; }
.shot-view img { display: block; width: 100%; height: auto; max-height: 70vh; object-fit: contain; }
.shot-view img.loading { filter: blur(1px); opacity: .8; }
.shot-nav { display: flex; align-items: center; justify-content: center; gap: 10px; }
.shot-pos { font-size: 11px; color: var(--soft); font-variant-numeric: tabular-nums; }
.shot-info b { overflow-wrap: anywhere; }
.shot-full-note { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; color: var(--soft); line-height: 1.5; }
.shot-sheet .actions { display: flex; flex-wrap: wrap; gap: 6px; }
.btn.on { border-color: var(--orca-primary); color: var(--orca-foreground); background: color-mix(in srgb, var(--orca-primary) 12%, transparent); }
.attn-card { border: 1px solid; border-radius: 8px; padding: 8px 10px; margin-bottom: 8px; background: var(--orca-card); }
.attn-card.question { border-color: var(--ask); }
.attn-card.stuck { border-color: var(--danger); }
.attn-head { display: flex; align-items: center; gap: 6px; font-size: 11px; text-transform: capitalize; }
.attn-card.question .attn-head { color: var(--ask); }
.attn-card.stuck .attn-head { color: var(--danger); }
.attn-head time { margin-left: auto; color: var(--soft); text-transform: none; }
.attn-head .plain { text-transform: none; }
.attn-title { margin-top: 4px; font-weight: 600; white-space: pre-wrap; overflow-wrap: anywhere; }
.options { list-style: none; padding: 0; margin: 8px 0 0; display: grid; gap: 4px; }
.options li { display: flex; align-items: flex-start; gap: 4px; padding: 5px 6px; border-radius: 6px; border: 1px solid var(--orca-border); }
.opt { flex: 1; min-width: 0; }
.opt .hint { margin: 2px 0 0; }
.rec { margin-left: 6px; font: 700 9.5px/1.5 var(--orca-font-sans); padding: 0 6px; border-radius: 999px; background: color-mix(in srgb, var(--ok) 20%, transparent); color: var(--ok); text-transform: uppercase; }
.steps { list-style: none; margin: 10px 0 0; padding: 0; display: grid; gap: 3px; }
.step { display: flex; gap: 8px; align-items: baseline; }
.step .mark { width: 14px; flex: none; text-align: center; font-weight: 700; color: var(--soft); }
.step.done { color: var(--soft); }
.step.done span:last-child { text-decoration: line-through; text-decoration-color: color-mix(in srgb, var(--soft) 60%, transparent); }
.step.done .mark { color: var(--ok); }
.step.in_progress { font-weight: 600; }
.step.in_progress .mark { color: var(--ask); }
.step.blocked, .step.blocked .mark { color: var(--danger); }
.settings { display: grid; gap: 10px; }
.set-row { display: flex; gap: 8px; align-items: flex-start; }
.set-row.col { flex-direction: column; gap: 4px; }
.set-row > span { display: grid; }
.set-row input[type='checkbox'] { margin-top: 3px; }
.input { padding: 4px 7px; border-radius: 6px; border: 1px solid var(--orca-input); background: var(--orca-card); min-width: 0; }
.inline { display: flex; gap: 6px; width: 100%; }
.inline .input { flex: 1; }
.rule { margin: 0; padding: 8px; border-radius: 6px; background: var(--orca-muted); font: 11px/1.5 var(--orca-font-mono, monospace); white-space: pre-wrap; overflow-wrap: anywhere; }
/* bot mode */
.mode-chip { display: inline-flex; align-items: center; gap: 3px; flex: none; max-width: 38%; padding: 2px 6px; border-radius: 999px; font: 600 10.5px/1.4 var(--orca-font-sans); color: var(--ask); background: color-mix(in srgb, var(--ask) 12%, transparent); border: 1px solid color-mix(in srgb, var(--ask) 45%, transparent); }
.mode-chip .txt { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.tab .narrow { display: none; }
/* A narrow sidebar: the bot's name hides behind its icon (title keeps it), the bots tab shortens. */
@media (max-width: 380px) {
  .mode-chip { padding: 3px 5px; }
  .mode-chip .txt, .tab .wide { display: none; }
  .tab .narrow { display: inline; }
}
.chat-tag { flex: none; font: 600 9.5px/1.5 var(--orca-font-sans); padding: 0 5px; border-radius: 3px; background: var(--orca-muted); color: var(--soft); }
.milestone > .dot { width: 7px; height: 7px; border-color: var(--soft); }
.milestone.ok > .dot { border-color: var(--ok); }
.milestone.bad > .dot { border-color: var(--danger); }
.milestone.ask > .dot { border-color: var(--ask); }
.mile { display: flex; align-items: center; gap: 6px; width: 100%; min-width: 0; text-align: left; padding: 0 4px; border-radius: 4px; line-height: 17px; font-size: 11.5px; color: var(--soft); }
.mile:hover { background: var(--orca-accent); color: var(--orca-accent-foreground); }
.milestone.ok .mile { color: color-mix(in srgb, var(--ok) 80%, var(--orca-foreground)); }
.milestone.bad .mile { color: var(--danger); }
.milestone.ask .mile { color: var(--ask); }
.mtext { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.mnote { padding: 1px 4px 2px; font-size: 12px; line-height: 17px; color: var(--orca-foreground); white-space: pre-wrap; overflow-wrap: anywhere; }
.live-tag { flex: none; font: 700 9px/1.5 var(--orca-font-sans); padding: 0 5px; border-radius: 999px; color: var(--ok); background: color-mix(in srgb, var(--ok) 16%, transparent); text-transform: uppercase; margin-left: 6px; }
.src-tag { display: inline-block; margin-left: 5px; font: 600 9.5px/1.5 var(--orca-font-sans); padding: 0 5px; border-radius: 3px; background: color-mix(in srgb, var(--agy) 14%, transparent); color: var(--orca-foreground); vertical-align: 1px; max-width: 140px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.src-tag.gone { background: var(--orca-muted); color: var(--soft); text-decoration: line-through; }
.workers-line { display: flex; flex-wrap: wrap; align-items: center; gap: 3px; }
.workers-line .src-tag { margin-left: 0; }
.bot-row .need { flex: none; font: 700 10px/1.5 var(--orca-font-sans); padding: 0 6px; border-radius: 999px; background: var(--ask); color: #fff; }
.ws h3, .active-head { margin: 0; padding: 7px 8px; font: 600 10.5px/1.4 var(--orca-font-sans); text-transform: uppercase; letter-spacing: .06em; color: var(--soft); border-bottom: 1px solid var(--orca-border); display: flex; align-items: center; gap: 6px; }
.active-head { border-bottom: none; padding: 4px 0; }
.ws .hint { padding: 0 8px; }
.ws-agent:disabled { opacity: .6; cursor: default; }
.attn.block { width: 100%; margin-bottom: 8px; }
.qbtn { display: block; width: 100%; text-align: left; }
.qbtn:hover { filter: brightness(1.06); }
.decision { margin-top: 10px; }
.qline { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; overflow-wrap: anywhere; }
textarea.answer { display: block; width: 100%; margin-top: 10px; padding: 6px 8px; border-radius: 6px; border: 1px solid var(--orca-input); background: var(--orca-background); color: var(--orca-foreground); font: inherit; resize: vertical; }
textarea.answer:focus-visible { outline: 2px solid var(--orca-ring); outline-offset: 1px; }
${SLIDER_CSS}
`
