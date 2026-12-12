// Panel styles: every colour comes from Orca's `--orca-*` theme variables.
import { SLIDER_CSS } from '../ui/slider'

export const PANEL_CSS = `
:root { color-scheme: light dark; --danger: var(--orca-destructive, #e5484d); --claude: #d97757; --codex: #10a37f; --agy: #4f86f7; --you: var(--orca-primary); }
* { box-sizing: border-box; }
html, body { margin: 0; height: 100%; }
body { font: 12.5px/1.45 var(--orca-font-sans, system-ui, sans-serif); color: var(--orca-foreground); background: var(--orca-background); overflow: hidden; }
button { font: inherit; color: inherit; background: none; border: 0; padding: 0; cursor: pointer; }
button:focus-visible, [tabindex]:focus-visible { outline: 2px solid var(--orca-ring); outline-offset: 1px; border-radius: 4px; }
.icon { flex: none; vertical-align: -2px; }
#app { display: flex; flex-direction: column; height: 100%; }
.chrome { display: contents; }

.top { display: flex; align-items: center; gap: 6px; padding: 8px 8px 6px; border-bottom: 1px solid var(--orca-border); flex-wrap: wrap; }
.tabs { display: inline-flex; padding: 2px; border-radius: 6px; background: var(--orca-muted); }
.tab { padding: 3px 10px; border-radius: 4px; color: var(--orca-muted-foreground); font-weight: 500; }
.tab.on { background: var(--orca-card); color: var(--orca-foreground); box-shadow: 0 1px 2px rgb(0 0 0 / .12); }
.spacer { flex: 1; }
.pill { display: inline-flex; align-items: center; gap: 4px; padding: 3px 8px; border-radius: 999px; border: 1px solid var(--orca-border); color: var(--orca-muted-foreground); white-space: nowrap; }
.pill.on { background: var(--orca-accent); color: var(--orca-accent-foreground); border-color: transparent; }
.iconbtn { display: inline-flex; align-items: center; justify-content: center; width: 24px; height: 24px; border-radius: 5px; color: var(--orca-muted-foreground); }
.iconbtn:hover:not(:disabled), .pill:hover, .tab:hover { background: var(--orca-accent); color: var(--orca-accent-foreground); }
.iconbtn:disabled { opacity: .4; cursor: default; }
.zoom { display: inline-flex; align-items: center; gap: 1px; }

.session-row { position: relative; padding: 6px 8px; border-bottom: 1px solid var(--orca-border); }
.picker { width: 100%; display: flex; align-items: center; gap: 6px; padding: 5px 8px; border-radius: 6px; border: 1px solid var(--orca-input); background: var(--orca-card); text-align: left; }
.picker .title { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 500; }
.picker .meta { color: var(--orca-muted-foreground); font-size: 11px; white-space: nowrap; }
.menu { position: absolute; left: 8px; right: 8px; top: calc(100% - 2px); z-index: 20; max-height: 320px; overflow: auto; padding: 4px; border-radius: 8px; background: var(--orca-popover); color: var(--orca-popover-foreground); border: 1px solid var(--orca-border); box-shadow: 0 8px 24px rgb(0 0 0 / .25); }
.menu-item { width: 100%; display: flex; align-items: center; gap: 6px; padding: 5px 6px; border-radius: 5px; text-align: left; }
.menu-item:hover, .menu-item.on { background: var(--orca-accent); color: var(--orca-accent-foreground); }
.menu-item .title { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.menu-item .meta { font-size: 11px; opacity: .7; white-space: nowrap; }

.badge { display: inline-flex; align-items: center; justify-content: center; min-width: 18px; height: 18px; padding: 0 5px; border-radius: 4px; font: 700 10px/1 var(--orca-font-sans); color: #fff; letter-spacing: .02em; flex: none; }
.badge.claude { background: var(--claude); }
.badge.codex { background: var(--codex); }
.badge.antigravity { background: var(--agy); }
.run-dot { width: 7px; height: 7px; border-radius: 50%; background: var(--orca-muted-foreground); opacity: .45; flex: none; }
.run-dot.working { background: #30a46c; opacity: 1; box-shadow: 0 0 0 3px color-mix(in srgb, #30a46c 25%, transparent); }
.run-dot.waiting, .run-dot.blocked { background: var(--danger); opacity: 1; box-shadow: 0 0 0 3px color-mix(in srgb, var(--danger) 25%, transparent); }
.run-dot.done { background: var(--orca-muted-foreground); opacity: .8; }

.body { flex: 1; overflow: auto; overflow-anchor: none; padding: 8px 8px 72px; }
.empty { padding: 24px 12px; text-align: center; color: var(--orca-muted-foreground); }
.empty b { display: block; color: var(--orca-foreground); margin-bottom: 4px; }
.empty code, .hint code { font-family: var(--orca-font-mono, monospace); font-size: 11px; padding: 0 3px; border-radius: 3px; background: var(--orca-muted); }

.card { word-break: keep-all; overflow-wrap: anywhere; border: 1px solid var(--orca-border); background: var(--orca-card); color: var(--orca-card-foreground); border-radius: calc(var(--orca-radius, 6px) + 2px); padding: 10px; margin-bottom: 10px; }
.card-head { display: flex; align-items: flex-start; gap: 6px; }
.card-head .goal { flex: 1; font-weight: 600; font-size: 13px; line-height: 1.35; }
.card-head .goal .label { display: block; font: 600 10px/1.4 var(--orca-font-sans); text-transform: uppercase; letter-spacing: .06em; color: var(--orca-muted-foreground); }
.card-icon { color: var(--orca-primary); margin-top: 2px; }
.spin .icon { animation: spin 1s linear infinite; }
@keyframes spin { to { transform: rotate(360deg); } }
.card-row { display: flex; gap: 6px; margin-top: 7px; }
.card-row .icon { color: var(--orca-muted-foreground); margin-top: 2px; }
.card-row .k { font-weight: 600; margin-right: 4px; }
.card-row.muted { color: var(--orca-muted-foreground); }
.refs { display: flex; flex-wrap: wrap; gap: 4px; margin-top: 8px; }
.ref { display: inline-flex; align-items: center; gap: 3px; padding: 1px 7px; border-radius: 999px; font-size: 11px; font-weight: 600; border: 1px solid var(--orca-border); background: var(--orca-secondary); color: var(--orca-secondary-foreground); }
.ref.pr { border-color: color-mix(in srgb, #8e4ec6 55%, var(--orca-border)); }
.ref.issue { border-color: color-mix(in srgb, #30a46c 55%, var(--orca-border)); }
.ref[disabled] { cursor: default; opacity: .85; }
.links { margin-top: 8px; border-top: 1px dashed var(--orca-border); padding-top: 6px; display: grid; gap: 2px; }
.link { display: flex; align-items: center; gap: 6px; padding: 2px 4px; border-radius: 4px; text-align: left; min-width: 0; }
.link:hover { background: var(--orca-accent); color: var(--orca-accent-foreground); }
.link .t { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--orca-primary); }
.link time { font-size: 10.5px; color: var(--orca-muted-foreground); }
.notice { margin-top: 8px; font-size: 11px; color: var(--orca-muted-foreground); padding: 4px 6px; border-radius: 4px; background: var(--orca-muted); }

.tl { list-style: none; margin: 0; padding: 0 0 0 14px; position: relative; }
.tl::before { content: ''; position: absolute; left: 5px; top: 6px; bottom: 6px; width: 2px; background: var(--orca-border); border-radius: 1px; }
.tl > li { position: relative; margin: 0 0 8px; }
.tl .dot { position: absolute; left: -13px; top: 5px; width: 8px; height: 8px; border-radius: 50%; background: var(--orca-background); border: 2px solid var(--orca-muted-foreground); }
.now { display: flex; align-items: center; gap: 6px; font-weight: 700; font-size: 11px; color: var(--orca-primary); text-transform: uppercase; letter-spacing: .06em; }
.now .dot { border-color: var(--orca-primary); background: var(--orca-primary); }
.date { margin: 12px 0 8px -14px !important; font: 600 10.5px/1.6 var(--orca-font-sans); color: var(--orca-muted-foreground); text-transform: uppercase; letter-spacing: .06em; background: var(--orca-background); padding-left: 0; }
.gap { display: flex; align-items: center; gap: 6px; color: var(--orca-muted-foreground); font-size: 11px; margin-left: -14px !important; }
.gap svg { flex: none; color: var(--orca-muted-foreground); }
.turn-head { display: flex; align-items: center; gap: 6px; }
.who { font-weight: 600; }
.turn.user .who { color: var(--you); }
.turn.claude .dot { border-color: var(--claude); }
.turn.codex .dot { border-color: var(--codex); }
.turn.antigravity .dot { border-color: var(--agy); }
.turn.user .dot { border-color: var(--you); }
.turn time, .shot-card time { font-size: 10.5px; color: var(--orca-muted-foreground); }
.turn-text { margin-top: 1px; white-space: pre-wrap; word-break: keep-all; overflow-wrap: anywhere; display: -webkit-box; -webkit-box-orient: vertical; overflow: hidden; border-radius: 4px; }
.turn-text.open { display: block; }
.turn.clamped .turn-text, .turn.open .turn-text { cursor: pointer; }
.turn.clamped .turn-text:hover, .turn.open .turn-text:hover { box-shadow: 0 0 0 1px var(--orca-border); }
.turn.user .turn-text { padding: 4px 8px; border-radius: 8px; background: var(--orca-muted); }
.turn-toggle { display: none; align-items: center; gap: 2px; margin-left: auto; padding: 0 4px; border-radius: 4px; font-size: 10.5px; color: var(--orca-muted-foreground); }
.turn.clamped .turn-toggle, .turn.open .turn-toggle { display: inline-flex; }
.turn.open .turn-toggle .icon { transform: rotate(180deg); }
.turn-toggle:hover, .more-tools:hover { background: var(--orca-accent); color: var(--orca-accent-foreground); }
.tools { display: flex; flex-wrap: wrap; gap: 3px; margin-top: 3px; }
.chip { font: 500 10px/1.5 var(--orca-font-mono, monospace); padding: 0 5px; border-radius: 3px; background: var(--orca-muted); color: var(--orca-muted-foreground); }
.flag { font: 700 10px/1.5 var(--orca-font-sans); padding: 0 6px; border-radius: 999px; background: var(--danger); color: #fff; text-transform: uppercase; }
.turn.asked .dot, .turn.waiting .dot { border-color: var(--danger); background: var(--danger); }
.turn.asked .turn-text, .turn.waiting .turn-text { color: var(--danger); }
.turn.asked .who, .turn.waiting .who { color: var(--danger); }
.fold { font-size: 11px; font-weight: 600; padding: 1px 8px; border-radius: 999px; border: 1px dashed var(--orca-border); color: var(--orca-muted-foreground); }
.fold:hover, .fold.open { color: var(--orca-foreground); border-style: solid; }

.shot-card { display: flex; gap: 8px; padding: 6px; border-radius: 8px; border: 1px solid var(--orca-border); background: var(--orca-card); text-align: left; width: 100%; }
.shot-card:hover { border-color: var(--orca-ring); }
.shot-card.sel { border-color: var(--orca-primary); box-shadow: 0 0 0 1px var(--orca-primary); }
.thumb { flex: none; border-radius: 5px; background: var(--orca-muted); object-fit: cover; display: block; }
.thumb.loading { animation: pulse 1.2s ease-in-out infinite; }
.thumb.broken { opacity: .3; }
@keyframes pulse { 50% { opacity: .5; } }
.shot-meta { min-width: 0; flex: 1; }
.shot-title { font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.shot-note { color: var(--orca-muted-foreground); font-size: 11.5px; display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; white-space: pre-wrap; }
.sel-tag { font: 700 9.5px/1.5 var(--orca-font-sans); padding: 0 5px; border-radius: 3px; background: var(--orca-primary); color: var(--orca-primary-foreground); margin-left: 4px; }
.src { font-size: 10px; color: var(--orca-muted-foreground); margin-left: 4px; }

.grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(var(--tile, 120px), 1fr)); gap: 6px; }
.tile { position: relative; display: flex; flex-direction: column; border-radius: 8px; border: 1px solid var(--orca-border); background: var(--orca-card); overflow: hidden; text-align: left; }
.tile:hover { border-color: var(--orca-ring); }
.tile.sel { border-color: var(--orca-primary); box-shadow: 0 0 0 1px var(--orca-primary); }
.tile img { width: 100%; aspect-ratio: 16 / 10; object-fit: cover; background: var(--orca-muted); display: block; }
.tile .cap { padding: 4px 6px; min-width: 0; }
.tile .cap div { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.tile .cap time { font-size: 10.5px; color: var(--orca-muted-foreground); }
.tile .corner { position: absolute; top: 4px; left: 4px; }
.pickbox { border: 1px solid var(--orca-border); border-radius: 8px; padding: 8px; margin-bottom: 8px; background: var(--orca-card); }
.slots { display: grid; grid-template-columns: 1fr auto 1fr; gap: 6px; align-items: center; }
.slot { min-width: 0; padding: 4px 6px; border-radius: 6px; border: 1px dashed var(--orca-border); font-size: 11.5px; }
.slot b { display: block; font-size: 10px; text-transform: uppercase; letter-spacing: .06em; color: var(--orca-muted-foreground); }
.slot span { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.actions { display: flex; gap: 6px; margin-top: 8px; flex-wrap: wrap; }
.btn { display: inline-flex; align-items: center; gap: 5px; padding: 4px 10px; border-radius: 6px; background: var(--orca-secondary); color: var(--orca-secondary-foreground); border: 1px solid var(--orca-border); font-weight: 500; }
.btn.primary { background: var(--orca-primary); color: var(--orca-primary-foreground); border-color: transparent; }
.btn:disabled { opacity: .45; cursor: default; }
.btn.more { display: flex; justify-content: center; width: 100%; margin: 8px 0 4px; }
.inline-compare { margin: 8px 0; }
.inline-compare .cmp { max-height: 420px; }
.hint { color: var(--orca-muted-foreground); font-size: 11px; margin: 0 0 8px; }

.compare-bar { position: absolute; left: 8px; right: 8px; bottom: 8px; display: flex; align-items: center; gap: 6px; padding: 6px 8px; border-radius: 8px; background: var(--orca-popover); color: var(--orca-popover-foreground); border: 1px solid var(--orca-border); box-shadow: 0 6px 20px rgb(0 0 0 / .22); z-index: 10; }
.compare-bar .txt { flex: 1; min-width: 0; font-size: 11.5px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

.ws { border: 1px solid var(--orca-border); border-radius: 8px; background: var(--orca-card); margin-bottom: 8px; overflow: hidden; }
.ws-head { width: 100%; display: flex; align-items: center; gap: 6px; padding: 7px 8px; text-align: left; border-bottom: 1px solid var(--orca-border); }
.ws-head:hover, .ws-agent:hover { background: var(--orca-accent); color: var(--orca-accent-foreground); }
.ws-head .name { font-weight: 600; flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ws-head .meta, .ws-agent .meta { font-size: 11px; color: var(--orca-muted-foreground); white-space: nowrap; }
.ws-agent { width: 100%; display: flex; align-items: center; gap: 6px; padding: 5px 8px; text-align: left; }
.ws-agent .title { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.toast { position: absolute; left: 50%; bottom: 60px; transform: translateX(-50%); max-width: 90%; padding: 5px 10px; border-radius: 6px; background: var(--orca-popover); color: var(--orca-popover-foreground); border: 1px solid var(--orca-border); box-shadow: 0 4px 14px rgb(0 0 0 / .2); font-size: 11.5px; z-index: 30; }
${SLIDER_CSS}
`
