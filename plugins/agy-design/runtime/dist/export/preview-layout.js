                                              
import { requestsMobileReflow } from '../storage/html-patcher.js';

// A percentage minimum inside a block with only min-height resolves against
// an indefinite height. A single grid track fills spare space and can still
// grow with a reading page. Do not regroup unrelated siblings or imports.
export function reflowSurfaceCss(board            ) {
  if (board.platform !== 'web' || board.tags?.includes('source-layout')) return '';
  const content = ':not(style,script,template,meta,link)';
  return `@layer reset {
    :where(.ag-board-root:has(> [data-mobile-layout="reflow"]:not([data-doc-type])):not(:has(> ${content} ~ ${content}))) {
      display: grid;
      grid-template-columns: minmax(0, 1fr);
    }
  }`;
}

export function mobileReflow(board            , html        ) {
  return (board.platform === 'ios' || board.platform === 'android') && requestsMobileReflow(html);
}

export function previewLayout(board            , html        ) {
  // Ignore device mockups embedded in a web page. Only its outer stage sets the mode.
  const tag = html.match(/^\s*(?:<!--[\s\S]*?-->\s*)*(<[^>]+>)/)?.[1] ?? '';
  const device = /^<ag-(?:ios|android|miniprogram)-frame\b/i.test(tag);
  const framed = device || /^<ag-window-frame\b/i.test(tag);
  const mobile = device || ['ios', 'android', 'miniprogram'].includes(board.platform);
  const paper = /^<ag-doc-page\b/i.test(tag) || /\sdata-doc-type=["'](?:poster|flier|print)["']/i.test(tag);
  // Reflow only an authored outer container. Fixed game and timeline stages
  // retain their original coordinates unless their surrounding UI opts in.
  if ((board.platform === 'game' || board.platform === 'motion') && requestsMobileReflow(html)) {
    return {
      fit: false, framed, mobile, bootstrap: '', rules: '',
      sizing: `
        width: min(100%, ${board.w}px);
        min-width: 0;
        min-height: 100dvh;
        container-type: inline-size;
        zoom: 1;`,
    };
  }
  // Keep the canvas size at wide widths. A smaller window changes the actual
  // containing block so the board's own responsive rules can run without zoom.
  if (mobileReflow(board, html)) return {
    fit: false, framed, mobile, bootstrap: '', rules: '',
    sizing: `
      flex: none;
      width: min(100%, ${board.w}px);
      min-width: 0;
      height: min(100dvh, ${board.h}px);
      container-type: size;
      overflow: auto;
      zoom: 1;`,
  };
  const fit = mobile || paper || /^<ag-deck-stage\b/i.test(tag) || !['doc', 'web'].includes(board.platform);
  const intrinsic = /^<ag-(?:doc-page|miniprogram-frame|motion-stage)\b/i.test(tag);
  const x = board.frameInsets?.x ?? 0;
  const y = board.frameInsets?.y ?? 0;

  // atan2/tan gives a unitless length ratio even in engines without CSS length
  // division. Zoom reserves scaled layout space and works in script-free previews.
  const sizing = fit ? `
      flex: none;
      --ag-preview-width: ${board.w}px;
      --ag-preview-height: ${board.h}px;
      width: var(--ag-preview-width);
      height: var(--ag-preview-height);
      container-type: size;
      margin: ${y}px ${x}px;
      zoom: min(1,
        tan(atan2(100dvw, calc(var(--ag-preview-width) + ${x * 2}px))),
        tan(atan2(100dvh, calc(var(--ag-preview-height) + ${y * 2}px))));`
    : `
      container-type: inline-size;
      width: 100%;
      min-width: 0;
      max-width: ${Math.max(board.w, 1200)}px;
      min-height: 100dvh;`;

  return {
    fit, framed, mobile, sizing,
    // At the authored size a native imported layout must retain the author's wrapping and media rules.
    // A narrower viewport may still need the reading-surface fallbacks.
    rules: fit ? fixedRules : board.tags?.includes('source-layout')
      ? `@media (width < ${board.w}px) {\n${reflowRules}\n}`
      : reflowRules,
    bootstrap: fit && intrinsic ? measureStarter : '',
  };
}

// A print preset may be landscape, and miniature app frames include a bezel.
// Measure the upgraded element in layout pixels before applying preview zoom.
const measureStarter = `
(() => {
  if (typeof document === 'undefined') return;
  const root = document.getElementById('ag-preview-root');
  const stage = root?.firstElementChild;
  if (!stage?.shadowRoot || stage.nextElementSibling || !stage.offsetWidth || !stage.offsetHeight) return;
  root.style.setProperty('--ag-preview-width', stage.offsetWidth + 'px');
  root.style.setProperty('--ag-preview-height', stage.offsetHeight + 'px');
})();`;

const fixedRules = `
    #ag-preview-root > :is(ag-doc-page, ag-miniprogram-frame, ag-motion-stage) { vertical-align: top; }
    #ag-preview-root > ag-deck-stage { height: 100%; }
    @media print {
      #ag-preview-root.ag-board-root { zoom: 1; margin: 0; }
    }`;

// Scope fallback rules to the standalone reading surface and common semantic structures.
const reflowRules = `
    #ag-preview-root [data-ue-id="spec-root"] .type-sample {
      padding-block: 0.18em;
      overflow-wrap: anywhere;
    }
    #ag-preview-root :where(img, video, canvas) { max-inline-size: 100%; }
    #ag-preview-root :where(h1, h2, h3, p, li, dd) { overflow-wrap: anywhere; }
    @container ag-board (max-width: 900px) {
      #ag-preview-root > :is(div, main, article, section):has(aside, nav, header) {
        max-width: 100%;
        box-sizing: border-box;
      }
      #ag-preview-root :is(div, main, section):has(> aside, > nav):has(> main, > article, > div) {
        grid-template-columns: minmax(0, 1fr);
        flex-direction: column;
        height: auto;
      }
      #ag-preview-root :is(header, [role="toolbar"]),
      #ag-preview-root header > :has(> [role="group"]) {
        flex-wrap: wrap;
        height: auto;
      }
      :where(#ag-preview-root) :is(header, [role="banner"]):has(h1) {
        flex-direction: column;
        grid-template-columns: minmax(0, 1fr);
        align-items: stretch;
        gap: 12px;
      }
      :where(#ag-preview-root) :is(header, [role="banner"]):has(h1) > * {
        flex: 0 1 auto;
        min-width: 0;
        max-width: 100%;
        overflow-wrap: anywhere;
        white-space: normal;
        text-align: start;
      }
      #ag-preview-root :is([data-doc-type], [data-ue-id="spec-root"]) {
        box-sizing: border-box;
        width: 100%;
        min-width: 0;
        padding: clamp(16px, 5cqw, 44px);
      }
      #ag-preview-root :is([data-doc-type="design-rfc"], [data-ue-id="spec-root"]) :has(> [data-rfc-option]) {
        grid-template-columns: repeat(auto-fit, minmax(min(100%, 280px), 1fr));
      }
      #ag-preview-root [data-doc-type] > :is(nav, aside) {
        position: static;
        max-width: 100%;
      }
      #ag-preview-root [data-doc-type]:has(> nav, > aside),
      #ag-preview-root [data-ue-id="spec-root"] :is(.guardrail-grid, .state-grid, .spec-grid) {
        grid-template-columns: minmax(0, 1fr);
      }
      #ag-preview-root table:not(.tbl-scroll > table) {
        display: block;
        max-width: 100%;
        overflow-x: auto;
      }
      #ag-preview-root pre { max-width: 100%; overflow-x: auto; }
    }
    @container ag-board (max-width: 640px) {
      #ag-preview-root > [role="status"] {
        position: static;
        flex-wrap: wrap;
      }
      #ag-preview-root :is(div, li):has(> span + span):has(> button) {
        grid-template-columns: auto minmax(0, 1fr);
        flex-wrap: wrap;
      }
      #ag-preview-root :is(div, li):has(> button) > span + span {
        white-space: normal;
        overflow-wrap: anywhere;
      }
      #ag-preview-root :is(div, form):has(> input):has(> button) {
        flex-wrap: wrap;
      }
      #ag-preview-root :is(div, form):has(> button) > input:is([type="text"], [type="search"], :not([type])) {
        min-width: 0;
        max-width: 100%;
        flex-basis: 100%;
      }
      #ag-preview-root :is(main, article, [data-doc-type]) > :is(section, div):has(> :is(article, section, [data-rfc-section], [data-rfc-option])),
      #ag-preview-root :is(main, [data-doc-type]):has(> section) {
        grid-template-columns: minmax(0, 1fr);
        flex-direction: column;
      }
    }`;
