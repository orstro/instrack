/** InstaTrack UI controller. */

import {
  compareScans,
  deltaClass,
  describeChange,
  formatDate,
  formatDateTime,
  formatDelta,
  formatNumber,
} from './comparison.js?v=12';
import {
  clearHistory,
  deleteAccount,
  getAccounts,
  getAllScans,
  getScansForAccount,
  saveScan,
} from './database.js?v=12';
import {
  ApiError,
  DEFAULT_API_BASE,
  checkApiStatus,
  clearApiBaseUrl,
  contributeSnapshot,
  getApiBaseUrl,
  normalizeManualEntry,
  scanAccount,
  setApiBaseUrl,
  validateUsername,
} from './instagram-api.js?v=12';
import { destroyChart, renderFollowersChart } from './charts.js?v=12';

const $ = (id) => document.getElementById(id);
const el = {
  dashboardView: $('dashboardView'),
  accountView: $('accountView'),
  scanForm: $('scanForm'),
  usernameInput: $('usernameInput'),
  scanButton: $('scanButton'),
  scanSpinner: $('scanSpinner'),
  scanButtonLabel: $('scanButtonLabel'),
  formError: $('formError'),
  scanStatus: $('scanStatus'),
  manualPanel: $('manualPanel'),
  manualForm: $('manualForm'),
  manualUsername: $('manualUsername'),
  manualFollowers: $('manualFollowers'),
  manualFollowing: $('manualFollowing'),
  manualError: $('manualError'),
  scanResult: $('scanResult'),
  overviewCards: $('overviewCards'),
  overviewMeta: $('overviewMeta'),
  accountList: $('accountList'),
  accountsEmpty: $('accountsEmpty'),
  accountCount: $('accountCount'),
  recentChanges: $('recentChanges'),
  historyTable: $('historyTable'),
  historyEmpty: $('historyEmpty'),
  exportJsonBtn: $('exportJsonBtn'),
  exportCsvBtn: $('exportCsvBtn'),
  clearHistoryBtn: $('clearHistoryBtn'),
  backButton: $('backButton'),
  accountDetails: $('accountDetails'),
  accountHistory: $('accountHistory'),
  followersChart: $('followersChart'),
  chartNote: $('chartNote'),
  themeToggle: $('themeToggle'),
  apiSettingsBtn: $('apiSettingsBtn'),
  apiBanner: $('apiBanner'),
  apiBannerText: $('apiBannerText'),
  apiBannerConfigure: $('apiBannerConfigure'),
  apiDialog: $('apiDialog'),
  apiDialogForm: $('apiDialogForm'),
  apiDialogError: $('apiDialogError'),
  apiBaseUrlInput: $('apiBaseUrlInput'),
  apiSaveBtn: $('apiSaveBtn'),
  apiDefaultBtn: $('apiDefaultBtn'),
  apiCancelBtn: $('apiCancelBtn'),
  toast: $('toast'),
};

const state = {
  accounts: [],
  scans: [],
  history: new Map(),
  api: null,
  busy: false,
  scanController: null,
  toastTimer: null,
};

const HTML_ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (char) => HTML_ESCAPES[char]);
}

function showToast(message, isError = false) {
  clearTimeout(state.toastTimer);
  el.toast.textContent = message;
  el.toast.classList.toggle('is-error', isError);
  el.toast.hidden = false;
  state.toastTimer = setTimeout(() => { el.toast.hidden = true; }, 4200);
}

function showFormError(message) {
  el.formError.textContent = message;
  el.formError.hidden = false;
}

function clearFormError() {
  el.formError.textContent = '';
  el.formError.hidden = true;
}

function showManualError(message) {
  el.manualError.textContent = message;
  el.manualError.hidden = false;
}

function clearManualError() {
  el.manualError.textContent = '';
  el.manualError.hidden = true;
}

/** Free fallback: no provider, no credit, no payment — the visitor enters the numbers. */
function openFreeManualEntry(username) {
  if (!el.manualPanel) return;
  el.manualPanel.open = true;
  el.manualUsername.value = username;
  el.manualPanel.scrollIntoView({ behavior: 'smooth', block: 'center' });
  el.manualUsername.focus({ preventScroll: true });
}

function setBusy(busy, text = '') {
  state.busy = busy;
  el.scanButton.disabled = busy;
  el.scanSpinner.hidden = !busy;
  el.scanButtonLabel.textContent = busy ? 'Scanning…' : 'Scan account';
  el.scanStatus.hidden = !busy;
  el.scanStatus.textContent = busy ? text : '';
}

function avatarHtml(username, url, extraClass = '') {
  const safeName = esc(username);
  if (url) {
    // Instagram CDN sends Cross-Origin-Resource-Policy: same-origin, so the
    // browser cannot hotlink it. Fetch it through our Worker instead.
    const proxied = `${getApiBaseUrl()}/avatar?url=${encodeURIComponent(url)}`;
    return `<img class="avatar ${extraClass}" src="${esc(proxied)}" alt="${safeName} profile picture" referrerpolicy="no-referrer">`;
  }
  return `<div class="avatar avatar-placeholder ${extraClass}" aria-hidden="true">${esc(String(username).charAt(0).toUpperCase())}</div>`;
}

function deltaHtml(comparison, label) {
  return `<span class="delta ${deltaClass(comparison)}">${esc(label)} ${esc(formatDelta(comparison))}</span>`;
}

function metricHtml(label, value, comparison) {
  return `
    <div>
      <span class="metric-label">${esc(label)}</span>
      <span class="metric-value">${esc(formatNumber(value))}</span>
      <div class="account-changes">${deltaHtml(comparison, 'Change')}</div>
    </div>`;
}

function comparisonFor(username, scan) {
  const scans = state.history.get(username) || [];
  const index = scans.findIndex((item) => item.id === scan.id);
  if (index < 0) return null;
  return compareScans(index > 0 ? scans[index - 1] : null, scan);
}

async function refreshData() {
  const [accounts, scans] = await Promise.all([getAccounts(), getAllScans()]);
  state.accounts = accounts;
  state.scans = scans;

  const history = new Map();
  [...scans].reverse().forEach((scan) => {
    if (!history.has(scan.username)) history.set(scan.username, []);
    history.get(scan.username).push(scan);
  });
  state.history = history;
}

/* ---------- Dashboard rendering ---------- */

function renderOverview() {
  const latest = state.scans[0] || null;
  const comparison = latest ? comparisonFor(latest.username, latest) : null;

  el.overviewMeta.textContent = latest ? `Last scan ${formatDateTime(latest.scannedAt)}` : '';
  el.overviewCards.innerHTML = latest
    ? `
      <div class="stat-card">
        <span class="metric-label">Tracked accounts</span>
        <span class="metric-value">${esc(formatNumber(state.accounts.length))}</span>
        <div class="stat-sub">Saved in this browser</div>
      </div>
      <div class="stat-card">
        <span class="metric-label">Total scans</span>
        <span class="metric-value">${esc(formatNumber(state.scans.length))}</span>
        <div class="stat-sub">Across all accounts</div>
      </div>
      <div class="stat-card">
        <span class="metric-label">Latest followers</span>
        <span class="metric-value">${esc(formatNumber(latest.followers))}</span>
        <div class="stat-sub">@${esc(latest.username)} · ${esc(formatDelta(comparison?.followers))}</div>
      </div>`
    : `
      <div class="stat-card"><span class="metric-label">Tracked accounts</span><span class="metric-value">0</span><div class="stat-sub">Scan a username to begin</div></div>
      <div class="stat-card"><span class="metric-label">Total scans</span><span class="metric-value">0</span><div class="stat-sub">Nothing saved yet</div></div>
      <div class="stat-card"><span class="metric-label">Latest followers</span><span class="metric-value">—</span><div class="stat-sub">No data</div></div>`;
}

function renderAccounts() {
  el.accountCount.textContent = state.accounts.length
    ? `${state.accounts.length} ${state.accounts.length === 1 ? 'account' : 'accounts'}`
    : '';
  el.accountsEmpty.hidden = state.accounts.length > 0;
  el.accountList.innerHTML = state.accounts.map((account) => {
    const scans = state.history.get(account.username) || [];
    const latest = scans[scans.length - 1];
    const comparison = latest ? comparisonFor(account.username, latest) : null;
    return `
      <div class="account-item">
        <button class="account-card" type="button" data-open="${esc(account.username)}" aria-label="View details for ${esc(account.username)}">
          <div class="account-card-head">
            ${avatarHtml(account.username, account.profilePictureUrl)}
            <div>
              <div class="account-name">@${esc(account.username)}</div>
              <div class="account-sub">Last scanned ${esc(formatDateTime(latest?.scannedAt || account.lastScannedAt))}</div>
            </div>
          </div>
          <div class="account-metrics">
            <div><span class="metric-label">Followers</span><span class="metric-value">${esc(formatNumber(latest?.followers))}</span></div>
            <div><span class="metric-label">Following</span><span class="metric-value">${esc(formatNumber(latest?.following))}</span></div>
          </div>
          <div class="account-changes">
            ${deltaHtml(comparison?.followers, 'Followers')}
            ${deltaHtml(comparison?.following, 'Following')}
          </div>
        </button>
        <div class="card-actions"><button class="link-button" type="button" data-delete="${esc(account.username)}">Delete account</button></div>
      </div>`;
  }).join('');
}

function renderRecentChanges() {
  const rows = state.scans.slice(0, 6).map((scan) => {
    const comparison = comparisonFor(scan.username, scan);
    return `
      <div class="list-row">
        <div class="list-main">
          <div class="list-title">@${esc(scan.username)}</div>
          <div class="list-sub">${esc(formatDateTime(scan.scannedAt))}</div>
        </div>
        <div class="list-side">
          ${deltaHtml(comparison?.followers, 'Followers')}
          ${deltaHtml(comparison?.following, 'Following')}
        </div>
      </div>`;
  });

  el.recentChanges.innerHTML = rows.length
    ? rows.join('')
    : '<p class="muted" style="padding:14px 0;margin:0">Changes will appear here after your second scan of an account.</p>';
}

function renderHistory() {
  const empty = state.scans.length === 0;
  el.historyEmpty.hidden = !empty;
  el.historyTable.hidden = empty;
  if (empty) {
    el.historyTable.innerHTML = '';
    return;
  }

  el.historyTable.innerHTML = `
    <table>
      <thead><tr><th>Username</th><th>Scanned</th><th>Followers</th><th>Following</th><th>Followers change</th><th>Following change</th></tr></thead>
      <tbody>${state.scans.map((scan) => {
        const comparison = comparisonFor(scan.username, scan);
        return `
          <tr>
            <td><a href="#/account/${encodeURIComponent(scan.username)}">@${esc(scan.username)}</a></td>
            <td>${esc(formatDateTime(scan.scannedAt))}</td>
            <td>${esc(formatNumber(scan.followers))}</td>
            <td>${esc(formatNumber(scan.following))}</td>
            <td>${deltaHtml(comparison?.followers, '')}</td>
            <td>${deltaHtml(comparison?.following, '')}</td>
          </tr>`;
      }).join('')}</tbody>
    </table>`;
}

function renderScanResult(saved, comparison, result) {
  const isManual = result.source === 'manual';
  const notes = [];
  if (isManual) notes.push('Numbers entered manually from the Instagram profile — not fetched from the Meta API.');
  if (result.unavailable?.following) notes.push(result.unavailable.following);
  if (result.unavailable?.profilePicture) notes.push(result.unavailable.profilePicture);
  notes.push('Changes are numerical differences only, not a list of new followers.');
  if (result.source === 'own-account') {
    notes.push('Source: your connected professional account.');
  } else if (result.source === 'oomol') {
    notes.push('Source: live public profile lookup.');
  } else if (result.source === 'community-cache') {
    notes.push('Source: free shared snapshot contributed by the community.');
    if (result.retrievedAt) notes.push(`Snapshot taken: ${formatDateTime(result.retrievedAt)}.`);
  } else if (!isManual) {
    notes.push('Source: Meta Business Discovery public fields.');
  }

  el.scanResult.hidden = false;
  el.scanResult.innerHTML = `
    <div class="result-head">
      <div class="result-title">${avatarHtml(saved.username, saved.profilePictureUrl)} <span>@${esc(saved.username)}</span></div>
      <span class="muted">${isManual ? 'Saved' : 'Scanned'} ${esc(formatDateTime(saved.scannedAt))}</span>
    </div>
    <div class="result-metrics">
      ${metricHtml('Followers', saved.followers, comparison.followers)}
      ${metricHtml('Following', saved.following, comparison.following)}
    </div>
    <p class="result-note">${notes.map((note) => esc(note)).join(' ')}</p>`;
}

/* ---------- Details rendering ---------- */

function renderDetailHistory(scans) {
  const rows = [...scans].reverse().map((scan) => {
    const comparison = comparisonFor(scan.username, scan);
    return `
      <tr>
        <td>${esc(formatDateTime(scan.scannedAt))}</td>
        <td>${esc(formatNumber(scan.followers))}</td>
        <td>${esc(formatNumber(scan.following))}</td>
        <td>${deltaHtml(comparison?.followers, '')}</td>
        <td>${deltaHtml(comparison?.following, '')}</td>
      </tr>`;
  });

  el.accountHistory.innerHTML = `
    <table>
      <thead><tr><th>Scanned</th><th>Followers</th><th>Following</th><th>Followers change</th><th>Following change</th></tr></thead>
      <tbody>${rows.join('')}</tbody>
    </table>`;
}

function renderDetails(username) {
  const account = state.accounts.find((item) => item.username === username);
  const scans = state.history.get(username) || [];
  const latest = scans[scans.length - 1];
  const previous = scans.length > 1 ? scans[scans.length - 2] : null;
  const comparison = compareScans(previous, latest);

  if (!account || !latest) {
    el.accountDetails.innerHTML = '<div class="empty-state"><h3>Account not found</h3><p>This account is no longer in your history.</p></div>';
    el.accountHistory.innerHTML = '';
    return;
  }

  const notes = [];
  if (latest.source === 'manual') notes.push('Numbers entered manually from the Instagram profile — not fetched from the Meta API.');
  if (latest.unavailable?.following) notes.push(latest.unavailable.following);
  if (latest.unavailable?.profilePicture) notes.push(latest.unavailable.profilePicture);
  notes.push('Changes are numerical differences between saved scans, not a list of new followers.');

  el.accountDetails.innerHTML = `
    <div class="card detail-card">
      ${avatarHtml(username, latest.profilePictureUrl || account.profilePictureUrl, 'detail-avatar')}
      <div>
        <div class="detail-head">
          <div>
            <h1>@${esc(username)}</h1>
            <div class="account-sub">${latest.displayName ? esc(latest.displayName) + ' · ' : ''}Last scanned ${esc(formatDateTime(latest.scannedAt))}${account.firstScannedAt ? ` · Tracking since ${esc(formatDate(account.firstScannedAt))}` : ''}</div>
          </div>
          <div class="button-row">
            <button class="button button-secondary button-small" type="button" data-rescan="${esc(username)}">Scan again</button>
            <button class="button button-ghost button-small danger" type="button" data-delete="${esc(username)}">Delete</button>
          </div>
        </div>
        <div class="detail-metrics">
          <div><span class="metric-label">Followers</span><span class="metric-value">${esc(formatNumber(latest.followers))}</span><div class="account-changes">${deltaHtml(comparison.followers, 'Change')}</div></div>
          <div><span class="metric-label">Following</span><span class="metric-value">${esc(formatNumber(latest.following))}</span><div class="account-changes">${deltaHtml(comparison.following, 'Change')}</div></div>
          <div><span class="metric-label">Scans saved</span><span class="metric-value">${esc(formatNumber(scans.length))}</span><div class="stat-sub">${esc(describeChange(comparison.followers, 'Followers'))}</div></div>
        </div>
        <p class="detail-note">${notes.map((note) => esc(note)).join(' ')}</p>
      </div>
    </div>`;

  renderDetailHistory(scans);

  requestAnimationFrame(() => {
    const hasChart = renderFollowersChart(el.followersChart, scans);
    el.chartNote.hidden = hasChart;
    if (!hasChart) {
      el.chartNote.textContent = !window.Chart
        ? 'Chart library unavailable offline. Save more scans when online to see the graph.'
        : 'Save at least two scans with follower counts to see the chart.';
    }
  });
}

/* ---------- Routing ---------- */

function showDashboard() {
  el.dashboardView.hidden = false;
  el.accountView.hidden = true;
  destroyChart();
  renderOverview();
  renderAccounts();
  renderRecentChanges();
  renderHistory();
}

function showAccount(username) {
  if (!state.history.has(username)) {
    showToast('That account is not in your saved history.', true);
    location.hash = '#/';
    return;
  }
  el.dashboardView.hidden = true;
  el.accountView.hidden = false;
  renderDetails(username);
}

async function route() {
  await refreshData();
  const match = /^#\/account\/([^/]+)$/.exec(location.hash || '');
  if (match) {
    let username = match[1];
    try { username = decodeURIComponent(username); } catch { /* use raw value */ }
    showAccount(username);
  } else {
    showDashboard();
  }
}

/* ---------- Actions ---------- */

function apiErrorMessage(error) {
  const message = error?.message || 'Something went wrong.';
  const hint = error instanceof ApiError && error.hint ? ` ${error.hint}` : '';
  return `${message}${hint}`;
}

async function persistScan(result) {
  const previousScans = await getScansForAccount(result.username);
  const saved = await saveScan(result);
  const comparison = compareScans(previousScans[previousScans.length - 1] || null, saved);

  await refreshData();
  renderScanResult(saved, comparison, result);
  showToast(`Saved scan for @${saved.username}`);
  el.usernameInput.value = '';

  // Share this snapshot with future visitors. Best-effort only: a failed
  // contribution must never stop the scan from being saved locally.
  if (result.source !== 'community-cache') {
    contributeSnapshot(result).catch(() => {});
  }

  if (el.accountView.hidden === false) {
    renderDetails(saved.username);
  } else {
    renderOverview();
    renderAccounts();
    renderRecentChanges();
    renderHistory();
  }
}

async function runScan(input) {
  if (state.busy) return;

  const validation = validateUsername(input);
  if (!validation.ok) {
    showFormError(validation.error);
    showToast(validation.error, true);
    el.usernameInput.focus();
    return;
  }

  clearFormError();
  state.scanController = new AbortController();
  setBusy(true, `Looking up @${validation.username}…`);

  try {
    const result = await scanAccount(validation.username, state.scanController.signal);
    await persistScan(result);
  } catch (error) {
    const message = apiErrorMessage(error);
    showFormError(message);
    showToast(message, true);
    if (error?.code === 'API_NOT_CONFIGURED' || error?.code === 'AUTH_ERROR') {
      refreshApiStatus();
    }
    if (error?.code === 'OOMOL_INSUFFICIENT_CREDIT') {
      openFreeManualEntry(validation.username);
    }
  } finally {
    state.scanController = null;
    setBusy(false);
  }
}

async function runManualEntry() {
  clearManualError();
  try {
    const result = normalizeManualEntry({
      username: el.manualUsername.value,
      followers: el.manualFollowers.value,
      following: el.manualFollowing.value,
    });
    await persistScan(result);
    el.manualFollowers.value = '';
    el.manualFollowing.value = '';
  } catch (error) {
    const message = error?.message || 'Could not save the entry.';
    showManualError(message);
    showToast(message, true);
  }
}

async function confirmDelete(username) {
  if (!window.confirm(`Delete @${username} and all of its saved scans?`)) return;
  try {
    await deleteAccount(username);
    await refreshData();
    showToast(`Deleted @${username}`);
    await route();
  } catch (error) {
    showToast(error?.message || 'Could not delete the account.', true);
  }
}

async function confirmClear() {
  if (!state.scans.length) {
    showToast('There is no history to clear.');
    return;
  }
  if (!window.confirm('Delete all saved accounts and scans? This cannot be undone.')) return;
  try {
    await clearHistory();
    await refreshData();
    el.scanResult.hidden = true;
    showToast('History cleared');
    await route();
  } catch (error) {
    showToast(error?.message || 'Could not clear history.', true);
  }
}

function downloadBlob(content, filename, mime) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function exportJson() {
  if (!state.accounts.length) {
    showToast('There is no history to export.');
    return;
  }
  const payload = {
    app: 'InstaTrack',
    version: 1,
    exportedAt: new Date().toISOString(),
    accounts: state.accounts.map((account) => ({
      ...account,
      scans: state.history.get(account.username) || [],
    })),
  };
  downloadBlob(JSON.stringify(payload, null, 2), 'instrack-history.json', 'application/json');
  showToast('JSON export downloaded');
}

function csvCell(value) {
  const text = value === null || value === undefined ? '' : String(value);
  return `"${text.replace(/"/g, '""')}"`;
}

function exportCsv() {
  if (!state.scans.length) {
    showToast('There is no history to export.');
    return;
  }
  const header = ['username', 'scannedAt', 'followers', 'following', 'profilePictureUrl', 'source', 'followersChange', 'followingChange'];
  const lines = [header.map(csvCell).join(',')];

  state.scans.slice().reverse().forEach((scan) => {
    const comparison = comparisonFor(scan.username, scan);
    lines.push([
      scan.username,
      scan.scannedAt,
      scan.followers ?? '',
      scan.following ?? '',
      scan.profilePictureUrl ?? '',
      scan.source,
      comparison?.followers?.delta ?? '',
      comparison?.following?.delta ?? '',
    ].map(csvCell).join(','));
  });

  downloadBlob(`\uFEFF${lines.join('\r\n')}`, 'instrack-history.csv', 'text/csv;charset=utf-8');
  showToast('CSV export downloaded');
}

/* ---------- Settings, theme and status ---------- */

function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  el.themeToggle.setAttribute('aria-label', theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode');
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', theme === 'dark' ? '#101012' : '#fafafa');
  try { localStorage.setItem('instrack.theme', theme); } catch { /* storage disabled */ }
}

function initTheme() {
  let theme = 'light';
  try {
    theme = localStorage.getItem('instrack.theme')
      || (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  } catch { /* storage disabled */ }
  applyTheme(theme);
}

async function refreshApiStatus() {
  const status = await checkApiStatus();
  state.api = status;
  const ready = Boolean(status.ok && status.configured);
  el.apiBanner.hidden = ready;
  // Keep the config entry point available: the unreachable-backend message
  // tells visitors to check their Worker URL, so the control must be visible.
  el.apiSettingsBtn.hidden = false;
  el.apiBannerConfigure.hidden = ready;
  if (!ready) {
    el.apiBannerText.textContent = !status.ok
      ? `The lookup service is unreachable: ${status.message || 'Try again in a moment.'}`
      : (status.message || 'The lookup service is not configured yet.');
  }
  el.apiSettingsBtn.title = ready
    ? `Lookup connected (${status.provider})`
    : 'Lookup settings';
}

function openApiDialog() {
  el.apiDialogError.hidden = true;
  const base = getApiBaseUrl();
  el.apiBaseUrlInput.value = base === DEFAULT_API_BASE ? '' : base;
  if (typeof el.apiDialog.showModal === 'function') el.apiDialog.showModal();
  else el.apiDialog.setAttribute('open', '');
  el.apiBaseUrlInput.focus();
}

function closeApiDialog() {
  if (typeof el.apiDialog.close === 'function') el.apiDialog.close();
  else el.apiDialog.removeAttribute('open');
}

function bindEvents() {
  el.scanForm.addEventListener('submit', (event) => {
    event.preventDefault();
    runScan(el.usernameInput.value);
  });

  el.manualForm.addEventListener('submit', (event) => {
    event.preventDefault();
    runManualEntry();
  });

  document.addEventListener('click', (event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;

    const openButton = target.closest('[data-open]');
    if (openButton) {
      location.hash = `#/account/${encodeURIComponent(openButton.dataset.open)}`;
      return;
    }

    const deleteButton = target.closest('[data-delete]');
    if (deleteButton) {
      confirmDelete(deleteButton.dataset.delete);
      return;
    }

    const rescanButton = target.closest('[data-rescan]');
    if (rescanButton) {
      runScan(rescanButton.dataset.rescan);
    }
  });

  el.backButton.addEventListener('click', () => { location.hash = '#/'; });
  el.themeToggle.addEventListener('click', () => {
    applyTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark');
  });
  el.exportJsonBtn.addEventListener('click', exportJson);
  el.exportCsvBtn.addEventListener('click', exportCsv);
  el.clearHistoryBtn.addEventListener('click', confirmClear);

  el.apiSettingsBtn.addEventListener('click', openApiDialog);
  el.apiBannerConfigure.addEventListener('click', openApiDialog);
  el.apiCancelBtn.addEventListener('click', closeApiDialog);
  el.apiDefaultBtn.addEventListener('click', () => {
    clearApiBaseUrl();
    closeApiDialog();
    showToast('Using the default backend');
    refreshApiStatus();
  });
  el.apiDialogForm.addEventListener('submit', (event) => {
    event.preventDefault();
    try {
      setApiBaseUrl(el.apiBaseUrlInput.value);
      closeApiDialog();
      showToast('Backend URL saved');
      refreshApiStatus();
    } catch (error) {
      el.apiDialogError.textContent = error.message;
      el.apiDialogError.hidden = false;
    }
  });

  window.addEventListener('hashchange', () => { route(); });
}

async function init() {
  initTheme();
  bindEvents();
  try {
    await refreshData();
  } catch (error) {
    showToast(error?.message || 'Could not open local storage.', true);
  }
  await route();
  refreshApiStatus();
}

init();
