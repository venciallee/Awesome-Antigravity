/**
 * AGY Design — Zero-CDN Vanilla Web Component Starter Registry & Catalog.
 * Safe to import in both browser (MCP App iframe) and Node.js (design_get_starter_spec / build.mjs).
 */

import {
  IOS_PRESETS,
  AgIosFrame,
  AgIosNavbar,
  AgIosTabbar,
  AgIosSheet,
  registerIosStarters,
} from './ag-ios-frame.js';
import { ANDROID_PRESETS, AgAndroidFrame, registerAndroidStarter } from './ag-android-frame.js';
import { MINIPROGRAM_PRESETS, AgMiniprogramFrame, registerMiniprogramStarter } from './ag-miniprogram-frame.js';
import { WEB_PRESETS, AgWebShell, registerWebShellStarter } from './ag-web-shell.js';
import { WINDOW_PRESETS, AgWindowFrame, registerWindowFrameStarter } from './ag-window-frame.js';
import { AgFlowCanvas, AgFlowCell, registerFlowCanvasStarter } from './ag-flow-canvas.js';
import { DECK_CANONICAL, AgDeckStage, registerDeckStageStarter } from './ag-deck-stage.js';
import { DOC_PRESETS, AgDocPage, registerDocPageStarter } from './ag-doc-page.js';
import { AgImageSlot, registerImageSlotStarter } from './ag-image-slot.js';
import {
  MOTION_SPRING_PRESETS,
  evaluateMotionEasing,
  AgSprite,
  AgMotionStage,
  registerMotionStarters,
} from './ag-motion-stage.js';
import { THREE_CAMERA_PRESETS, AgThreeStage, registerThreeStageStarter } from './ag-three-stage.js';
import { SCENE_KINDS, normalizeScene, sceneIssues } from './scene-spec.js';
import { AgTweaksPanel, registerTweaksPanelStarter } from './ag-tweaks-panel.js';

export {
  IOS_PRESETS,
  AgIosFrame,
  AgIosNavbar,
  AgIosTabbar,
  AgIosSheet,
  ANDROID_PRESETS,
  AgAndroidFrame,
  MINIPROGRAM_PRESETS,
  AgMiniprogramFrame,
  WEB_PRESETS,
  AgWebShell,
  WINDOW_PRESETS,
  AgWindowFrame,
  AgFlowCanvas,
  AgFlowCell,
  DECK_CANONICAL,
  AgDeckStage,
  DOC_PRESETS,
  AgDocPage,
  AgImageSlot,
  MOTION_SPRING_PRESETS,
  evaluateMotionEasing,
  AgSprite,
  AgMotionStage,
  THREE_CAMERA_PRESETS,
  AgThreeStage,
  SCENE_KINDS,
  normalizeScene,
  sceneIssues,
  AgTweaksPanel,
};

export const STARTER_CATALOG = {
  'ag-ios-frame': {
    tag: 'ag-ios-frame',
    companions: ['ag-ios-navbar', 'ag-ios-tabbar', 'ag-ios-sheet'],
    category: 'mobile-ue',
    platforms: ['ios'],
    title: 'iOS Device Frame (Apple HIG / Liquid Glass)',
    presets: IOS_PRESETS,
    attributes: ['preset', 'device', 'data-surface-mode', 'time', 'orientation', 'posture', 'bezel', 'glass'],
    cssVars: ['--ag-safe-top', '--safe-top', '--inset-top', '--ag-safe-bottom', '--safe-bottom', '--inset-bottom', '--ag-margin-x', '--ag-touch-min'],
    methods: ['getExclusionRects()'],
    snippet: '<ag-ios-frame preset="iphone-16" data-surface-mode="light"><ag-ios-navbar title="Home" variant="large"></ag-ios-navbar></ag-ios-frame>',
  },
  'ag-android-frame': {
    tag: 'ag-android-frame',
    category: 'mobile-ue',
    platforms: ['android'],
    title: 'Android M3 Edge-to-Edge Frame',
    presets: ANDROID_PRESETS,
    attributes: ['preset', 'device', 'orientation', 'nav-mode', 'data-surface-mode', 'time', 'predictive-back', 'bezel'],
    cssVars: ['--ag-safe-top', '--safe-top', '--inset-top', '--ag-safe-bottom', '--safe-bottom', '--inset-bottom', '--ag-edge-gesture', '--ag-touch-min'],
    methods: ['getExclusionRects()'],
    snippet: '<ag-android-frame preset="compact" nav-mode="gesture" data-surface-mode="light"></ag-android-frame>',
  },
  'ag-miniprogram-frame': {
    tag: 'ag-miniprogram-frame',
    category: 'mobile-ue',
    platforms: ['miniprogram'],
    title: 'WeChat / Alipay MiniProgram Frame (87×32 Capsule Guard)',
    presets: MINIPROGRAM_PRESETS,
    attributes: ['preset', 'title', 'nav-style', 'show-back', 'data-surface-mode', 'time', 'bezel'],
    cssVars: ['--ag-safe-top', '--safe-top', '--inset-top', '--ag-safe-bottom', '--ag-capsule-w', '--ag-capsule-h', '--ag-capsule-right', '--rpx'],
    methods: ['getExclusionRects()'],
    snippet: '<ag-miniprogram-frame preset="wechat-375" title="Store"></ag-miniprogram-frame>',
  },
  'ag-web-shell': {
    tag: 'ag-web-shell',
    category: 'web',
    platforms: ['web'],
    title: 'Responsive Web Breakpoint & @container Shell',
    presets: WEB_PRESETS,
    attributes: ['preset', 'width', 'height', 'show-toolbar', 'show-grid', 'data-surface-mode'],
    cssVars: ['--ag-grid-cols', '--ag-grid-margin', '--ag-grid-gutter', '--ag-measure-prose'],
    methods: ['setBreakpoint(key)', 'getExclusionRects()'],
    snippet: '<ag-web-shell preset="desktop" show-toolbar="true"></ag-web-shell>',
  },
  'ag-window-frame': {
    tag: 'ag-window-frame',
    category: 'web',
    platforms: ['web', 'macos'],
    title: 'Desktop macOS / Browser Window Chrome',
    presets: WINDOW_PRESETS,
    attributes: ['variant', 'title', 'tab-title', 'url', 'width', 'height', 'data-surface-mode'],
    cssVars: ['--ag-safe-top', '--safe-top', '--inset-top'],
    methods: ['getExclusionRects()'],
    snippet: '<ag-window-frame variant="browser" tab-title="Dashboard" url="app.example.com/dashboard"></ag-window-frame>',
  },
  'ag-flow-canvas': {
    tag: 'ag-flow-canvas',
    companions: ['ag-flow-cell'],
    category: 'layout',
    platforms: ['ios', 'android', 'miniprogram', 'web'],
    title: 'Multi-Option Comparison & Wireframe Grid',
    attributes: ['columns', 'gap', 'title', 'subtitle', 'data-surface-mode'],
    events: ['ag-option-select'],
    snippet: '<ag-flow-canvas columns="3" title="Navigation Options"><ag-flow-cell label="Option A" recommended="true"></ag-flow-cell></ag-flow-canvas>',
  },
  'ag-deck-stage': {
    tag: 'ag-deck-stage',
    category: 'deck-doc',
    platforms: ['web'],
    title: 'Canonical 1280×720 Slide Deck Stage',
    presets: { canonical: DECK_CANONICAL },
    attributes: ['slide', 'show-hud', 'data-surface-mode'],
    methods: ['goTo(index)', 'next()', 'prev()', 'toggleGrid()', 'toggleNotes()', 'getSlideCount()', 'getCurrentIndex()'],
    events: ['ag-slide-change'],
    snippet: '<ag-deck-stage><section data-slide><h1>Title</h1><aside data-notes>Notes</aside></section></ag-deck-stage>',
  },
  'ag-doc-page': {
    tag: 'ag-doc-page',
    category: 'deck-doc',
    platforms: ['web'],
    title: 'Print-Ready Document Page (A4 / Letter / One-Pager / Flier)',
    presets: DOC_PRESETS,
    attributes: ['size', 'orientation', 'margin', 'header', 'footer', 'page-number', 'data-surface-mode'],
    snippet: '<ag-doc-page size="a4" header="Product Brief" footer="Acme Design" page-number="1 / 2"></ag-doc-page>',
  },
  'ag-image-slot': {
    tag: 'ag-image-slot',
    category: 'media',
    platforms: ['ios', 'android', 'miniprogram', 'web'],
    title: 'Aspect-Ratio Media Frame & Alt-Text Guard',
    attributes: ['src', 'alt', 'ratio', 'focal', 'fit', 'radius', 'caption', 'label', 'decorative', 'data-surface-mode'],
    methods: ['checkAltGuard()'],
    snippet: '<ag-image-slot ratio="16 / 9" alt="Product hero shot" label="Hero Visual"></ag-image-slot>',
  },
  'ag-motion-stage': {
    tag: 'ag-motion-stage',
    companions: ['ag-sprite'],
    category: 'motion-3d',
    platforms: ['ios', 'android', 'web'],
    title: 'Deterministic Motion Timeline & Spring Sprite Stage',
    presets: MOTION_SPRING_PRESETS,
    attributes: ['duration', 'fps', 'width', 'height', 'loop', 'autoplay', 'show-controls', 'data-surface-mode'],
    methods: ['play()', 'pause()', 'seek(ms)', 'seekFrame(frame)', 'getState()'],
    events: ['ag-motion-seek'],
    snippet: '<ag-motion-stage duration="2400" fps="60"><ag-sprite start="0" end="800" easing="spring-smooth" from-y="24" to-y="0" from-opacity="0" to-opacity="1"></ag-sprite></ag-motion-stage>',
  },
  'ag-three-stage': {
    tag: 'ag-three-stage',
    category: 'motion-3d',
    platforms: ['web'],
    title: 'Declarative 3D Stage (Plane 2 Scissored WebGL Host + Orbit HUD)',
    presets: THREE_CAMERA_PRESETS,
    attributes: ['scene-src', 'poster', 'width', 'height', 'camera-preset', 'lighting', 'auto-rotate', 'data-surface-mode'],
    methods: ['getSceneDescriptor()', 'setExternalRendererAttached(bool)'],
    events: ['ag-three-orbit'],
    snippet: '<ag-three-stage scene-src=".design/boards/product.scene.json" camera-preset="hero"></ag-three-stage>',
  },
  'ag-tweaks-panel': {
    tag: 'ag-tweaks-panel',
    category: 'controls',
    platforms: ['ios', 'android', 'miniprogram', 'web'],
    title: 'Zero-Token Floating Tweaks Control Drawer (@layer tweaks)',
    attributes: ['title', 'open', 'target-selector', 'data-surface-mode'],
    methods: ['setControls(list)', 'getValues()', 'reset()'],
    events: ['ag-tweak-change', 'ag-tweak-commit', 'ag-tweak-reset'],
    snippet: '<ag-tweaks-panel title="Theme Tweaks"></ag-tweaks-panel>',
  },
};

export function getStarterSpec(tag) {
  return STARTER_CATALOG[tag] || null;
}

export function registerAllStarters() {
  registerIosStarters();
  registerAndroidStarter();
  registerMiniprogramStarter();
  registerWebShellStarter();
  registerWindowFrameStarter();
  registerFlowCanvasStarter();
  registerDeckStageStarter();
  registerDocPageStarter();
  registerImageSlotStarter();
  registerMotionStarters();
  registerThreeStageStarter();
  registerTweaksPanelStarter();
}

registerAllStarters();
