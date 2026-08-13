/* ============================================================
   Cello Shipping Cost Lookup
   Read-only. Loads prices.json and displays it. No pricing
   logic lives here — every number comes from the workbook via
   export_prices.py. See docs/BRIEF.md.
   ============================================================ */

'use strict';

/* ------------------------------------------------------------
   AUTH
   'netlify' — gate on Netlify Identity login (widget in index.html).
   'edge'    — trust upstream auth (Cloudflare Access / Netlify
               visitor access). Use this in production: it also
               protects prices.json itself, which client-side
               login cannot. The app renders directly.
   'none'    — no gate. LOCAL DEVELOPMENT ONLY. Never deploy public.
   ------------------------------------------------------------ */
const AUTH_MODE = 'netlify';

// On localhost only, ?auth=none|edge|netlify overrides the mode above so the
// app can be run without a live identity provider during development. This is
// gated on hostname and has no effect on a deployed site.
function resolvedAuthMode() {
  const local = ['localhost', '127.0.0.1', '[::1]', ''].includes(location.hostname);
  if (local) {
    const p = new URLSearchParams(location.search).get('auth');
    if (['none', 'edge', 'netlify'].includes(p)) return p;
  }
  return AUTH_MODE;
}

const DPD_ENERGY_PCT = 3.25; // DHL's energy surcharge; the yardstick for closeCall.

/* ---------- tiny DOM helpers ---------- */
const $ = (sel, root = document) => root.querySelector(sel);
const el = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
};
const eur = (n) => '€' + n.toFixed(2);

/* ---------- state ---------- */
const state = {
  data: null,
  destination: null,
  range: 'All',
  query: '',
};

/* ============================================================
   AUTH GATE
   ============================================================ */
function showGate(message) {
  const gate = $('#gate');
  gate.hidden = false;
  $('#app').hidden = true;
  if (message) $('#gate-msg').textContent = message;
}
function showApp() {
  $('#gate').hidden = true;
  $('#app').hidden = false;
}

function initAuth() {
  const mode = resolvedAuthMode();
  if (mode === 'none' || mode === 'edge') {
    showApp();
    boot();
    return;
  }

  // Netlify Identity
  const ni = window.netlifyIdentity;
  if (!ni) {
    showGate('Sign-in is not available. The identity service failed to load.');
    return;
  }
  ni.on('init', (user) => (user ? enter() : showGate()));
  ni.on('login', () => { ni.close(); enter(); });
  ni.on('logout', () => { location.reload(); });
  ni.on('error', () => showGate('Sign-in failed. Check that Netlify Identity is enabled for this site.'));
  ni.init();

  $('#gate-login').addEventListener('click', () => ni.open('login'));
  const logout = $('#logout');
  logout.hidden = false;
  logout.addEventListener('click', () => ni.logout());

  function enter() {
    showApp();
    boot();
  }
}

/* ============================================================
   DATA
   ============================================================ */
async function boot() {
  if (state.data) return; // already booted (e.g. re-login)
  try {
    const res = await fetch('prices.json', { cache: 'no-cache' });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    state.data = await res.json();
  } catch (err) {
    $('#results').append(
      el('p', 'empty', 'Could not load prices.json (' + err.message + ').')
    );
    return;
  }
  restorePrefs();
  buildDestinations();
  buildRangeFilter();
  populateAbout();
  wireControls();
  render();
}

/* ---------- preferences ---------- */
function restorePrefs() {
  try {
    const d = localStorage.getItem('cello.destination');
    if (d && state.data.destinations.includes(d)) state.destination = d;
    const r = localStorage.getItem('cello.range');
    if (r) state.range = r;
  } catch (_) { /* private mode */ }
  if (!state.destination) state.destination = state.data.destinations[0];
}
function savePref(key, val) {
  try { localStorage.setItem(key, val); } catch (_) { /* ignore */ }
}

/* ============================================================
   CONTROLS
   ============================================================ */
function buildDestinations() {
  const wrap = $('#destinations');
  wrap.textContent = '';
  state.data.destinations.forEach((name) => {
    const chip = el('button', 'seg-chip', name);
    chip.type = 'button';
    chip.setAttribute('role', 'radio');
    chip.setAttribute('aria-checked', String(name === state.destination));
    chip.addEventListener('click', () => {
      state.destination = name;
      savePref('cello.destination', name);
      syncChecked(wrap, chip);
      render();
    });
    wrap.append(chip);
  });
}

function buildRangeFilter() {
  const wrap = $('#range-filter');
  wrap.textContent = '';
  // Ranges present in the data, in a stable, meaningful order.
  const present = new Set(state.data.products.map((p) => p.range));
  const order = ['Current range', 'Legacy range', 'Accessory'];
  const ranges = ['All', ...order.filter((r) => present.has(r))];
  const label = (r) => (r === 'All' ? 'All ranges' : r.replace(' range', ''));

  ranges.forEach((r) => {
    const chip = el('button', 'seg-chip', label(r));
    chip.type = 'button';
    chip.setAttribute('role', 'radio');
    chip.setAttribute('aria-checked', String(r === state.range));
    chip.addEventListener('click', () => {
      state.range = r;
      savePref('cello.range', r);
      syncChecked(wrap, chip);
      render();
    });
    wrap.append(chip);
  });
}

function syncChecked(wrap, active) {
  wrap.querySelectorAll('.seg-chip').forEach((c) =>
    c.setAttribute('aria-checked', String(c === active))
  );
}

function wireControls() {
  const input = $('#search');
  const clear = $('#search-clear');
  input.addEventListener('input', () => {
    state.query = input.value;
    clear.hidden = input.value.length === 0;
    render();
  });
  clear.addEventListener('click', () => {
    input.value = '';
    state.query = '';
    clear.hidden = true;
    input.focus();
    render();
  });
}

/* ============================================================
   FUZZY SEARCH
   Matches model code (primary), group and kind. Handles
   "C43RK" -> "C43RK4K" (substring) and light typos (subsequence).
   ============================================================ */
function norm(s) {
  return String(s).toLowerCase().replace(/[^a-z0-9]/g, '');
}
function subsequenceScore(needle, hay) {
  // Returns a score if every char of needle appears in order in hay, else -1.
  // Contiguous runs score higher.
  let hi = 0, score = 0, run = 0;
  for (let i = 0; i < needle.length; i++) {
    const c = needle[i];
    let found = -1;
    for (let j = hi; j < hay.length; j++) {
      if (hay[j] === c) { found = j; break; }
    }
    if (found === -1) return -1;
    run = found === hi ? run + 1 : 1;
    score += run;
    hi = found + 1;
  }
  return score;
}
function matchScore(product, q) {
  if (!q) return 0;
  const model = norm(product.model);
  const group = norm(product.group);
  const kind = norm(product.kind);

  if (model.startsWith(q)) return 1000 - model.length;      // best: prefix
  if (model.includes(q)) return 800 - model.indexOf(q);      // substring
  if (group.includes(q) || kind.includes(q)) return 500;     // category
  const sub = subsequenceScore(q, model);                    // fuzzy
  if (sub >= 0) return 200 + sub;
  return -1;
}

/* ============================================================
   LANE INTERPRETATION  (no pricing math — just reading fields)
   ============================================================ */
function laneState(product, lane) {
  const { dpd, dhl, dpdStatus, dhlStatus, cheapest, closeCall } = lane;

  if (dpd != null && dhl != null) {
    if (closeCall) return { kind: 'close', dpd, dhl };
    return { kind: 'both', dpd, dhl, cheapest };
  }
  if (dpd != null) return { kind: 'dpdOnly', dpd, dhlStatus };
  if (dhl != null) return { kind: 'dhlOnly', dhl, dpdStatus };

  // Nothing priced.
  if (dpdStatus === 'Freight required' || dhlStatus === 'Freight required') {
    return { kind: 'freight' };
  }
  return { kind: 'none', product, dpdStatus, dhlStatus };
}

function notPricedReason(product) {
  if (product.carton && product.carton.l == null) return 'Carton dimensions outstanding.';
  if (product.weightKg == null) return 'Packed weight outstanding.';
  return '';
}

const DPD_CAVEAT = 'Indicative — DPD list price, energy surcharge not included. Not quotable.';

/* ============================================================
   RENDER
   ============================================================ */
function render() {
  const results = $('#results');
  results.textContent = '';

  const q = norm(state.query);
  let list = state.data.products.filter((p) =>
    state.range === 'All' ? true : p.range === state.range
  );

  if (q) {
    list = list
      .map((p) => ({ p, s: matchScore(p, q) }))
      .filter((x) => x.s >= 0)
      .sort((a, b) => b.s - a.s)
      .map((x) => x.p);
  }

  if (list.length === 0) {
    results.append(el('p', 'empty', 'No products match. Try a shorter code, e.g. "C43".'));
    $('#result-count').textContent = '';
    return;
  }

  const tpl = $('#card-template');
  list.forEach((product) => {
    results.append(buildCard(product, tpl));
  });

  const priceable = list.filter((p) => p.priceable).length;
  $('#result-count').textContent =
    `${list.length} product${list.length === 1 ? '' : 's'} · ${priceable} priced for ${state.destination}`;
}

function buildCard(product, tpl) {
  const node = tpl.content.firstElementChild.cloneNode(true);
  $('.card-model', node).textContent = product.model;

  // Badges
  const badges = $('.card-badges', node);
  badges.append(el('span', 'badge', product.group));
  if (product.kind === 'Non-TV') badges.append(el('span', 'badge', 'Non-TV'));
  if (product.range === 'Legacy range') badges.append(el('span', 'badge badge-legacy', 'Legacy'));
  else if (product.range === 'Current range') badges.append(el('span', 'badge badge-current', 'Current'));

  const lane = product.prices[state.destination];
  const s = laneState(product, lane);

  // Headline + detail
  $('.card-headline', node).append(buildHeadline(s));
  buildDetail($('.card-detail', node), product, lane, s);

  // Expand / collapse
  const toggle = () => {
    const detail = $('.card-detail', node);
    const open = detail.hidden;
    detail.hidden = !open;
    node.setAttribute('aria-expanded', String(open));
  };
  node.addEventListener('click', toggle);
  node.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); }
  });

  return node;
}

/* ---------- headline (the answer) ---------- */
function buildHeadline(s) {
  const box = el('div');

  if (s.kind === 'both') {
    const cheap = s.cheapest === 'DPD' ? s.dpd : s.dhl;
    box.className = s.cheapest === 'DPD' ? 'hl-dpd' : 'hl-dhl';
    box.append(el('div', 'hl-price', eur(cheap)));
    box.append(el('div', 'hl-carrier', s.cheapest));
    if (s.cheapest === 'DPD') box.append(el('span', 'hl-dpd-caveat', 'Indicative price'));
    return box;
  }

  if (s.kind === 'close') {
    const b = el('div');
    const tag = el('div', 'hl-status hl-close');
    tag.append(el('div', 'hl-close-label', 'Too close to call'));
    tag.append(el('div', null, `${eur(s.dpd)} DPD · ${eur(s.dhl)} DHL`));
    b.append(tag);
    return b;
  }

  if (s.kind === 'dhlOnly') {
    box.className = 'hl-dhl';
    box.append(el('div', 'hl-price', eur(s.dhl)));
    box.append(el('div', 'hl-carrier', 'DHL'));
    box.append(el('div', 'hl-note', 'DPD: no rate'));
    return box;
  }

  if (s.kind === 'dpdOnly') {
    box.className = 'hl-dpd';
    box.append(el('div', 'hl-price', eur(s.dpd)));
    box.append(el('div', 'hl-carrier', 'DPD'));
    box.append(el('span', 'hl-dpd-caveat', 'Indicative price'));
    return box;
  }

  if (s.kind === 'freight') {
    box.append(el('span', 'hl-status', 'Pallet freight — not a parcel'));
    return box;
  }

  // none
  const reason = notPricedReason(s.product);
  box.append(el('span', 'hl-status', reason ? 'Not priced' : 'No rate'));
  return box;
}

/* ---------- detail (expanded) ---------- */
function buildDetail(root, product, lane, s) {
  root.textContent = '';

  // Both carriers, always shown side by side when there's anything to show.
  if (['both', 'close', 'dhlOnly', 'dpdOnly'].includes(s.kind)) {
    const carriers = el('div', 'carriers');
    carriers.append(carrierBox('DPD', lane.dpd, lane.dpdStatus, s));
    carriers.append(carrierBox('DHL', lane.dhl, lane.dhlStatus, s));
    root.append(carriers);
  }

  // Contextual note.
  const note = detailNote(product, lane, s);
  if (note) root.append(note);

  // Specs.
  root.append(buildSpecs(product));
}

function carrierBox(name, price, status, s) {
  const box = el('div', 'carrier carrier-' + name.toLowerCase());
  box.append(el('div', 'carrier-name', name));
  if (price != null) {
    box.append(el('div', 'carrier-price', eur(price)));
    const isWinner =
      (s.kind === 'both' && s.cheapest === name) ||
      (s.kind === 'dhlOnly' && name === 'DHL') ||
      (s.kind === 'dpdOnly' && name === 'DPD');
    if (isWinner) box.append(el('div', 'carrier-win', 'Cheapest'));
  } else {
    box.append(el('div', 'carrier-price is-status', status || 'no rate'));
  }
  return box;
}

function detailNote(product, lane, s) {
  if (s.kind === 'close') {
    const n = el('div', 'detail-note note-close');
    n.textContent =
      `DPD is cheaper here by less than ${DPD_ENERGY_PCT}%, which is inside the margin of error on the ` +
      `DPD figure (its energy surcharge is set to zero). Treat this as too close to call and confirm before quoting.`;
    return n;
  }
  if (s.kind === 'dpdOnly' || (s.kind === 'both' && s.cheapest === 'DPD')) {
    const n = el('div', 'detail-note note-dpd');
    n.textContent = DPD_CAVEAT;
    return n;
  }
  if (s.kind === 'dhlOnly') {
    const n = el('div', 'detail-note note-plain');
    n.textContent =
      state.destination === 'Germany'
        ? 'DPD has no rate for Germany — the domestic German rate card has not been loaded.'
        : 'DPD has no rate for this lane. The DHL price stands.';
    return n;
  }
  if (s.kind === 'freight') {
    const n = el('div', 'detail-note note-plain');
    n.textContent = 'This unit is outside parcel limits. It must move as pallet freight, quoted separately.';
    return n;
  }
  if (s.kind === 'none') {
    const reason = notPricedReason(product);
    const n = el('div', 'detail-note note-plain');
    let txt = reason ? 'Not priced — ' + reason : 'No carrier rate is available for this lane.';
    if (product.notes) txt += ' ' + product.notes;
    n.textContent = txt;
    return n;
  }
  // both, DHL cheapest — a short reassurance is unnecessary; add notes if any.
  if (product.notes) {
    const n = el('div', 'detail-note note-plain');
    n.textContent = product.notes;
    return n;
  }
  return null;
}

function buildSpecs(product) {
  const specs = el('dl', 'specs');
  const add = (label, value) => {
    const s = el('div', 'spec');
    s.append(el('dt', null, label));
    s.append(el('dd', null, value));
    specs.append(s);
  };
  const c = product.carton || {};
  const hasCarton = c.l != null;
  add('Carton (L×W×H)', hasCarton ? `${c.l} × ${c.w} × ${c.h} cm` : 'outstanding');
  add('Girth', hasCarton && c.girth != null ? c.girth + ' cm' : '—');
  add('Packed weight', product.weightKg != null ? product.weightKg + ' kg' : 'outstanding');
  add('DHL service', product.dhlService || '—');
  return specs;
}

/* ============================================================
   ABOUT / META
   ============================================================ */
function populateAbout() {
  const m = state.data.meta || {};

  $('#brand-meta').textContent =
    `${m.currency || 'EUR'} · VAT ${m.vat || 'excluded'} · from ${m.origin || 'EDC'}`;

  const facts = $('#about-facts');
  facts.textContent = '';
  const fact = (label, value) => {
    if (value == null) return;
    const d = el('div');
    d.append(el('dt', null, label));
    d.append(el('dd', null, String(value)));
    facts.append(d);
  };
  fact('Currency', m.currency);
  fact('VAT', m.vat);
  fact('Origin', m.origin);
  fact('Products', m.productCount);
  fact('Priceable', m.priceableCount);
  fact('Generated', m.generated);

  const caveats = $('#about-caveats');
  caveats.textContent = '';
  (m.caveats || []).forEach((c) => caveats.append(el('li', null, c)));

  $('#about-foot').textContent =
    `Source: ${m.source || 'workbook'}. Generated ${m.generated || ''}. ` +
    `The workbook is the single source of truth; this page only looks values up.`;
}

/* ---------- go ---------- */
initAuth();
