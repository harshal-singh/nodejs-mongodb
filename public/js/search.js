// Search panel: GET /api/policies/search?username=…  (type-ahead, paged).

import { $, api, h, timed, num, fmtDate, highlight, clear, debounce, icon } from './util.js';
import { store, on } from './state.js';

const el = {
  input: $('#search-input'),
  limit: $('#search-limit'),
  examples: $('#search-examples'),
  req: $('#search-req'),
  summary: $('#search-summary'),
  timing: $('#search-timing'),
  body: $('#search-body'),
  prev: $('#search-prev'),
  next: $('#search-next'),
  page: $('#search-page'),
};

// Real first names from the sample file.
const EXAMPLES = ['lura', 'torie', 'sebastian', 'vergie', 'rossbach'];

let page = 1;
let totalPages = 0;
let controller = null; // lets a newer search cancel an older one still in flight
let lastQuery = '';

function showRequest(url) {
  clear(el.req).append(h('span', { class: 'method method--get' }, 'GET'), url);
}

function setBody(...nodes) {
  clear(el.body).append(...nodes);
}

function emptyState(title, text, extra) {
  return h('div', { class: 'empty' }, icon('search', 'icon--xl'), h('strong', {}, title), h('p', {}, text), extra);
}

function skeleton() {
  return h('div', { class: 'skeleton', 'aria-hidden': 'true' }, h('i'), h('i'), h('i'), h('i'));
}

function renderRows(data, query) {
  const rows = data.data.map((p) =>
    h('tr', {},
      h('td', { class: 'mono nowrap' }, p.policyNumber),
      h('td', {},
        h('span', { class: 'cell-main' }, highlight(p.user?.firstName ?? '–', query)),
        h('span', { class: 'cell-sub' }, p.user?.email ?? 'no email')),
      h('td', {}, p.user?.state ?? '–'),
      h('td', {}, p.category ?? '–'),
      h('td', {}, p.carrier ?? '–'),
      h('td', {}, h('span', {}, p.agent ?? '–'), h('span', { class: 'cell-sub' }, p.account ?? '')),
      h('td', { class: 'nowrap' }, `${fmtDate(p.startDate)} → ${fmtDate(p.endDate)}`)
    )
  );
  return h('table', { class: 'table table--wide' },
    h('thead', {}, h('tr', {}, ...['Policy', 'Customer', 'State', 'Category', 'Carrier', 'Agent and account', 'Period'].map((t) => h('th', {}, t)))),
    h('tbody', {}, rows)
  );
}

async function run() {
  const query = el.input.value.trim();
  lastQuery = query;

  if (!query) {
    controller?.abort();
    el.summary.textContent = 'Type a name to search.';
    el.timing.textContent = '';
    showRequest('/api/policies/search?username=…');
    setBody(emptyState('Search every policy by customer name', 'Matches any part of the name and ignores capital letters. Start typing or pick an example above.'));
    totalPages = 0;
    updatePager();
    return;
  }

  const limit = Number(el.limit.value);
  const url = `/api/policies/search?username=${encodeURIComponent(query)}&page=${page}&limit=${limit}`;
  showRequest(url);

  controller?.abort();
  controller = new AbortController();
  if (!el.body.firstChild || el.body.querySelector('.empty')) setBody(skeleton());

  try {
    const { data, ms } = await timed(() => api(url, { signal: controller.signal }));
    if (query !== lastQuery) return;
    totalPages = data.totalPages;
    el.timing.textContent = `${ms} ms`;

    if (data.total === 0) {
      el.summary.textContent = `No policies for “${query}”`;
      const databaseEmpty = store.counts && store.counts.policies === 0;
      setBody(
        databaseEmpty
          ? emptyState('The database has no policies yet', 'Import the CSV first, then search again.', h('a', { href: '#import' }, 'Go to Import'))
          : emptyState(`Nobody matches “${query}”`, 'Check the spelling or try a shorter part of the name.')
      );
    } else {
      el.summary.textContent = `${num(data.total)} ${data.total === 1 ? 'policy' : 'policies'} · ${num(data.matchedUsers)} matching ${data.matchedUsers === 1 ? 'user' : 'users'}`;
      setBody(renderRows(data, query));
    }
    updatePager();
  } catch (err) {
    if (err.name === 'AbortError') return;
    el.summary.textContent = 'Search failed';
    el.timing.textContent = '';
    setBody(emptyState('Could not search', err.message));
  }
}

function updatePager() {
  el.prev.disabled = page <= 1;
  el.next.disabled = page >= totalPages;
  el.page.textContent = totalPages ? `Page ${page} of ${totalPages}` : '';
}

const runFromTyping = debounce(() => {
  page = 1;
  run();
}, 250);

el.input.addEventListener('input', runFromTyping);
el.limit.addEventListener('change', () => {
  page = 1;
  run();
});
el.prev.addEventListener('click', () => {
  page -= 1;
  run();
});
el.next.addEventListener('click', () => {
  page += 1;
  run();
});

for (const name of EXAMPLES) {
  el.examples.append(
    h('button', {
      class: 'chip chip--button',
      type: 'button',
      onClick: () => {
        el.input.value = name;
        page = 1;
        run();
      },
    }, name)
  );
}

// If data arrives while "database is empty" is on screen, search again by itself.
on('counts', (counts) => {
  if (lastQuery && counts.policies > 0 && el.body.querySelector('a[href="#import"]')) run();
});

export function initSearch() {
  run(); // draws the starting state
}
