// Aggregate panel: GET /api/policies/aggregate  (one row per user, expandable).

import { $, api, h, timed, num, fmtDate, clear, icon } from './util.js';
import { store } from './state.js';

const el = {
  radios: document.querySelectorAll('input[name="agg-sort"]'),
  min: $('#agg-min'),
  minUp: $('#agg-min-up'),
  minDown: $('#agg-min-down'),
  limit: $('#agg-limit'),
  req: $('#agg-req'),
  callout: $('#agg-callout'),
  summary: $('#agg-summary'),
  timing: $('#agg-timing'),
  body: $('#agg-body'),
  prev: $('#agg-prev'),
  next: $('#agg-next'),
  page: $('#agg-page'),
  steps: $('#pipeline-steps'),
};

// The real stages of the pipeline in src/services/policyAggregate.js, in plain words.
const PIPELINE = [
  ['$sort', 'newest policy first'],
  ['$lookup', 'attach category and carrier'],
  ['$unwind', 'flatten each match'],
  ['$group', 'one document per user'],
  ['$match', 'keep users with enough policies'],
  ['$lookup', 'attach the user'],
  ['$sort', 'order the users'],
  ['$facet', 'one page and the total count'],
];
for (const [stage, text] of PIPELINE) el.steps.append(h('li', {}, h('code', {}, stage), h('span', {}, text)));

let page = 1;
let totalPages = 0;
let controller = null;

const sortValue = () => [...el.radios].find((r) => r.checked).value;

function showRequest(url) {
  clear(el.req).append(h('span', { class: 'method method--get' }, 'GET'), url);
}

function message(title, text, extra) {
  return h('div', { class: 'empty' }, icon('layers', 'icon--xl'), h('strong', {}, title), h('p', {}, text), extra);
}

function policyTable(policies) {
  return h('div', { class: 'table-wrap' },
    h('table', { class: 'table table--mid' },
      h('thead', {}, h('tr', {}, ...['Policy', 'Category', 'Carrier', 'Start', 'End'].map((t) => h('th', {}, t)))),
      h('tbody', {}, policies.map((p) =>
        h('tr', {},
          h('td', { class: 'mono nowrap' }, p.policyNumber),
          h('td', {}, p.category ?? '–'),
          h('td', {}, p.carrier ?? '–'),
          h('td', { class: 'nowrap' }, fmtDate(p.startDate)),
          h('td', { class: 'nowrap' }, fmtDate(p.endDate))
        )
      ))
    )
  );
}

let rowCounter = 0;
function userRow(entry) {
  const detailId = `agg-detail-${rowCounter++}`;
  const detail = h('div', { class: 'agg-row__detail', id: detailId, hidden: true }, policyTable(entry.policies));
  const head = h('button', {
    class: 'agg-row__head', type: 'button', 'aria-expanded': 'false', 'aria-controls': detailId,
  },
    icon('chevron', 'agg-row__chev'),
    h('span', {},
      h('span', { class: 'cell-main' }, entry.user.firstName),
      h('span', { class: 'cell-sub' }, `${entry.user.email ?? 'no email'}${entry.user.state ? ` · ${entry.user.state}` : ''}`)),
    h('span', { class: 'count-badge', title: 'Policies' }, String(entry.policyCount)),
    h('span', { class: 'agg-row__period' }, `${fmtDate(entry.earliestStart)} → ${fmtDate(entry.latestEnd)}`),
    h('span', { class: 'agg-row__cats' }, entry.categories.map((c) => h('span', { class: 'chip' }, c)))
  );
  const row = h('div', { class: 'agg-row' }, head, detail);
  head.addEventListener('click', () => {
    const open = head.getAttribute('aria-expanded') !== 'true';
    head.setAttribute('aria-expanded', String(open));
    detail.hidden = !open;
    row.classList.toggle('is-open', open);
  });
  return row;
}

function updatePager() {
  el.prev.disabled = page <= 1;
  el.next.disabled = page >= totalPages;
  el.page.textContent = totalPages ? `Page ${page} of ${totalPages}` : '';
}

function updateCallout(data) {
  const allSingle = data.data.length > 0 && data.data.every((u) => u.policyCount === 1);
  if (allSingle && data.minPolicies === 1 && data.totalUsers > 1) {
    el.callout.hidden = false;
    clear(el.callout).append(
      icon('alert'),
      h('span', {}, 'Every user in this file has exactly one policy, so each count is 1. Set “at least” to 2 and the list becomes empty. That comes from the data, not from the pipeline.')
    );
  } else {
    el.callout.hidden = true;
  }
}

async function run() {
  const limit = Number(el.limit.value);
  const minPolicies = Math.max(1, Math.min(50, Number(el.min.value) || 1));
  const url = `/api/policies/aggregate?page=${page}&limit=${limit}&sort=${sortValue()}&minPolicies=${minPolicies}`;
  showRequest(url);

  controller?.abort();
  controller = new AbortController();
  try {
    const { data, ms } = await timed(() => api(url, { signal: controller.signal }));
    totalPages = data.totalPages;
    el.timing.textContent = `${ms} ms`;
    updateCallout(data);
    clear(el.body);

    if (data.totalUsers === 0) {
      el.summary.textContent = 'No users to show';
      const databaseEmpty = store.counts && store.counts.policies === 0;
      el.body.append(
        databaseEmpty
          ? message('The database has no policies yet', 'Import the CSV first and this list fills in.', h('a', { href: '#import' }, 'Go to Import'))
          : message(`No user has ${minPolicies} or more policies`, 'Lower “Users with at least” to see more.')
      );
    } else {
      el.summary.textContent = `${num(data.totalUsers)} ${data.totalUsers === 1 ? 'user' : 'users'}`;
      rowCounter = 0;
      el.body.append(...data.data.map(userRow));
    }
    updatePager();
  } catch (err) {
    if (err.name === 'AbortError') return;
    el.summary.textContent = 'Could not load';
    el.timing.textContent = '';
    clear(el.body).append(message('Could not load the aggregate', err.message));
  }
}

const reset = () => {
  page = 1;
  run();
};
el.radios.forEach((r) => r.addEventListener('change', reset));
el.limit.addEventListener('change', reset);
el.min.addEventListener('change', reset);
el.minUp.addEventListener('click', () => {
  el.min.value = String(Math.min(50, Number(el.min.value) + 1));
  reset();
});
el.minDown.addEventListener('click', () => {
  el.min.value = String(Math.max(1, Number(el.min.value) - 1));
  reset();
});
el.prev.addEventListener('click', () => {
  page -= 1;
  run();
});
el.next.addEventListener('click', () => {
  page += 1;
  run();
});

/** Called every time the panel is opened, so it always shows the current data. */
export function showAggregate() {
  run();
}
