/**
 * Theme: "system" (follows prefers-color-scheme live), "light" or "dark", persisted in localStorage.
 * The colors themselves live in ui/src/styles/tokens.css (light-dark()); this module only picks the
 * scheme and computes the MCP Apps style variables that are sent to the sandboxed views.
 */
import type { McpUiStyles } from '@modelcontextprotocol/ext-apps/app-bridge';
import { transition } from './dom.js';

export type ThemePref = 'system' | 'light' | 'dark';
const KEY = 'cp-theme';
const media = matchMedia('(prefers-color-scheme: dark)');
const listeners = new Set<(effective: 'light' | 'dark') => void>();

export function themePref(): ThemePref {
  const v = localStorage.getItem(KEY);
  return v === 'light' || v === 'dark' ? v : 'system';
}
export function effectiveTheme(): 'light' | 'dark' {
  const p = themePref();
  return p === 'system' ? (media.matches ? 'dark' : 'light') : p;
}
function apply(): void {
  const p = themePref();
  if (p === 'system') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = p;
  const eff = effectiveTheme();
  // data-theme = the user's choice (forces color-scheme); data-scheme = what is shown (for selectors).
  document.documentElement.dataset.scheme = eff;
  document
    .querySelector('meta[name="theme-color"]')
    ?.setAttribute('content', eff === 'dark' ? '#0f1014' : '#fcfcfd');
  listeners.forEach((l) => l(eff));
}
export function setThemePref(p: ThemePref): void {
  if (p === 'system') localStorage.removeItem(KEY);
  else localStorage.setItem(KEY, p);
  transition(apply); // cross-fade the whole page (skipped with reduced motion)
}
export function onThemeChange(l: (effective: 'light' | 'dark') => void): void {
  listeners.add(l);
}
media.addEventListener('change', () => {
  if (themePref() === 'system') apply();
});
export function initTheme(): void {
  apply();
}

/** MCP Apps style variable -> design token. Colors are resolved to concrete values for the current scheme. */
const COLOR_VARS: Record<string, string> = {
  '--color-background-primary': '--surface',
  '--color-background-secondary': '--surface-2',
  '--color-background-tertiary': '--hover',
  '--color-background-inverse': '--n-12',
  '--color-background-ghost': '--accent-soft',
  '--color-background-info': '--info-soft',
  '--color-background-danger': '--danger-soft',
  '--color-background-success': '--success-soft',
  '--color-background-warning': '--warn-soft',
  '--color-background-disabled': '--n-3',
  '--color-text-primary': '--text',
  '--color-text-secondary': '--text-2',
  '--color-text-tertiary': '--text-3',
  '--color-text-inverse': '--n-1',
  '--color-text-ghost': '--accent-text',
  '--color-text-info': '--info-text',
  '--color-text-danger': '--danger-text',
  '--color-text-success': '--success-text',
  '--color-text-warning': '--warn-text',
  '--color-text-disabled': '--n-9',
  '--color-border-primary': '--line',
  '--color-border-secondary': '--hairline',
  '--color-border-tertiary': '--n-6',
  '--color-border-inverse': '--n-12',
  '--color-border-ghost': '--accent-soft',
  '--color-border-info': '--info',
  '--color-border-danger': '--danger',
  '--color-border-success': '--success',
  '--color-border-warning': '--warn',
  '--color-border-disabled': '--n-6',
  '--color-ring-primary': '--accent',
  '--color-ring-secondary': '--n-8',
  '--color-ring-inverse': '--n-1',
  '--color-ring-info': '--info',
  '--color-ring-danger': '--danger',
  '--color-ring-success': '--success',
  '--color-ring-warning': '--warn',
};
const RAW_VARS: Record<string, string> = {
  '--font-sans': '--font-ui',
  '--font-mono': '--font-code',
  '--font-text-xs-size': '--fs-12',
  '--font-text-sm-size': '--fs-13',
  '--font-text-md-size': '--fs-14',
  '--font-text-lg-size': '--fs-16',
  '--font-heading-sm-size': '--fs-16',
  '--font-heading-md-size': '--fs-20',
  '--font-heading-lg-size': '--fs-28',
  '--font-heading-xl-size': '--fs-40',
  '--border-radius-sm': '--r-8',
  '--border-radius-md': '--r-12',
  '--border-radius-lg': '--r-16',
  '--border-radius-xl': '--r-24',
  '--border-radius-full': '--r-full',
  '--shadow-sm': '--shadow-sm',
  '--shadow-md': '--shadow-md',
  '--shadow-lg': '--shadow-lg',
};

/** The current theme's tokens as MCP Apps style variables (concrete colors, no light-dark()). */
export function hostStyles(): McpUiStyles {
  const probe = document.createElement('i');
  probe.hidden = true;
  document.body.append(probe);
  const root = getComputedStyle(document.documentElement);
  const variables: Record<string, string> = {};
  for (const [spec, token] of Object.entries(COLOR_VARS)) {
    probe.style.color = `var(${token})`;
    variables[spec] = getComputedStyle(probe).color;
  }
  for (const [spec, token] of Object.entries(RAW_VARS)) variables[spec] = root.getPropertyValue(token).trim();
  probe.remove();
  return variables as McpUiStyles;
}
