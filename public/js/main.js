// Entry point: navigation between panels, the theme switch, and start-up.

import { $ } from './util.js';
import { emit } from './state.js';
import { startStatus } from './status.js';
import { resumeImport } from './importer.js';
import { initSearch } from './search.js';
import { showAggregate } from './aggregate.js';
import { showCpu, hideCpu } from './cpu.js';
import { showScheduler, hideScheduler, initScheduler } from './scheduler.js';

// ---------------------------------------------------------------------------
// Panels (one visible at a time; the URL hash says which: #import, #cpu …)
// ---------------------------------------------------------------------------

const TITLES = {
  import: 'Import file',
  search: 'Search policies',
  aggregate: 'Policies per user',
  cpu: 'CPU monitor',
  scheduler: 'Scheduled messages',
};

const hooks = {
  aggregate: { show: showAggregate },
  cpu: { show: showCpu, hide: hideCpu },
  scheduler: { show: showScheduler, hide: hideScheduler },
};

let current = null;

function route() {
  const wanted = location.hash.slice(1);
  const name = wanted in TITLES ? wanted : 'import';
  if (name === current) return;

  if (current) {
    $(`#panel-${current}`).hidden = true;
    hooks[current]?.hide?.();
  }
  $(`#panel-${name}`).hidden = false;
  current = name;

  document.querySelectorAll('[data-nav]').forEach((link) => {
    if (link.dataset.nav === name) {
      link.setAttribute('aria-current', 'page');
      // On a phone the nav is a horizontal strip; keep the current tab on screen.
      link.scrollIntoView({ inline: 'center', block: 'nearest' });
    } else link.removeAttribute('aria-current');
  });
  document.title = `${TITLES[name]} · InsuredMine control room`;
  hooks[name]?.show?.();
}

window.addEventListener('hashchange', route);

// ---------------------------------------------------------------------------
// Theme: follows the system until the user picks one
// ---------------------------------------------------------------------------

const root = document.documentElement;
const themeButton = $('#theme-toggle');
const themeLabel = $('#theme-label');
const systemDark = window.matchMedia('(prefers-color-scheme: dark)');

const effectiveTheme = () => root.dataset.theme || (systemDark.matches ? 'dark' : 'light');

function syncThemeButton() {
  const dark = effectiveTheme() === 'dark';
  themeLabel.textContent = dark ? 'Light mode' : 'Dark mode';
  themeButton.setAttribute('aria-label', dark ? 'Switch to light mode' : 'Switch to dark mode');
}

themeButton.addEventListener('click', () => {
  const next = effectiveTheme() === 'dark' ? 'light' : 'dark';
  root.dataset.theme = next;
  try {
    localStorage.setItem('theme', next);
  } catch {
    /* storage blocked: the choice just will not persist */
  }
  syncThemeButton();
  emit('theme');
});
systemDark.addEventListener('change', () => {
  syncThemeButton();
  emit('theme');
});

// ---------------------------------------------------------------------------
// Go
// ---------------------------------------------------------------------------

syncThemeButton();
startStatus();
initSearch();
initScheduler();
resumeImport();
route();
