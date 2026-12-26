import { getAllResumeSkills } from '../shared/storage';
import { resolveTheme, subscribeSystemTheme } from '../shared/theme';
import type {
  AIAnalysisResult,
  ExtensionSettings,
  JobContext,
  MatchAnalysisResult,
  ResumeProfile,
  SavedResumeProfile,
  SkillMatchItem,
} from '../shared/types';

export const OVERLAY_HOST_ID = 'cvmatch-overlay-host';

export interface OverlayRenderState {
  job: JobContext | null;
  match: MatchAnalysisResult | null;
  resume: ResumeProfile;
  resumes?: SavedResumeProfile[];
  activeResumeId?: string | null;
  settings: ExtensionSettings;
  highlightsActive: boolean;
  aiAnalysis?: AIAnalysisResult | null;
  aiLoading?: boolean;
  aiError?: string | null;
  notice?: string | null;
}

export interface OverlayCallbacks {
  onToggleHighlights: (enabled: boolean) => void;
  onRunAIAnalysis: () => void;
  onOpenSettings: () => void;
  onClose?: () => void;
  onCycleTheme?: () => void;
  onSelectAgent?: (agentId: string) => void;
  onSelectResume?: (resumeId: string) => void;
}

interface OverlayInternalState {
  host: HTMLElement;
  shadow: ShadowRoot;
  container: HTMLElement;
  isCollapsed: boolean;
  openDropdownId: 'resume' | 'agent' | null;
  showAllMatched: boolean;
  showAllMissing: boolean;
  position: { left: number; top: number } | null;
  lastRenderState: OverlayRenderState | null;
  callbacks: OverlayCallbacks | null;
  cleanupActiveDrag: (() => void) | null;
  cleanupDropdownListeners: (() => void) | null;
  onWindowResize: () => void;
  unsubscribeSystemTheme: () => void;
}

let internalState: OverlayInternalState | null = null;
let enforceTrustedEvents = true;

/**
 * Test-only hook to allow synthetic untrusted DOM events in unit tests.
 */
export function setEnforceTrustedEventsForTesting(enforce: boolean): void {
  enforceTrustedEvents = enforce;
}

function isTrustedUserEvent(event: Event): boolean {
  return !enforceTrustedEvents || event.isTrusted;
}

const OVERLAY_STYLES = `
:host {
  all: initial;
  position: fixed;
  bottom: 20px;
  right: 20px;
  z-index: 2147483640;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Inter, Arial, sans-serif;
  font-size: 13px;
  line-height: 1.45;
  -webkit-font-smoothing: antialiased;
}

*, *::before, *::after {
  box-sizing: border-box;
}

.cvm-root,
.cvm-card,
.cvm-pill-collapsed,
.cvm-btn,
.cvm-icon-btn,
.cvm-link-btn {
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Inter, Arial, sans-serif;
}

.cvm-root[data-theme="dark"] {
  --cvm-accent: #f97316;
  --cvm-accent-hover: #fb923c;
  --cvm-card-bg: #0f172a;
  --cvm-card-border: none;
  --cvm-card-shadow: 0 18px 44px rgba(2, 6, 23, 0.58), 0 2px 10px rgba(2, 6, 23, 0.35);
  --cvm-header-bg: #020617;
  --cvm-header-border: none;
  --cvm-text: #f1f5f9;
  --cvm-text-secondary: #cbd5e1;
  --cvm-text-muted: #94a3b8;
  --cvm-surface: #1e293b;
  --cvm-surface-border: #334155;
  --cvm-ring-track: #334155;
  --cvm-switch-off: #475569;
  --cvm-pill-miss-bg: rgba(244, 63, 94, 0.16);
  --cvm-pill-miss-text: #fda4af;
  --cvm-pill-hit-bg: rgba(16, 185, 129, 0.16);
  --cvm-pill-hit-text: #6ee7b7;
  --cvm-ai-bg: #111827;
  --cvm-ai-badge-bg: rgba(148, 163, 184, 0.16);
  --cvm-ai-badge-text: #e2e8f0;
  --cvm-link: var(--cvm-accent);
  --cvm-btn-sec-bg: #1e293b;
  --cvm-btn-sec-hover: #334155;
  --cvm-btn-sec-text: #f1f5f9;
  --cvm-err-bg: rgba(244, 63, 94, 0.14);
  --cvm-err-text: #fecdd3;
  --cvm-notice-bg: rgba(148, 163, 184, 0.14);
  --cvm-notice-text: #cbd5e1;
  --cvm-scroll-thumb: rgba(148, 163, 184, 0.35);
  --cvm-scroll-track: transparent;
  --cvm-dropdown-hover: rgba(255, 255, 255, 0.06);
  --cvm-dropdown-menu-bg: #162033;
  --cvm-dropdown-menu-border: #334155;
  --cvm-dropdown-menu-shadow: 0 14px 32px rgba(2, 6, 23, 0.62);
  --cvm-dropdown-opt-hover: rgba(255, 255, 255, 0.08);
  --cvm-dropdown-opt-active-bg: rgba(249, 115, 22, 0.16);
  --cvm-dropdown-opt-active-text: #fed7aa;
  --cvm-collapsed-bg: #0f172a;
  --cvm-collapsed-text: #f8fafc;
  --cvm-collapsed-border: none;
  color-scheme: dark;
}

.cvm-root[data-theme="light"] {
  --cvm-accent: #ea580c;
  --cvm-accent-hover: #c2410c;
  --cvm-card-bg: #ffffff;
  --cvm-card-border: none;
  --cvm-card-shadow: 0 18px 44px rgba(15, 23, 42, 0.22), 0 2px 10px rgba(15, 23, 42, 0.1);
  --cvm-header-bg: linear-gradient(135deg, #0f172a 0%, #1e293b 100%);
  --cvm-header-border: none;
  --cvm-text: #0f172a;
  --cvm-text-secondary: #334155;
  --cvm-text-muted: #475569;
  --cvm-surface: #f1f5f9;
  --cvm-surface-border: #cbd5e1;
  --cvm-ring-track: #e2e8f0;
  --cvm-switch-off: #cbd5e1;
  --cvm-pill-miss-bg: #ffe4e6;
  --cvm-pill-miss-text: #be123c;
  --cvm-pill-hit-bg: #d1fae5;
  --cvm-pill-hit-text: #047857;
  --cvm-ai-bg: #f8fafc;
  --cvm-ai-badge-bg: #f1f5f9;
  --cvm-ai-badge-text: #334155;
  --cvm-link: var(--cvm-accent);
  --cvm-btn-sec-bg: #f1f5f9;
  --cvm-btn-sec-hover: #e2e8f0;
  --cvm-btn-sec-text: #0f172a;
  --cvm-err-bg: #ffe4e6;
  --cvm-err-text: #be123c;
  --cvm-notice-bg: #f1f5f9;
  --cvm-notice-text: #334155;
  --cvm-scroll-thumb: rgba(100, 116, 139, 0.35);
  --cvm-scroll-track: transparent;
  --cvm-dropdown-hover: rgba(15, 23, 42, 0.05);
  --cvm-dropdown-menu-bg: #ffffff;
  --cvm-dropdown-menu-border: #e2e8f0;
  --cvm-dropdown-menu-shadow: 0 12px 28px rgba(15, 23, 42, 0.16);
  --cvm-dropdown-opt-hover: #f1f5f9;
  --cvm-dropdown-opt-active-bg: #fff7ed;
  --cvm-dropdown-opt-active-text: #c2410c;
  --cvm-collapsed-bg: #0f172a;
  --cvm-collapsed-text: #f8fafc;
  --cvm-collapsed-border: none;
  color-scheme: light;
}

.cvm-card {
  width: 344px;
  max-width: calc(100vw - 24px);
  max-height: calc(100vh - 40px);
  display: flex;
  flex-direction: column;
  background: var(--cvm-card-bg);
  border: var(--cvm-card-border);
  border-radius: 16px;
  box-shadow: var(--cvm-card-shadow);
  overflow: hidden;
  color: var(--cvm-text);
}

.cvm-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 10px 14px;
  background: var(--cvm-header-bg);
  border-bottom: var(--cvm-header-border);
  color: #f8fafc;
  cursor: grab;
  user-select: none;
}

.cvm-header:active {
  cursor: grabbing;
}

.cvm-brand {
  display: flex;
  align-items: center;
  gap: 8px;
  font-weight: 700;
  font-size: 13px;
  letter-spacing: 0.01em;
}

.cvm-brand-logo {
  display: block;
  flex-shrink: 0;
}

.cvm-header-actions {
  display: flex;
  align-items: center;
  gap: 6px;
}

.cvm-icon-btn {
  appearance: none;
  border: none;
  background: rgba(255, 255, 255, 0.12);
  color: #f8fafc;
  width: 26px;
  height: 26px;
  padding: 0;
  border-radius: 8px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  line-height: 1;
  transition: background-color 140ms ease, transform 120ms ease;
}

.cvm-icon-svg {
  display: block;
  flex-shrink: 0;
}

.cvm-icon-btn:hover {
  background: rgba(255, 255, 255, 0.24);
}

.cvm-icon-btn:active {
  transform: scale(0.94);
}

.cvm-body {
  padding: 14px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 12px;
  scrollbar-width: thin;
  scrollbar-color: var(--cvm-scroll-thumb) var(--cvm-scroll-track);
}

.cvm-body::-webkit-scrollbar,
.cvm-pills::-webkit-scrollbar {
  width: 6px;
}

.cvm-body::-webkit-scrollbar-thumb,
.cvm-pills::-webkit-scrollbar-thumb {
  background: var(--cvm-scroll-thumb);
  border-radius: 999px;
}

.cvm-summary-row {
  display: flex;
  align-items: center;
  gap: 12px;
}

.cvm-ring-wrap {
  position: relative;
  width: 58px;
  height: 58px;
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: center;
}

.cvm-ring-svg {
  transform: rotate(-90deg);
}

.cvm-ring-label {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  font-weight: 800;
  font-size: 14px;
  color: var(--cvm-text);
}

.cvm-job-meta {
  min-width: 0;
  flex: 1;
}

.cvm-job-title {
  font-weight: 700;
  font-size: 14px;
  color: var(--cvm-text);
  margin: 0;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.cvm-job-company {
  font-size: 12px;
  color: var(--cvm-text-muted);
  margin: 2px 0 0 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.cvm-job-stats {
  font-size: 11px;
  color: var(--cvm-text-muted);
  margin: 4px 0 0 0;
  font-weight: 500;
}

.cvm-toggle-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 8px 10px;
  background: var(--cvm-surface);
  border: none;
  border-radius: 10px;
}

.cvm-toggle-label {
  font-size: 12px;
  font-weight: 600;
  color: var(--cvm-text-secondary);
  white-space: nowrap;
  flex-shrink: 0;
}

.cvm-agent-row {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 5px 6px 5px 10px;
  background: var(--cvm-surface);
  border: none;
  border-radius: 10px;
}

.cvm-agent-row.cvm-dropdown-open {
  z-index: 30;
}

.cvm-dropdown-trigger {
  appearance: none;
  flex: 1;
  min-width: 0;
  display: inline-flex;
  align-items: center;
  justify-content: flex-end;
  gap: 6px;
  padding: 5px 8px;
  border-radius: 7px;
  border: none;
  background: transparent;
  color: var(--cvm-text);
  font-family: inherit;
  font-size: 12px;
  font-weight: 600;
  line-height: 1.3;
  outline: none;
  cursor: pointer;
  text-align: right;
  transition: background-color 140ms ease;
}

.cvm-dropdown-trigger:hover,
.cvm-dropdown-trigger[aria-expanded="true"],
.cvm-dropdown-trigger:focus-visible {
  background: var(--cvm-dropdown-hover);
}

.cvm-dropdown-value {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.cvm-dropdown-chevron {
  display: block;
  flex-shrink: 0;
  color: var(--cvm-text-muted);
  transition: transform 150ms ease, color 150ms ease;
}

.cvm-dropdown-trigger[aria-expanded="true"] .cvm-dropdown-chevron {
  transform: rotate(180deg);
  color: var(--cvm-accent);
}

.cvm-dropdown-menu {
  position: absolute;
  left: 0;
  right: 0;
  top: calc(100% + 6px);
  z-index: 40;
  background: var(--cvm-dropdown-menu-bg);
  border: 1px solid var(--cvm-dropdown-menu-border);
  border-radius: 12px;
  box-shadow: var(--cvm-dropdown-menu-shadow);
  padding: 5px;
  max-height: 196px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 2px;
  scrollbar-width: thin;
  scrollbar-color: var(--cvm-scroll-thumb) var(--cvm-scroll-track);
}

.cvm-dropdown-menu.cvm-dropdown-menu-up {
  top: auto;
  bottom: calc(100% + 6px);
}

.cvm-dropdown-menu::-webkit-scrollbar {
  width: 5px;
}

.cvm-dropdown-menu::-webkit-scrollbar-thumb {
  background: var(--cvm-scroll-thumb);
  border-radius: 999px;
}

.cvm-dropdown-option {
  appearance: none;
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 7px 10px;
  border: none;
  border-radius: 8px;
  background: transparent;
  color: var(--cvm-text-secondary);
  font-family: inherit;
  font-size: 12px;
  font-weight: 500;
  line-height: 1.35;
  text-align: left;
  cursor: pointer;
  transition: background-color 120ms ease, color 120ms ease;
}

.cvm-dropdown-option:hover,
.cvm-dropdown-option:focus-visible {
  background: var(--cvm-dropdown-opt-hover);
  color: var(--cvm-text);
  outline: none;
}

.cvm-dropdown-option[aria-selected="true"] {
  background: var(--cvm-dropdown-opt-active-bg);
  color: var(--cvm-dropdown-opt-active-text);
  font-weight: 600;
}

.cvm-dropdown-opt-label {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.cvm-dropdown-check {
  display: block;
  flex-shrink: 0;
  color: var(--cvm-accent);
}

.cvm-switch {
  position: relative;
  display: inline-block;
  width: 38px;
  height: 22px;
  flex-shrink: 0;
  cursor: pointer;
}

.cvm-switch input {
  opacity: 0;
  width: 0;
  height: 0;
  margin: 0;
}

.cvm-slider {
  position: absolute;
  inset: 0;
  background-color: var(--cvm-switch-off);
  border-radius: 999px;
  cursor: pointer;
  transition: background-color 150ms ease;
}

.cvm-slider::before {
  content: "";
  position: absolute;
  height: 16px;
  width: 16px;
  left: 3px;
  bottom: 3px;
  background-color: #ffffff;
  border-radius: 50%;
  box-shadow: 0 1px 3px rgba(15, 23, 42, 0.25);
  transition: transform 150ms ease;
}

.cvm-switch input:checked + .cvm-slider {
  background-color: var(--cvm-accent);
}

.cvm-switch input:checked + .cvm-slider::before {
  transform: translateX(16px);
}

.cvm-section {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.cvm-section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 11px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: var(--cvm-text-muted);
}

.cvm-pills {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
  max-height: 106px;
  overflow-y: auto;
  padding-right: 2px;
  scrollbar-width: thin;
  scrollbar-color: var(--cvm-scroll-thumb) var(--cvm-scroll-track);
}

.cvm-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 3px 8px;
  border-radius: 999px;
  font-size: 11.5px;
  font-weight: 600;
  line-height: 1.3;
}

.cvm-pill-missing {
  background: var(--cvm-pill-miss-bg);
  color: var(--cvm-pill-miss-text);
  border: none;
}

.cvm-pill-matched {
  background: var(--cvm-pill-hit-bg);
  color: var(--cvm-pill-hit-text);
  border: none;
}

.cvm-pill-pref {
  font-weight: 500;
  font-size: 10px;
  opacity: 0.85;
}

.cvm-link-btn {
  appearance: none;
  border: none;
  background: transparent;
  padding: 0;
  color: var(--cvm-link);
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
}

.cvm-link-btn:hover {
  text-decoration: underline;
}

.cvm-empty-good {
  font-size: 12px;
  color: var(--cvm-pill-hit-text);
  background: var(--cvm-pill-hit-bg);
  border: none;
  padding: 7px 10px;
  border-radius: 8px;
  font-weight: 500;
}

.cvm-muted-note {
  font-size: 12px;
  color: var(--cvm-text-muted);
  margin: 0;
}

.cvm-ai-box {
  background: var(--cvm-ai-bg);
  border: none;
  border-radius: 10px;
  padding: 10px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.cvm-ai-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 12px;
  font-weight: 700;
  color: var(--cvm-text);
}

.cvm-ai-badge {
  font-size: 11px;
  font-weight: 700;
  padding: 2px 7px;
  border-radius: 999px;
  background: var(--cvm-ai-badge-bg);
  color: var(--cvm-ai-badge-text);
}

.cvm-ai-summary {
  margin: 0;
  font-size: 12px;
  color: var(--cvm-text-secondary);
}

.cvm-ai-list {
  margin: 0;
  padding-left: 16px;
  font-size: 11.5px;
  color: var(--cvm-text-secondary);
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.cvm-error-box {
  background: var(--cvm-err-bg);
  border: none;
  color: var(--cvm-err-text);
  border-radius: 8px;
  padding: 8px 10px;
  font-size: 12px;
  line-height: 1.45;
  min-width: 0;
  overflow-wrap: anywhere;
  word-break: break-word;
}

.cvm-notice-box {
  background: var(--cvm-notice-bg);
  border: none;
  color: var(--cvm-notice-text);
  border-radius: 8px;
  padding: 7px 10px;
  font-size: 11.5px;
  line-height: 1.45;
  min-width: 0;
  overflow-wrap: anywhere;
  word-break: break-word;
}

.cvm-setup-box {
  background: var(--cvm-surface);
  border: 1px dashed var(--cvm-surface-border);
  border-radius: 12px;
  padding: 12px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.cvm-setup-title {
  margin: 0;
  font-size: 13.5px;
  font-weight: 700;
  color: var(--cvm-text);
}

.cvm-setup-desc {
  margin: 0;
  font-size: 12px;
  color: var(--cvm-text-muted);
}

.cvm-actions {
  display: flex;
  gap: 8px;
  padding-top: 2px;
}

.cvm-btn {
  appearance: none;
  flex: 1;
  border: none;
  border-radius: 10px;
  padding: 8px 10px;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  transition: background-color 140ms ease, transform 120ms ease, opacity 140ms ease;
}

.cvm-btn:active:not(:disabled) {
  transform: scale(0.97);
}

.cvm-btn:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}

.cvm-btn-primary {
  background: var(--cvm-accent);
  color: #ffffff;
  border: none;
}

.cvm-btn-primary:hover:not(:disabled) {
  background: var(--cvm-accent-hover);
}

.cvm-btn-secondary {
  background: var(--cvm-btn-sec-bg);
  color: var(--cvm-btn-sec-text);
  border: none;
}

.cvm-btn-secondary:hover:not(:disabled) {
  background: var(--cvm-btn-sec-hover);
}

.cvm-pill-collapsed {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 7px 7px 7px 13px;
  background: var(--cvm-collapsed-bg);
  color: var(--cvm-collapsed-text);
  border: var(--cvm-collapsed-border);
  border-radius: 999px;
  box-shadow: 0 10px 28px rgba(15, 23, 42, 0.32);
  cursor: grab;
  user-select: none;
  font-weight: 700;
  font-size: 12.5px;
  line-height: 1;
}

.cvm-pill-collapsed:active {
  cursor: grabbing;
}

.cvm-pill-score-dot {
  width: 10px;
  height: 10px;
  border-radius: 999px;
  flex-shrink: 0;
}

.cvm-pill-actions {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.cvm-pill-expand,
.cvm-pill-close {
  appearance: none;
  border: none;
  background: rgba(255, 255, 255, 0.14);
  color: #f8fafc;
  border-radius: 999px;
  width: 22px;
  height: 22px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  line-height: 1;
  padding: 0;
  transition: background-color 140ms ease;
}

.cvm-pill-expand:hover,
.cvm-pill-close:hover {
  background: rgba(255, 255, 255, 0.26);
}
`;

function getScoreColor(score: number): string {
  if (score >= 75) return '#10b981';
  if (score >= 45) return '#f59e0b';
  return '#f43f5e';
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function createScoreRing(score: number): HTMLElement {
  const wrap = el('div', 'cvm-ring-wrap');
  const clamped = Math.max(0, Math.min(100, Math.round(score)));
  const radius = 23;
  const circumference = 2 * Math.PI * radius;
  const offset = circumference - (clamped / 100) * circumference;
  const color = getScoreColor(clamped);

  const svgNs = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(svgNs, 'svg');
  svg.setAttribute('width', '58');
  svg.setAttribute('height', '58');
  svg.setAttribute('viewBox', '0 0 58 58');
  svg.setAttribute('class', 'cvm-ring-svg');

  const bgCircle = document.createElementNS(svgNs, 'circle');
  bgCircle.setAttribute('cx', '29');
  bgCircle.setAttribute('cy', '29');
  bgCircle.setAttribute('r', String(radius));
  bgCircle.setAttribute('fill', 'none');
  bgCircle.setAttribute('stroke', 'var(--cvm-ring-track)');
  bgCircle.setAttribute('stroke-width', '5.5');

  const fgCircle = document.createElementNS(svgNs, 'circle');
  fgCircle.setAttribute('cx', '29');
  fgCircle.setAttribute('cy', '29');
  fgCircle.setAttribute('r', String(radius));
  fgCircle.setAttribute('fill', 'none');
  fgCircle.setAttribute('stroke', color);
  fgCircle.setAttribute('stroke-width', '5.5');
  fgCircle.setAttribute('stroke-linecap', 'round');
  fgCircle.setAttribute('stroke-dasharray', String(circumference));
  fgCircle.setAttribute('stroke-dashoffset', String(offset));

  svg.appendChild(bgCircle);
  svg.appendChild(fgCircle);

  const label = el('div', 'cvm-ring-label', `${clamped}%`);
  wrap.appendChild(svg);
  wrap.appendChild(label);
  return wrap;
}

function createSkillPills(
  items: SkillMatchItem[],
  variant: 'matched' | 'missing',
  showAll: boolean,
  onToggleShowAll: () => void
): HTMLElement {
  const section = el('div', 'cvm-section');
  const head = el('div', 'cvm-section-head');
  const titleText =
    variant === 'missing'
      ? `Missing Skills (${items.length})`
      : `Matched Skills (${items.length})`;
  head.appendChild(el('span', undefined, titleText));

  const limit = 10;
  if (items.length > limit) {
    const moreBtn = el(
      'button',
      'cvm-link-btn',
      showAll ? 'Show less' : `+${items.length - limit} more`
    );
    moreBtn.type = 'button';
    moreBtn.addEventListener('click', (e) => {
      if (!isTrustedUserEvent(e)) return;
      onToggleShowAll();
    });
    head.appendChild(moreBtn);
  }
  section.appendChild(head);

  if (items.length === 0) {
    if (variant === 'missing') {
      section.appendChild(el('div', 'cvm-empty-good', 'No skill gaps detected in this job!'));
    } else {
      section.appendChild(el('p', 'cvm-muted-note', 'No overlapping CV skills detected yet.'));
    }
    return section;
  }

  const pillsWrap = el('div', 'cvm-pills');
  const visible = showAll ? items : items.slice(0, limit);

  for (const item of visible) {
    const pill = el(
      'span',
      `cvm-pill ${variant === 'missing' ? 'cvm-pill-missing' : 'cvm-pill-matched'}`,
      item.name
    );
    if (item.isPreferredOnly) {
      pill.appendChild(el('span', 'cvm-pill-pref', '(bonus)'));
    }
    pillsWrap.appendChild(pill);
  }

  section.appendChild(pillsWrap);
  return section;
}

function applyHostPosition(state: OverlayInternalState): void {
  const { host, position } = state;
  if (!position) {
    host.style.left = '';
    host.style.top = '';
    host.style.right = '20px';
    host.style.bottom = '20px';
    return;
  }

  host.style.right = 'auto';
  host.style.bottom = 'auto';
  host.style.left = `${position.left}px`;
  host.style.top = `${position.top}px`;
}

function clampHostPosition(state: OverlayInternalState): void {
  if (!state.position || !document.contains(state.host)) return;
  const rect = state.host.getBoundingClientRect();
  if (rect.width === 0 && rect.height === 0) return;

  const maxLeft = Math.max(8, window.innerWidth - rect.width - 8);
  const maxTop = Math.max(8, window.innerHeight - rect.height - 8);
  const clampedLeft = Math.min(maxLeft, Math.max(8, state.position.left));
  const clampedTop = Math.min(maxTop, Math.max(8, state.position.top));

  if (clampedLeft !== state.position.left || clampedTop !== state.position.top) {
    state.position = { left: clampedLeft, top: clampedTop };
    applyHostPosition(state);
  }
}

function attachDragBehavior(
  handle: HTMLElement,
  state: OverlayInternalState,
  onClickWithoutDrag?: () => void
): void {
  let startX = 0;
  let startY = 0;
  let originLeft = 0;
  let originTop = 0;
  let dragging = false;
  let moved = false;

  const detachWindowListeners = () => {
    dragging = false;
    window.removeEventListener('pointermove', onPointerMove);
    window.removeEventListener('pointerup', onPointerUp);
    window.removeEventListener('pointercancel', onPointerCancel);
    if (state.cleanupActiveDrag === detachWindowListeners) {
      state.cleanupActiveDrag = null;
    }
  };

  const onPointerMove = (e: PointerEvent) => {
    if (!isTrustedUserEvent(e) || !dragging) return;
    const dx = e.clientX - startX;
    const dy = e.clientY - startY;
    if (!moved && Math.hypot(dx, dy) > 4) {
      moved = true;
    }
    if (!moved) return;

    const rect = state.host.getBoundingClientRect();
    const maxLeft = Math.max(8, window.innerWidth - rect.width - 8);
    const maxTop = Math.max(8, window.innerHeight - rect.height - 8);
    const nextLeft = Math.min(maxLeft, Math.max(8, originLeft + dx));
    const nextTop = Math.min(maxTop, Math.max(8, originTop + dy));

    state.position = { left: nextLeft, top: nextTop };
    applyHostPosition(state);
  };

  const onPointerUp = (e: PointerEvent) => {
    if (!isTrustedUserEvent(e) || !dragging) return;
    const shouldClick = !moved && Boolean(onClickWithoutDrag);
    detachWindowListeners();
    if (shouldClick && onClickWithoutDrag) {
      onClickWithoutDrag();
    }
  };

  const onPointerCancel = (e: PointerEvent) => {
    if (!isTrustedUserEvent(e) || !dragging) return;
    detachWindowListeners();
  };

  handle.addEventListener('pointerdown', (e: PointerEvent) => {
    if (!isTrustedUserEvent(e) || e.button !== 0) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest('button, input, label')) {
      return;
    }

    state.cleanupActiveDrag?.();

    const rect = state.host.getBoundingClientRect();
    startX = e.clientX;
    startY = e.clientY;
    originLeft = rect.left;
    originTop = rect.top;
    dragging = true;
    moved = false;

    state.cleanupActiveDrag = detachWindowListeners;
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerCancel);
  });
}

function ensureOverlayState(): OverlayInternalState {
  if (internalState && document.contains(internalState.host)) {
    return internalState;
  }

  const existingHost = document.getElementById(OVERLAY_HOST_ID);
  if (existingHost) {
    existingHost.remove();
  }

  const host = document.createElement('div');
  host.id = OVERLAY_HOST_ID;
  host.style.position = 'fixed';
  host.style.bottom = '20px';
  host.style.right = '20px';
  host.style.zIndex = '2147483640';

  const shadow = host.attachShadow({ mode: 'closed' });
  const style = document.createElement('style');
  style.textContent = OVERLAY_STYLES;

  const container = document.createElement('div');
  container.className = 'cvm-root';
  container.addEventListener('keydown', (e: KeyboardEvent) => {
    if (!isTrustedUserEvent(e)) return;
    if (e.key !== 'Escape' || e.defaultPrevented) return;
    if (internalState?.openDropdownId) {
      const closedId = internalState.openDropdownId;
      e.stopPropagation();
      internalState.openDropdownId = null;
      rerenderCurrent();
      internalState.container
        .querySelector<HTMLButtonElement>(
          `button.cvm-dropdown-trigger[data-dropdown-id="${closedId}"]`,
        )
        ?.focus();
      return;
    }
    e.stopPropagation();
    closeOverlay(internalState?.callbacks ?? null);
  });
  shadow.appendChild(style);
  shadow.appendChild(container);

  // Mount on documentElement so document.body fallback extraction never sees the overlay host
  const mountTarget = document.documentElement ?? document.body;
  mountTarget.appendChild(host);

  const onWindowResize = () => {
    if (internalState) {
      clampHostPosition(internalState);
    }
  };
  window.addEventListener('resize', onWindowResize);

  const unsubscribeSystemTheme = subscribeSystemTheme(() => {
    if (internalState?.lastRenderState?.settings.theme === 'system') {
      rerenderCurrent();
    }
  });

  internalState = {
    host,
    shadow,
    container,
    isCollapsed: false,
    openDropdownId: null,
    showAllMatched: false,
    showAllMissing: false,
    position: null,
    lastRenderState: null,
    callbacks: null,
    cleanupActiveDrag: null,
    cleanupDropdownListeners: null,
    onWindowResize,
    unsubscribeSystemTheme,
  };

  return internalState;
}

type IconKind = 'sun' | 'moon' | 'minus' | 'close' | 'chevron-up' | 'chevron-down' | 'check';

function createControlIconSvg(kind: IconKind, size = 14): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('class', 'cvm-icon-svg');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', size <= 12 ? '2.4' : '2.1');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');

  if (kind === 'sun') {
    const core = document.createElementNS(ns, 'circle');
    core.setAttribute('cx', '12');
    core.setAttribute('cy', '12');
    core.setAttribute('r', '4');
    svg.appendChild(core);
    for (const d of [
      'M12 2v2',
      'M12 20v2',
      'm4.93 4.93 1.41 1.41',
      'm17.66 17.66 1.41 1.41',
      'M2 12h2',
      'M20 12h2',
      'm6.34 17.66-1.41 1.41',
      'm19.07 4.93-1.41 1.41',
    ]) {
      const path = document.createElementNS(ns, 'path');
      path.setAttribute('d', d);
      svg.appendChild(path);
    }
    return svg;
  }

  const paths: Record<Exclude<IconKind, 'sun'>, string[]> = {
    moon: ['M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z'],
    minus: ['M5 12h14'],
    close: ['M18 6 6 18', 'm6 6 12 12'],
    'chevron-up': ['m18 15-6-6-6 6'],
    'chevron-down': ['m6 9 6 6 6-6'],
    check: ['M20 6 9 17l-5-5'],
  };

  for (const d of paths[kind]) {
    const path = document.createElementNS(ns, 'path');
    path.setAttribute('d', d);
    svg.appendChild(path);
  }
  return svg;
}

function closeOverlay(callbacks: OverlayCallbacks | null): void {
  if (callbacks?.onClose) {
    callbacks.onClose();
    return;
  }
  hideOverlay();
}

interface CustomDropdownOption {
  value: string;
  label: string;
}

interface CustomDropdownConfig {
  id: 'resume' | 'agent';
  label: string;
  ariaLabel: string;
  placement: 'down' | 'up';
  options: CustomDropdownOption[];
  selectedValue: string;
  onSelect: (value: string) => void;
}

function createCustomDropdown(
  state: OverlayInternalState,
  config: CustomDropdownConfig
): HTMLElement {
  const isOpen = state.openDropdownId === config.id;
  const row = el('div', isOpen ? 'cvm-agent-row cvm-dropdown-open' : 'cvm-agent-row');
  row.appendChild(el('span', 'cvm-toggle-label', config.label));

  const selectedOption =
    config.options.find((opt) => opt.value === config.selectedValue) ?? config.options[0];

  const trigger = el('button', 'cvm-dropdown-trigger');
  trigger.type = 'button';
  trigger.dataset.dropdownId = config.id;
  trigger.setAttribute('aria-label', config.ariaLabel);
  trigger.setAttribute('aria-haspopup', 'listbox');
  trigger.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
  trigger.title = selectedOption?.label ?? '';

  const valueSpan = el('span', 'cvm-dropdown-value', selectedOption?.label ?? '');
  const chevron = createControlIconSvg('chevron-down', 13);
  chevron.classList.add('cvm-dropdown-chevron');

  trigger.appendChild(valueSpan);
  trigger.appendChild(chevron);

  trigger.addEventListener('click', (e) => {
    if (!isTrustedUserEvent(e)) return;
    e.stopPropagation();
    state.openDropdownId = isOpen ? null : config.id;
    rerenderCurrent();
  });

  trigger.addEventListener('keydown', (e) => {
    if (!isTrustedUserEvent(e)) return;
    if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && !isOpen) {
      e.preventDefault();
      state.openDropdownId = config.id;
      rerenderCurrent();
      const firstOption = state.container.querySelector<HTMLButtonElement>(
        '.cvm-dropdown-menu button[role="option"]',
      );
      firstOption?.focus();
    }
  });

  row.appendChild(trigger);

  if (isOpen) {
    const menu = el(
      'div',
      config.placement === 'up' ? 'cvm-dropdown-menu cvm-dropdown-menu-up' : 'cvm-dropdown-menu'
    );
    menu.setAttribute('role', 'listbox');
    menu.setAttribute('aria-label', config.ariaLabel);

    const optionButtons: HTMLButtonElement[] = [];

    for (const opt of config.options) {
      const isSelected = opt.value === selectedOption?.value;
      const optBtn = el('button', 'cvm-dropdown-option');
      optBtn.type = 'button';
      optBtn.setAttribute('role', 'option');
      optBtn.setAttribute('aria-selected', isSelected ? 'true' : 'false');
      optBtn.dataset.value = opt.value;
      optBtn.title = opt.label;

      const optLabel = el('span', 'cvm-dropdown-opt-label', opt.label);
      optBtn.appendChild(optLabel);

      if (isSelected) {
        const check = createControlIconSvg('check', 13);
        check.classList.add('cvm-dropdown-check');
        optBtn.appendChild(check);
      }

      optBtn.addEventListener('click', (e) => {
        if (!isTrustedUserEvent(e)) return;
        e.stopPropagation();
        state.openDropdownId = null;
        rerenderCurrent();
        config.onSelect(opt.value);
      });

      optionButtons.push(optBtn);
      menu.appendChild(optBtn);
    }

    menu.addEventListener('keydown', (e: KeyboardEvent) => {
      if (!isTrustedUserEvent(e)) return;
      const currentIdx = optionButtons.findIndex((btn) => btn === state.shadow.activeElement);
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        const nextIdx = currentIdx < 0 ? 0 : (currentIdx + 1) % optionButtons.length;
        optionButtons[nextIdx]?.focus();
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        const prevIdx =
          currentIdx <= 0 ? optionButtons.length - 1 : currentIdx - 1;
        optionButtons[prevIdx]?.focus();
      } else if (e.key === 'Home') {
        e.preventDefault();
        optionButtons[0]?.focus();
      } else if (e.key === 'End') {
        e.preventDefault();
        optionButtons[optionButtons.length - 1]?.focus();
      }
    });

    row.appendChild(menu);

    const onDocPointerDown = (event: PointerEvent) => {
      if (!isTrustedUserEvent(event)) return;
      const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
      if (!path.includes(row)) {
        state.openDropdownId = null;
        rerenderCurrent();
      }
    };
    document.addEventListener('pointerdown', onDocPointerDown);
    state.cleanupDropdownListeners = () => {
      document.removeEventListener('pointerdown', onDocPointerDown);
    };
  }

  return row;
}

function renderCollapsedPill(
  state: OverlayInternalState,
  renderState: OverlayRenderState,
  callbacks: OverlayCallbacks
): HTMLElement {
  const hasResume = getAllResumeSkills(renderState.resume).length > 0;
  const pill = el('div', 'cvm-pill-collapsed');

  const dot = el('span', 'cvm-pill-score-dot');
  let labelText = 'CVMatch · Set up CV';

  if (hasResume && renderState.match) {
    const score = Math.round(renderState.match.score);
    const gaps = renderState.match.missingSkills.length;
    dot.style.backgroundColor = getScoreColor(score);
    labelText = `${score}% Match · ${gaps} ${gaps === 1 ? 'gap' : 'gaps'}`;
  } else {
    dot.style.backgroundColor = '#f97316';
  }

  const expandBtn = el('button', 'cvm-pill-expand');
  expandBtn.type = 'button';
  expandBtn.title = 'Expand CVMatch panel';
  expandBtn.setAttribute('aria-label', 'Expand CVMatch panel');
  expandBtn.appendChild(createControlIconSvg('chevron-up', 12));
  expandBtn.addEventListener('click', (e) => {
    if (!isTrustedUserEvent(e)) return;
    e.stopPropagation();
    state.isCollapsed = false;
    rerenderCurrent();
  });

  const closeBtn = el('button', 'cvm-pill-close');
  closeBtn.type = 'button';
  closeBtn.title = 'Close CVMatch';
  closeBtn.setAttribute('aria-label', 'Close CVMatch');
  closeBtn.appendChild(createControlIconSvg('close', 12));
  closeBtn.addEventListener('click', (e) => {
    if (!isTrustedUserEvent(e)) return;
    e.stopPropagation();
    closeOverlay(callbacks);
  });

  const pillActions = el('div', 'cvm-pill-actions');
  pillActions.appendChild(expandBtn);
  pillActions.appendChild(closeBtn);

  pill.appendChild(dot);
  pill.appendChild(el('span', undefined, labelText));
  pill.appendChild(pillActions);

  attachDragBehavior(pill, state, () => {
    state.isCollapsed = false;
    rerenderCurrent();
  });

  return pill;
}

function renderAIBlock(aiAnalysis: AIAnalysisResult): HTMLElement {
  const box = el('div', 'cvm-ai-box');
  const head = el('div', 'cvm-ai-head');
  head.appendChild(el('span', undefined, 'AI Deep Check'));
  head.appendChild(el('span', 'cvm-ai-badge', `Fit: ${Math.round(aiAnalysis.fitScore)}%`));
  box.appendChild(head);

  if (aiAnalysis.summary) {
    box.appendChild(el('p', 'cvm-ai-summary', aiAnalysis.summary));
  }

  if (aiAnalysis.strengths.length > 0) {
    box.appendChild(el('div', 'cvm-section-head', 'Strengths'));
    const ul = el('ul', 'cvm-ai-list');
    for (const strength of aiAnalysis.strengths.slice(0, 4)) {
      ul.appendChild(el('li', undefined, strength));
    }
    box.appendChild(ul);
  }

  if (aiAnalysis.criticalGaps.length > 0) {
    box.appendChild(el('div', 'cvm-section-head', 'Critical Gaps'));
    const ul = el('ul', 'cvm-ai-list');
    for (const gap of aiAnalysis.criticalGaps.slice(0, 4)) {
      ul.appendChild(el('li', undefined, gap));
    }
    box.appendChild(ul);
  }

  if (aiAnalysis.niceToHaveGaps.length > 0) {
    box.appendChild(el('div', 'cvm-section-head', 'Nice-to-Have Gaps'));
    const ul = el('ul', 'cvm-ai-list');
    for (const gap of aiAnalysis.niceToHaveGaps.slice(0, 4)) {
      ul.appendChild(el('li', undefined, gap));
    }
    box.appendChild(ul);
  }

  if (aiAnalysis.resumeTips.length > 0) {
    box.appendChild(el('div', 'cvm-section-head', 'Resume Tips'));
    const ul = el('ul', 'cvm-ai-list');
    for (const tip of aiAnalysis.resumeTips.slice(0, 4)) {
      ul.appendChild(el('li', undefined, tip));
    }
    box.appendChild(ul);
  }

  return box;
}

function createBrandLogoSvg(size = 20): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('viewBox', '0 0 64 64');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', 'cvm-brand-logo');

  const defs = document.createElementNS(ns, 'defs');
  const grad = document.createElementNS(ns, 'linearGradient');
  grad.setAttribute('id', 'cvm-overlay-logo-bg');
  grad.setAttribute('x1', '8');
  grad.setAttribute('y1', '6');
  grad.setAttribute('x2', '56');
  grad.setAttribute('y2', '58');
  grad.setAttribute('gradientUnits', 'userSpaceOnUse');

  for (const [offset, color] of [
    ['0%', '#C2410C'],
    ['50%', '#EA580C'],
    ['100%', '#F97316'],
  ] as const) {
    const stop = document.createElementNS(ns, 'stop');
    stop.setAttribute('offset', offset);
    stop.setAttribute('stop-color', color);
    grad.appendChild(stop);
  }
  defs.appendChild(grad);
  svg.appendChild(defs);

  const bg = document.createElementNS(ns, 'rect');
  bg.setAttribute('x', '2');
  bg.setAttribute('y', '2');
  bg.setAttribute('width', '60');
  bg.setAttribute('height', '60');
  bg.setAttribute('rx', '16');
  bg.setAttribute('fill', 'url(#cvm-overlay-logo-bg)');
  svg.appendChild(bg);

  const doc = document.createElementNS(ns, 'rect');
  doc.setAttribute('x', '15');
  doc.setAttribute('y', '13');
  doc.setAttribute('width', '26');
  doc.setAttribute('height', '34');
  doc.setAttribute('rx', '5');
  doc.setAttribute('fill', '#FFFFFF');
  svg.appendChild(doc);

  for (const [y, width, rx, fill] of [
    ['20', '15', '1.6', '#EA580C'],
    ['26.5', '12', '1.5', '#FB923C'],
    ['33', '9', '1.5', '#FDBA74'],
  ] as const) {
    const line = document.createElementNS(ns, 'rect');
    line.setAttribute('x', '20');
    line.setAttribute('y', y);
    line.setAttribute('width', width);
    line.setAttribute('height', y === '20' ? '3.2' : '3');
    line.setAttribute('rx', rx);
    line.setAttribute('fill', fill);
    svg.appendChild(line);
  }

  const halo = document.createElementNS(ns, 'circle');
  halo.setAttribute('cx', '43');
  halo.setAttribute('cy', '42');
  halo.setAttribute('r', '12.5');
  halo.setAttribute('fill', '#C2410C');
  svg.appendChild(halo);

  const lens = document.createElementNS(ns, 'circle');
  lens.setAttribute('cx', '43');
  lens.setAttribute('cy', '42');
  lens.setAttribute('r', '10.2');
  lens.setAttribute('fill', '#EA580C');
  lens.setAttribute('stroke', '#FFFFFF');
  lens.setAttribute('stroke-width', '2.8');
  svg.appendChild(lens);

  const spark = document.createElementNS(ns, 'path');
  spark.setAttribute(
    'd',
    'M43 35.5 L44.9 40.1 L49.5 42 L44.9 43.9 L43 48.5 L41.1 43.9 L36.5 42 L41.1 40.1 Z',
  );
  spark.setAttribute('fill', '#FFFFFF');
  svg.appendChild(spark);

  return svg;
}

function renderExpandedCard(
  state: OverlayInternalState,
  renderState: OverlayRenderState,
  callbacks: OverlayCallbacks,
  resolvedTheme: 'dark' | 'light'
): HTMLElement {
  const card = el('div', 'cvm-card');
  const header = el('div', 'cvm-header');

  const brand = el('div', 'cvm-brand');
  brand.appendChild(createBrandLogoSvg(20));
  brand.appendChild(el('span', undefined, 'CVMatch'));
  header.appendChild(brand);

  const headerActions = el('div', 'cvm-header-actions');

  if (callbacks.onCycleTheme) {
    const themeBtn = el('button', 'cvm-icon-btn');
    themeBtn.type = 'button';
    themeBtn.title = 'Switch color theme';
    themeBtn.setAttribute('aria-label', 'Switch color theme');
    themeBtn.appendChild(createControlIconSvg(resolvedTheme === 'dark' ? 'sun' : 'moon', 14));
    themeBtn.addEventListener('click', (e) => {
      if (!isTrustedUserEvent(e)) return;
      e.stopPropagation();
      callbacks.onCycleTheme?.();
    });
    headerActions.appendChild(themeBtn);
  }

  const collapseBtn = el('button', 'cvm-icon-btn');
  collapseBtn.type = 'button';
  collapseBtn.title = 'Minimize CVMatch';
  collapseBtn.setAttribute('aria-label', 'Minimize CVMatch');
  collapseBtn.appendChild(createControlIconSvg('minus', 14));
  collapseBtn.addEventListener('click', (e) => {
    if (!isTrustedUserEvent(e)) return;
    e.stopPropagation();
    state.isCollapsed = true;
    state.openDropdownId = null;
    rerenderCurrent();
  });
  headerActions.appendChild(collapseBtn);

  const closeBtn = el('button', 'cvm-icon-btn');
  closeBtn.type = 'button';
  closeBtn.title = 'Close CVMatch';
  closeBtn.setAttribute('aria-label', 'Close CVMatch');
  closeBtn.appendChild(createControlIconSvg('close', 14));
  closeBtn.addEventListener('click', (e) => {
    if (!isTrustedUserEvent(e)) return;
    e.stopPropagation();
    closeOverlay(callbacks);
  });
  headerActions.appendChild(closeBtn);
  header.appendChild(headerActions);

  attachDragBehavior(header, state);
  card.appendChild(header);

  const body = el('div', 'cvm-body');
  const hasResume = getAllResumeSkills(renderState.resume).length > 0;

  if (!hasResume) {
    const setupBox = el('div', 'cvm-setup-box');
    setupBox.appendChild(el('p', 'cvm-setup-title', 'Configure your CV to see match scores'));
    const detectedCount = renderState.match?.totalJobSkills ?? 0;
    const descText =
      detectedCount > 0
        ? `We detected ${detectedCount} technical skills in this job posting. Upload your PDF resume or add skills in 1 click.`
        : 'Upload your PDF resume or paste your skills to highlight matches and gaps right on this job page.';
    setupBox.appendChild(el('p', 'cvm-setup-desc', descText));

    const setupBtn = el('button', 'cvm-btn cvm-btn-primary', 'Open CV / Settings');
    setupBtn.type = 'button';
    setupBtn.addEventListener('click', (e) => {
      if (!isTrustedUserEvent(e)) return;
      callbacks.onOpenSettings();
    });
    setupBox.appendChild(setupBtn);

    body.appendChild(setupBox);

    if (renderState.notice) {
      body.appendChild(el('div', 'cvm-notice-box', renderState.notice));
    }

    card.appendChild(body);
    return card;
  }

  // Summary row
  const match = renderState.match;
  const job = renderState.job;
  const summaryRow = el('div', 'cvm-summary-row');
  summaryRow.appendChild(createScoreRing(match?.score ?? 0));

  const meta = el('div', 'cvm-job-meta');
  meta.appendChild(el('p', 'cvm-job-title', job?.title || 'Job Posting'));
  if (job?.company) {
    meta.appendChild(el('p', 'cvm-job-company', job.company));
  }
  if (match) {
    meta.appendChild(
      el(
        'p',
        'cvm-job-stats',
        `${match.matchedSkills.length} matched · ${match.missingSkills.length} missing`
      )
    );
  }
  summaryRow.appendChild(meta);
  body.appendChild(summaryRow);

  // 1-click saved resume (CV) switcher when multiple CVs exist
  if ((renderState.resumes?.length ?? 0) > 1 && callbacks.onSelectResume) {
    body.appendChild(
      createCustomDropdown(state, {
        id: 'resume',
        label: 'Active CV',
        ariaLabel: 'Active resume',
        placement: 'down',
        options: (renderState.resumes ?? []).map((cv) => ({
          value: cv.id,
          label: `${cv.name} (${getAllResumeSkills(cv).length} skills)`,
        })),
        selectedValue: renderState.activeResumeId ?? renderState.resumes?.[0]?.id ?? '',
        onSelect: callbacks.onSelectResume,
      }),
    );
  }

  // Highlight toggle switch
  const toggleRow = el('div', 'cvm-toggle-row');
  toggleRow.appendChild(el('span', 'cvm-toggle-label', 'Inline Keyword Highlights'));

  const switchLabel = el('label', 'cvm-switch');
  const checkbox = document.createElement('input');
  checkbox.type = 'checkbox';
  checkbox.checked = renderState.highlightsActive;
  checkbox.setAttribute('aria-label', 'Toggle inline keyword highlights');
  checkbox.addEventListener('change', (e) => {
    if (!isTrustedUserEvent(e)) return;
    callbacks.onToggleHighlights(checkbox.checked);
  });
  switchLabel.appendChild(checkbox);
  switchLabel.appendChild(el('span', 'cvm-slider'));
  toggleRow.appendChild(switchLabel);
  body.appendChild(toggleRow);

  // Skill lists
  if (match) {
    body.appendChild(
      createSkillPills(match.missingSkills, 'missing', state.showAllMissing, () => {
        state.showAllMissing = !state.showAllMissing;
        rerenderCurrent();
      })
    );
    body.appendChild(
      createSkillPills(match.matchedSkills, 'matched', state.showAllMatched, () => {
        state.showAllMatched = !state.showAllMatched;
        rerenderCurrent();
      })
    );
  }

  if (renderState.aiError) {
    body.appendChild(el('div', 'cvm-error-box', renderState.aiError));
  }

  if (renderState.aiAnalysis) {
    body.appendChild(renderAIBlock(renderState.aiAnalysis));
  }

  if (renderState.notice) {
    body.appendChild(el('div', 'cvm-notice-box', renderState.notice));
  }

  // 1-click saved AI agent selector when multiple agents exist
  if (renderState.settings.aiAgents.length > 1 && callbacks.onSelectAgent) {
    body.appendChild(
      createCustomDropdown(state, {
        id: 'agent',
        label: 'AI Agent',
        ariaLabel: 'Active AI agent',
        placement: 'up',
        options: renderState.settings.aiAgents.map((agent) => ({
          value: agent.id,
          label: `${agent.name} (${agent.model})`,
        })),
        selectedValue:
          renderState.settings.activeAgentId ?? renderState.settings.aiAgents[0]?.id ?? '',
        onSelect: callbacks.onSelectAgent,
      }),
    );
  }

  // Footer action buttons
  const actions = el('div', 'cvm-actions');
  const aiBtn = el(
    'button',
    'cvm-btn cvm-btn-primary',
    renderState.aiLoading
      ? 'Analyzing...'
      : renderState.aiAnalysis
        ? 'Re-run AI Check'
        : 'AI Deep Check'
  );
  aiBtn.type = 'button';
  aiBtn.disabled = Boolean(renderState.aiLoading || !job || !match);
  aiBtn.addEventListener('click', (e) => {
    if (!isTrustedUserEvent(e)) return;
    callbacks.onRunAIAnalysis();
  });

  const settingsBtn = el('button', 'cvm-btn cvm-btn-secondary', 'Open CV / Settings');
  settingsBtn.type = 'button';
  settingsBtn.addEventListener('click', (e) => {
    if (!isTrustedUserEvent(e)) return;
    callbacks.onOpenSettings();
  });

  actions.appendChild(aiBtn);
  actions.appendChild(settingsBtn);
  body.appendChild(actions);

  card.appendChild(body);
  return card;
}

function rerenderCurrent(): void {
  if (!internalState || !internalState.lastRenderState || !internalState.callbacks) return;
  renderOverlay(internalState.lastRenderState, internalState.callbacks);
}

/**
 * Mounts or updates the Shadow DOM floating HUD overlay on the current page.
 */
export function renderOverlay(
  renderState: OverlayRenderState,
  callbacks: OverlayCallbacks
): void {
  const state = ensureOverlayState();
  const prevBody = state.container.querySelector<HTMLElement>('.cvm-body');
  const prevScrollTop = prevBody ? prevBody.scrollTop : 0;

  state.cleanupActiveDrag?.();
  state.cleanupDropdownListeners?.();
  state.cleanupDropdownListeners = null;
  state.lastRenderState = renderState;
  state.callbacks = callbacks;

  const resolvedTheme = resolveTheme(renderState.settings.theme);
  state.container.dataset.theme = resolvedTheme;

  applyHostPosition(state);
  state.container.replaceChildren(
    state.isCollapsed
      ? renderCollapsedPill(state, renderState, callbacks)
      : renderExpandedCard(state, renderState, callbacks, resolvedTheme)
  );

  if (!state.isCollapsed && prevScrollTop > 0) {
    const nextBody = state.container.querySelector<HTMLElement>('.cvm-body');
    if (nextBody) {
      nextBody.scrollTop = prevScrollTop;
    }
  }

  if (state.position && typeof window.requestAnimationFrame === 'function') {
    window.requestAnimationFrame(() => clampHostPosition(state));
  } else if (state.position) {
    clampHostPosition(state);
  }
}

/**
 * Removes the floating HUD overlay host from the page if present.
 */
export function hideOverlay(): void {
  if (internalState) {
    internalState.cleanupActiveDrag?.();
    internalState.cleanupDropdownListeners?.();
    internalState.unsubscribeSystemTheme();
    window.removeEventListener('resize', internalState.onWindowResize);
    internalState.host.remove();
    internalState = null;
    return;
  }
  document.getElementById(OVERLAY_HOST_ID)?.remove();
}
