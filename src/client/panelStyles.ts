/** The DSH settings page and composer share controls, colors and typography. */
export const panelStyles = `
:is(.dsh-np-trace,.dsh-np-settings) {
  --ink:var(--dsw-alias-label-primary,light-dark(#141518,#f3f3f4));
  --muted:var(--dsw-alias-label-secondary,light-dark(#61656c,#bcbec3));
  --paper:var(--dsw-alias-bg-layer-2,light-dark(#fff,#222326));
  --line:var(--dsw-alias-border-l1,light-dark(#e6e6e8,#3d3e42));
  --subtle:color-mix(in srgb,var(--muted) 7%,var(--paper));
  --hover:color-mix(in srgb,var(--ink) 8%,transparent);
  --hover-border:color-mix(in srgb,var(--ink) 30%,var(--line));
  color:var(--ink);container-type:inline-size;
  font:13px/1.5 -apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif;
  text-align:left;letter-spacing:0;
  &, & * {box-sizing:border-box;}
  & :is(p,h2,h3) {margin:0;color:inherit;font:inherit;}
  & button, & summary {cursor:pointer;font:inherit;color:inherit;}
  & button {padding:0;margin:0;border:0;background:none;letter-spacing:inherit;}
  & svg {display:block;flex:none;width:18px;height:18px;}
  & summary {list-style:none;}
  & summary::-webkit-details-marker {display:none;}
  & :is(button,input,summary,textarea):focus-visible {outline:2px solid var(--ink);outline-offset:2px;}
  & .dsh-np-panel-head, & .dsh-np-preference-head, & .dsh-np-prompt-head {display:flex;gap:8px;align-items:center;justify-content:space-between;}
  & .dsh-np-panel-head {padding:12px 15px;flex:none;}
  & .dsh-np-toggle {position:relative;display:inline-flex;align-items:center;justify-content:center;gap:8px;flex:none;
    white-space:nowrap;font-size:12px;color:var(--muted);min-height:26px;min-width:38px;}
  & .dsh-np-toggle:before, & .dsh-np-toggle:after {content:"";border-radius:999px;corner-shape:round;}
  & .dsh-np-toggle:before {order:1;width:36px;height:21px;background:light-dark(#c5c6ca,#606166);}
  & .dsh-np-toggle:after {position:absolute;right:17px;width:17px;height:17px;
    background:var(--dsw-alias-switch-thumb,white);box-shadow:0 1px 3px #0002;}
  & .dsh-np-toggle[aria-checked=true]:before {background:var(--ink);}
  & .dsh-np-toggle[aria-checked=true]:after {right:2px;background:var(--dsw-alias-label-primary-foreground,var(--paper));}
  & .dsh-np-toggle:enabled:hover {filter:brightness(.95);}
  & .dsh-np-toggle:disabled {cursor:default;opacity:.7;}
  & .dsh-np-quick, & .dsh-np-log {display:flex;flex-direction:column;min-height:0;gap:10px;
    padding:0 15px 12px;overflow:auto;overscroll-behavior:contain;}
  & .dsh-np-log {max-height:290px;}
  & :is(.dsh-np-quick,.dsh-np-log)>* {flex:none;min-width:0;}
  & .dsh-np-panel-title, & .dsh-np-panel-foot button {display:inline-flex;gap:7px;align-items:center;}
  & .dsh-np-panel-title {color:var(--ink);font-weight:600;font-size:14px;}
  & .dsh-np-panel-title svg {width:19px;height:19px;}
  & .dsh-np-panel-foot {display:flex;justify-content:space-between;align-items:center;padding:6px 10px;
    border-top:1px solid var(--line);color:var(--muted);font-size:12px;}
  & .dsh-np-panel-foot button {padding:6px;border-radius:6px;}
  & .dsh-np-panel-foot button:hover, & .dsh-np-retry:enabled:hover,
  & .dsh-np-storage-refresh:enabled:hover, & .dsh-np-view-config:hover {background:var(--hover);color:var(--ink);}
  & .dsh-np-panel-foot svg {width:16px;height:16px;}
  & .dsh-np-panel-foot+.dsh-np-note {padding:0 15px 12px;}
  & .dsh-np-learning-head, & .dsh-np-learning-data {display:flex;flex-direction:column;gap:8px;}
  & .dsh-np-preview {display:flex;flex-wrap:wrap;align-items:center;gap:4px 12px;
    padding:9px 10px 9px 12px;border-radius:8px;background:var(--subtle);}
  & .dsh-np-prediction-text {min-width:0;max-height:10em;overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere;font-size:14px;line-height:1.6;}
  & .dsh-np-spec .dsh-np-badge {margin-left:auto;}
  & .dsh-np-response:empty {display:none;}
  & .dsh-np-retry {display:inline-flex;align-items:center;gap:4px;flex:none;min-height:28px;
    margin-left:auto;padding:4px 6px;border-radius:6px;color:var(--muted);font-size:12px;font-weight:500;white-space:nowrap;}
  & .dsh-np-retry svg {width:14px;height:14px;}
  & .dsh-np-retry:disabled {opacity:.6;cursor:default;}
  & .dsh-np-spec {display:flex;justify-content:space-between;align-items:center;color:var(--muted);font-size:12px;
    padding:0 1px;gap:10px;line-height:1.6;font-variant-numeric:tabular-nums;}
  & .dsh-np-model {overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
  & .dsh-np-response {flex:none;}
  & .dsh-np-learning-title {font-weight:600;font-size:14px;}
  & .dsh-np-run-output {background:var(--subtle);padding:10px;border-radius:8px;white-space:pre-wrap;overflow-wrap:anywhere;}
  & .dsh-np-badge {display:inline-flex;gap:6px;align-items:center;color:var(--muted);font-size:12px;white-space:nowrap;}
  & .dsh-np-badge:before {content:"";width:6px;height:6px;border-radius:50%;background:currentColor;}
  & .dsh-np-badge--on:before {background:#16b575;}
  & .dsh-np-badge--off:before {background:#e96156;}
  & .dsh-np-labels, & .dsh-np-label {display:flex;align-items:center;gap:6px;flex-wrap:wrap;}
  & .dsh-np-labels {gap:6px 0;font-size:12px;color:var(--muted);}
  & .dsh-np-label+.dsh-np-label {margin-left:12px;padding-left:12px;border-left:1px solid var(--line);}
  & .dsh-np-label-value {color:var(--ink);font-weight:500;}
  & .dsh-np-run-meta, & .dsh-np-advanced>summary {display:flex;align-items:center;gap:10px;width:100%;}
  & .dsh-np-run-meta {font-size:12px;line-height:20px;color:var(--muted);font-variant-numeric:tabular-nums;gap:7px;}
  & .dsh-np-latency {margin-left:auto;white-space:nowrap;}
  & .dsh-np-run-meta:after, & .dsh-np-prompt-state:after {
    content:"";flex:none;width:6px;height:6px;border:solid currentColor;border-width:0 1.4px 1.4px 0;
    transform:rotate(45deg);margin:0 4px 3px 0;color:var(--muted);}
  & details[open]>.dsh-np-run-meta:after, & .dsh-np-advanced[open] .dsh-np-prompt-state:after {transform:rotate(225deg);margin-bottom:-3px;}
  & .dsh-np-note, & .dsh-np-usage-body, & .dsh-np-details {font-size:12px;line-height:1.6;color:var(--muted);overflow-wrap:anywhere;}
  & .dsh-np-usage-body, & .dsh-np-pre {background:var(--subtle);padding:9px 12px;border-radius:8px;margin:8px 0 0;}
  & .dsh-np-pre {max-height:160px;overflow:auto;white-space:pre-wrap;word-break:break-word;font:12px/1.6 ui-monospace,monospace;}
  & [data-prediction-error] {color:color-mix(in srgb,#e44534 80%,var(--ink));}
  & .dsh-np-hint-summary {font-size:12px;color:var(--muted);}
  & summary:hover {color:var(--ink);}
  & .dsh-np-prompt {font:12px/1.5 ui-monospace,monospace;color:inherit;white-space:pre-wrap;
    width:100%;min-height:170px;border-radius:8px;padding:10px;margin:6px 0;resize:vertical;
    border:1px solid var(--line);background:var(--subtle);}
  & .dsh-np-reset {padding:4px 9px;border-radius:6px;border:1px solid var(--line);font-size:12px;}
  & .dsh-np-learning-head {gap:5px;}
  & .dsh-np-confirm {display:flex;flex-wrap:wrap;align-items:center;gap:6px;background:var(--subtle);padding:10px;border-radius:8px;}
  & .dsh-np-confirm-text {margin-right:auto;}
  & .dsh-np-confirm button:last-child {color:color-mix(in srgb,#ed4937 80%,var(--ink));}
  & .dsh-np-segments {display:flex;gap:3px;background:var(--subtle);padding:3px;border-radius:8px;}
  & .dsh-np-segment {flex:1;min-height:32px;border-radius:6px;color:var(--muted);}
  & .dsh-np-segment:hover {color:var(--ink);}
  & .dsh-np-segment[aria-pressed=true] {color:var(--ink);background:var(--paper);box-shadow:0 1px 3px #0002;font-weight:600;}
  & table.dsh-np-counts {width:100%;border-collapse:collapse;table-layout:fixed;display:table;margin:0;font-size:12px;}
  & .dsh-np-counts :is(th,td) {font-weight:400;text-align:left;line-height:27px;border:0;padding:0 6px;background:none;}
  & .dsh-np-counts tr+tr {border-top:1px solid var(--line);}
  & .dsh-np-counts .dsh-np-source {width:max(26%,74px);}
  & .dsh-np-counts .dsh-np-samples {text-align:right;font-variant-numeric:tabular-nums;width:max(18%,52px);overflow-wrap:anywhere;}
  & .dsh-np-counts thead, & .dsh-np-count-label {color:var(--muted);}
  & .dsh-np-counts tbody tr:first-child {background:var(--subtle);}
  & .dsh-np-counts tbody :is(th,td) {vertical-align:top;padding-block:6px;line-height:22px;}
  & .dsh-np-counts .dsh-np-count-label {white-space:pre-line;font-variant-numeric:tabular-nums;overflow-wrap:anywhere;}
  & .dsh-np-counts tbody tr:first-child .dsh-np-count-label {color:var(--ink);}
  & .dsh-np-trace-head {display:flex;align-items:baseline;gap:10px;color:var(--muted);font-size:12px;overflow-wrap:anywhere;}
  & .dsh-np-trace-line {display:flex;gap:10px;margin:-4px -5px 0;padding:5px;border-radius:6px;font-size:12px;line-height:1.65;cursor:help;}
  & .dsh-np-trace-line:hover {background:var(--subtle);}
  & .dsh-np-trace-time, & .dsh-np-trace-count {flex:none;color:var(--muted);font-variant-numeric:tabular-nums;}
  & .dsh-np-trace-time {width:52px;}
  & .dsh-np-trace-count {margin-left:auto;white-space:nowrap;}
  & .dsh-np-trace-text {min-width:0;color:var(--ink);overflow-wrap:anywhere;white-space:pre-wrap;}
}
.dsh-np-trace {
  position:fixed;z-index:2147483001;display:flex;flex-direction:column;max-height:min(440px,100dvh - 16px);
  overflow:hidden;background:var(--paper);border:1px solid color-mix(in srgb,var(--muted) 22%,var(--paper));border-radius:15px;
  box-shadow:0 14px 36px -9px light-dark(#1c2e5226,#05081880),0 3px 8px light-dark(#1c2e5212,#05081840);
}
.dsh-np-settings {
  padding:8px 0 16px;width:100%;min-width:0;
  & .dsh-np-settings-header {display:flex;align-items:center;justify-content:space-between;gap:8px;min-height:30px;}
  & .dsh-np-settings-title {font-size:18px;font-weight:550;line-height:28px;}
  & .dsh-np-tabs {display:flex;flex-wrap:wrap;align-items:center;gap:4px 22px;margin:12px 0 22px;border-bottom:1px solid var(--line);}
  & .dsh-np-tab {position:relative;display:inline-flex;align-items:center;justify-content:center;gap:6px;
    padding:10px 0 12px;color:var(--muted);font-size:14px;white-space:nowrap;}
  & .dsh-np-tab:hover {color:var(--ink);}
  & .dsh-np-tab[aria-pressed=true] {color:var(--ink);font-weight:600;}
  & .dsh-np-tab[aria-pressed=true]:after {content:"";position:absolute;inset:auto 0 -1px;height:2px;border-radius:3px;background:currentColor;}
  & .dsh-np-pane {
    display:flex;flex-direction:column;gap:18px;
    --control-width:clamp(152px,32cqi,180px);
    --group-padding:16px;
    --control-edge:calc(var(--group-padding) + 1px);
  }
  & .dsh-np-switch-row {display:flex;justify-content:space-between;align-items:center;gap:22px;}
  & .dsh-np-row-name {font-size:14px;font-weight:500;}
  & .dsh-np-help {cursor:help;}
  & .dsh-np-help:focus-visible {outline:2px solid var(--ink);outline-offset:3px;border-radius:3px;}
  & .dsh-np-setting-tip {
    position:fixed;inset:auto;z-index:10;margin:0;width:max-content;max-width:min(300px,calc(100vw - 24px));
    border:1px solid var(--dsw-alias-border-l2,var(--line));border-radius:8px;padding:9px 12px;
    background:var(--dsw-alias-bg-layer-3,var(--paper));color:var(--ink);pointer-events:none;
    font-size:12px;line-height:1.65;white-space:pre-line;box-shadow:0 4px 16px #0002;overflow-wrap:anywhere;}
  & .dsh-np-storage {display:grid;gap:12px;border-top:1px solid var(--line);padding-top:16px;}
  & .dsh-np-storage-total, & .dsh-np-storage-value {font-size:12px;color:var(--muted);font-variant-numeric:tabular-nums;}
  & .dsh-np-storage-refresh {display:inline-flex;align-items:center;gap:4px;margin-left:auto;
    padding:4px 6px;border-radius:6px;color:var(--muted);font-size:12px;font-weight:500;}
  & .dsh-np-storage-refresh svg {width:15px;height:15px;}
  & .dsh-np-storage-row {display:grid;align-items:center;grid-template-columns:1fr auto auto;gap:4px 14px;}
  & .dsh-np-storage button:disabled {cursor:default;opacity:.5;border-color:var(--line);}
  /* Keep the action column aligned with the inside edge of both bordered groups. */
  & .dsh-np-settings-enable {margin-right:var(--control-edge);justify-content:flex-end;}
  & :is(.dsh-np-model-group,.dsh-np-generation-group,.dsh-np-assistance,.dsh-np-learning) {
    display:grid;grid-template-columns:minmax(0,1fr);gap:9px;}
  & .dsh-np-section-title {font-size:15px;font-weight:600;line-height:22px;color:var(--ink);}
  & .dsh-np-model-row, & .dsh-np-parameters, & .dsh-np-input-options {
    padding:0 var(--group-padding);border:1px solid var(--line);border-radius:12px;min-width:0;}
  & .dsh-np-model-row, & .dsh-np-row {
    display:flex;justify-content:space-between;align-items:center;gap:16px;min-width:0;padding-block:13px;}
  & .dsh-np-row+.dsh-np-row {border-top:1px solid var(--line);}
  & .dsh-np-model-info {display:grid;gap:3px;min-width:0;overflow-wrap:anywhere;}
  & .dsh-np-model-name {font-size:14px;font-weight:500;}
  & .dsh-np-provider-label {margin-right:6px;}
  & .dsh-np-picker, & .dsh-np-slider, & .dsh-np-prompt-state {flex:none;min-width:0;width:var(--control-width);}
  & .dsh-np-picker, & .dsh-np-slider {display:flex;align-items:center;gap:10px;height:34px;}
  & .dsh-np-slider .dsh-np-temperature {flex:1;min-width:0;margin:0;accent-color:var(--ink);cursor:pointer;}
  & .dsh-np-temperature-value {font-variant-numeric:tabular-nums;flex:0 0 32px;text-align:right;}
  & .dsh-np-menu, & .dsh-np-select {min-width:0;width:100%;}
  & .dsh-np-select, & .dsh-np-prompt-state {display:flex;align-items:center;justify-content:space-between;gap:10px;
    height:34px;border:1px solid var(--line);
    border-radius:8px;padding:0 10px;background:var(--subtle);font-size:13px;}
  & .dsh-np-select>span {overflow:hidden;white-space:nowrap;text-overflow:ellipsis;}
  & .dsh-np-select>svg {width:14px;height:14px;color:var(--muted);}
  & .dsh-np-input-options > :is(.dsh-np-switch-row,.dsh-np-learning-head) {padding-block:11px;}
  & .dsh-np-input-options > .dsh-np-switch-row+.dsh-np-switch-row {border-top:1px solid var(--line);}
  & .dsh-np-advanced {min-width:0;}
  & .dsh-np-advanced>summary {padding-right:var(--control-edge);}
  & .dsh-np-prompt-state {margin-left:auto;}
  & .dsh-np-prompt-state:after {box-sizing:border-box;border-width:0 1px 1px 0;}
  & .dsh-np-prompt-block {padding-top:8px;}
  & .dsh-np-prompt-head .dsh-np-reset {margin-left:auto;}
  & .dsh-np-view-config {display:flex;align-items:center;gap:5px;padding:0 7px;min-height:30px;
    font-size:13px;color:var(--muted);border-radius:7px;}
  & .dsh-np-view-config svg {width:16px;height:16px;}
  & .dsh-np-select:is(:hover,[aria-expanded=true]), & .dsh-np-reset:hover,
  & .dsh-np-advanced>summary:hover .dsh-np-prompt-state {border-color:var(--hover-border);}
  & .dsh-np-learning-data {gap:10px;padding:12px 0 14px;border-top:1px solid var(--line);}
  & .dsh-np-counts :is(th,td) {line-height:32px;}
}
/* DSH portals the menus and modal outside the settings page. */
.dsh-np-config-dialog[role="dialog"] {width:min(720px,100%);max-height:100%;}
.dsh-np-config-content {min-height:0;overflow:auto;}
.dsh-np-config-content>div:has(>.dsh-np-config-code) {min-height:0;}
.dsh-np-config-model {margin:0 0 10px;font-size:13px;color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere;}
.dsh-np-config-code {margin:0;padding:12px;max-height:min(60vh,560px);overflow:auto;user-select:text;
  border:1px solid var(--dsw-alias-border-l1);border-radius:var(--dsw-radius-lg);
  background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary);
  font:12.5px/1.5 var(--dsw-font-mono,ui-monospace,SFMono-Regular,Menlo,monospace);
  white-space:pre-wrap;overflow-wrap:anywhere;tab-size:2;}
.dsh-np-model-list[data-anchor-side] {width:min(338px,calc(100vw - 24px));}
.dsh-np-option small {display:block;white-space:normal;overflow-wrap:anywhere;
  color:var(--dsw-alias-label-secondary);font-size:11px;line-height:16px;}
@container (max-width:420px) {
  .dsh-np-settings .dsh-np-tabs {display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:4px;margin:10px 0 16px;border:0;}
  .dsh-np-settings .dsh-np-tab {padding:9px 4px;font-size:13px;border-radius:7px;}
  .dsh-np-settings .dsh-np-tab[aria-pressed=true] {background:var(--hover);}
  .dsh-np-settings .dsh-np-tab[aria-pressed=true]:after {display:none;}
  .dsh-np-settings .dsh-np-switch-row {gap:10px;}
  .dsh-np-settings .dsh-np-pane {--group-padding:12px;--control-width:100%;}
  .dsh-np-settings :is(.dsh-np-model-row,.dsh-np-row,.dsh-np-advanced>summary) {flex-direction:column;align-items:stretch;gap:9px;}
  .dsh-np-settings .dsh-np-prompt-state {width:calc(100% - var(--control-edge));}
  .dsh-np-settings .dsh-np-toggle {font-size:11px;gap:4px;}
  .dsh-np-settings .dsh-np-storage-row {grid-template-columns:1fr auto;}
  .dsh-np-settings .dsh-np-storage-row>.dsh-np-reset {grid-column:2;grid-row:1/3;}
  .dsh-np-trace .dsh-np-label+.dsh-np-label {margin-left:6px;padding-left:6px;}
  .dsh-np-trace .dsh-np-run-meta {font-size:11px;gap:4px;flex-wrap:wrap;}
}
@container (max-width:310px) {
  .dsh-np-settings .dsh-np-tab svg {display:none;}
  .dsh-np-settings .dsh-np-tab {padding-inline:0;font-size:12px;}
}
`
