const DISPLAY_COLUMNS = [
  'IMO',
  'Vessel Name',
  'ETA',
  'Dest.',
  'Dest. Country',
  'Dead Weight',
  'Ship Type',
  'Flag',
];

const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const DEFAULT_IMOS = [
  9811000,
  9619907,
  9703291,
  9776418,
  9863297,
  9893890,
  9839430,
  9776171,
  9795610,
  9778791,
];

const ADMIN_STORAGE_KEY = 'vta_remote_admin_v1';
const LOCAL_AUTH_KEY = 'vta_local_auth_v1';

const state = {
  isLocalServer: false,
  localLoggedIn: false,
  remoteAdmin: null, // { repo, token, publicRepo } stored ONLY in user's browser localStorage
  snapshots: [],
  history: [],
  historyFilter: 'all',
  settings: {},
  payload: { mode: 'aisData', imo: [...DEFAULT_IMOS] },
  defaultImos: [...DEFAULT_IMOS],
  schedule: {
    enabled: true,
    mode: 'interval',
    intervalMinutes: 60,
    dailyTimes: ['08:00'],
    daysOfWeek: [0, 1, 2, 3, 4, 5, 6],
    timeZone: 'America/New_York',
  },
  timer: null,
  env: {},
  headers: [],
  rows: [],
  displayedVessels: [],
  snapshotMeta: null,
  countryLookup: [],
  portExclusionsActive: true,
  dateFiltersActive: true,
  activeSourceLabel: 'None',
  activeFile: '',
  sortCol: null,
  sortAsc: true,
  configFiles: [],
  activeConfigName: '',
  activeConfigData: null,
  activeConfigRaw: '',
  configViewMode: 'friendly',
  configPage: 1,
  configPageSize: 100,
  configSortCol: null,
  configSortAsc: true,
  configColFilters: {},
  sessionImos: null, // temporary in-memory IMO override for Fetch Now (does not overwrite config/payload.json)
  sessionImosText: null,
};

const el = (id) => document.getElementById(id);

function showToast(message, type = 'info') {
  const toast = el('toast');
  toast.textContent = message;
  toast.className = 'toast';
  if (type === 'error') toast.classList.add('toast-error');
  if (type === 'ok') toast.classList.add('toast-ok');
  clearTimeout(showToast._timer);
  showToast._timer = setTimeout(() => toast.classList.add('hidden'), 6000);
}

let fetchLoadingInterval = null;

function setFetchLoading(active, { label = 'Fetching AIS data...', buttonEl = null, buttonText = 'Fetching...', restoreText = null } = {}) {
  const banner = el('globalFetchBanner');
  const overlay = el('tableLoadingOverlay');
  clearInterval(fetchLoadingInterval);
  fetchLoadingInterval = null;

  if (active) {
    const startMs = Date.now();
    const updateElapsed = () => {
      const secs = ((Date.now() - startMs) / 1000).toFixed(1);
      el('globalFetchElapsed').textContent = `${secs}s`;
      el('tableLoadingElapsed').textContent = `Elapsed: ${secs}s`;
    };
    el('globalFetchLabel').textContent = label;
    el('tableLoadingLabel').textContent = label;
    updateElapsed();
    banner.classList.remove('hidden');
    overlay.classList.remove('hidden');
    fetchLoadingInterval = setInterval(updateElapsed, 100);
    if (buttonEl) {
      buttonEl.disabled = true;
      buttonEl.classList.add('btn-loading');
      buttonEl.textContent = buttonText;
    }
  } else {
    banner.classList.add('hidden');
    overlay.classList.add('hidden');
    if (buttonEl) {
      buttonEl.disabled = false;
      buttonEl.classList.remove('btn-loading');
      if (restoreText !== null) buttonEl.textContent = restoreText;
    }
  }
}

function switchTab(tabName) {
  document.querySelectorAll('.tab').forEach((t) => {
    const active = t.dataset.tab === tabName;
    t.classList.toggle('active', active);
    t.setAttribute('aria-selected', active ? 'true' : 'false');
  });
  document.querySelectorAll('.tab-panel').forEach((p) => {
    p.classList.toggle('active', p.id === `tab-${tabName}`);
  });
  if (tabName === 'configs' && !state.activeConfigName && state.configFiles.length > 0) {
    loadConfigFile(state.configFiles[0].name);
  }
}

function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\r' && text[i + 1] === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
      i++;
    } else if (ch === '\n' || ch === '\r') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }

  const nonEmpty = rows.filter((r) => r.some((c) => c.trim() !== ''));
  if (!nonEmpty.length) return { headers: [], rows: [] };
  const headers = nonEmpty[0];
  const dataRows = nonEmpty.slice(1).map((r) => {
    const obj = {};
    headers.forEach((h, idx) => {
      obj[h] = r[idx] ?? '';
    });
    return obj;
  });
  return { headers, rows: dataRows };
}

function toCsv(headers, rows) {
  const escape = (val) => {
    const str = val === null || val === undefined ? '' : String(val);
    return /[",\r\n]/.test(str) ? `"${str.replace(/"/g, '""')}"` : str;
  };
  const lines = [headers.map(escape).join(',')];
  for (const row of rows) {
    lines.push(headers.map((h) => escape(row[h])).join(','));
  }
  return `${lines.join('\r\n')}\r\n`;
}

function toTsv(headers, rows) {
  const clean = (val) =>
    val === null || val === undefined ? '' : String(val).replace(/\t/g, ' ').replace(/\r?\n/g, ' ');
  const lines = [headers.map(clean).join('\t')];
  for (const row of rows) {
    lines.push(headers.map((h) => clean(row[h])).join('\t'));
  }
  return lines.join('\n');
}

function formatEtaDate(dateInput, timeZone = state.schedule?.timeZone || 'America/New_York') {
  if (!dateInput || dateInput === 'N/A') return 'N/A';
  const dt = dateInput instanceof Date ? dateInput : new Date(dateInput);
  if (Number.isNaN(dt.getTime())) return 'N/A';
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone,
      day: 'numeric',
      month: 'numeric',
      year: 'numeric',
    }).formatToParts(dt);
    const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
    const day = Number(map.day);
    const monthName = SHORT_MONTHS[Number(map.month) - 1];
    if (!day || !monthName || !map.year) return 'N/A';
    return `${day}-${monthName}-${map.year}`;
  } catch {
    return `${dt.getDate()}-${SHORT_MONTHS[dt.getMonth()]}-${dt.getFullYear()}`;
  }
}

function lookupCountryCode(portCountry) {
  if (!portCountry || portCountry === 'N/A') return 'N/A';
  const lower = String(portCountry).toLowerCase();
  const entry = state.countryLookup.find(
    (c) => String(c.CountryFullName || '').toLowerCase() === lower
  );
  return entry ? entry.CountryCode : 'N/A';
}

function mapVesselToTableRow(vessel, timeZone) {
  return {
    IMO: vessel?.aisStatic?.imo || 'N/A',
    'Vessel Name': vessel?.aisStatic?.name || 'Unknown Vessel',
    ETA: formatEtaDate(vessel?.aisVoyage?.eta, timeZone),
    'Dest.': vessel?.voyageDetails?.destination || 'N/A',
    'Dest. Country': vessel?.voyageDetails?.portCountry || 'N/A',
    'Dead Weight':
      vessel?.vesselDetails?.deadWeight != null && vessel?.vesselDetails?.deadWeight !== ''
        ? vessel.vesselDetails.deadWeight
        : 'N/A',
    'Ship Type': vessel?.vesselDetails?.shipType || 'N/A',
    Flag: vessel?.aisStatic?.flag || 'N/A',
    _rawEta: vessel?.aisVoyage?.eta || '',
  };
}

function parseSortableEta(val) {
  if (!val || val === 'N/A') return Number.NaN;
  const ts = new Date(val).getTime();
  return Number.isNaN(ts) ? Number.NaN : ts;
}

function getVisibleRows() {
  const query = el('searchInput').value.trim().toLowerCase();
  let filtered = state.rows;
  if (query) {
    filtered = state.rows.filter((row) =>
      state.headers.some((h) => String(row[h] ?? '').toLowerCase().includes(query))
    );
  }
  if (state.sortCol) {
    const col = state.sortCol;
    const dir = state.sortAsc ? 1 : -1;
    filtered = [...filtered].sort((a, b) => {
      if (col === 'ETA') {
        const tsA = parseSortableEta(a._rawEta || a[col]);
        const tsB = parseSortableEta(b._rawEta || b[col]);
        const valA = Number.isNaN(tsA) ? (dir > 0 ? Infinity : -Infinity) : tsA;
        const valB = Number.isNaN(tsB) ? (dir > 0 ? Infinity : -Infinity) : tsB;
        return (valA - valB) * dir;
      }
      if (col === 'IMO' || col === 'Dead Weight') {
        const rawA = a[col];
        const rawB = b[col];
        const numA = rawA !== '' && rawA !== 'N/A' && rawA != null ? Number(rawA) : -1;
        const numB = rawB !== '' && rawB !== 'N/A' && rawB != null ? Number(rawB) : -1;
        if (!Number.isNaN(numA) && !Number.isNaN(numB)) {
          return (numA - numB) * dir;
        }
      }
      const av = a[col] ?? '';
      const bv = b[col] ?? '';
      const an = Number(av);
      const bn = Number(bv);
      if (av !== '' && bv !== '' && !Number.isNaN(an) && !Number.isNaN(bn)) {
        return (an - bn) * dir;
      }
      return String(av).toLowerCase().localeCompare(String(bv).toLowerCase()) * dir;
    });
  }
  return filtered;
}

async function copyTextToClipboard(text, successMsg) {
  try {
    await navigator.clipboard.writeText(text);
    showToast(successMsg, 'ok');
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try {
      document.execCommand('copy');
      showToast(successMsg, 'ok');
    } catch {
      showToast('Failed to copy to clipboard.', 'error');
    } finally {
      document.body.removeChild(ta);
    }
  }
}

function copyMainTable(isFiveCols = false) {
  const visible = getVisibleRows();
  if (!visible.length) {
    showToast('No visible rows to copy.', 'error');
    return;
  }
  const headers = isFiveCols
    ? ['IMO', 'Vessel Name', 'ETA', 'Destination', 'Country Code']
    : [
        'IMO',
        'Vessel Name',
        'ETA',
        'Destination',
        'Country Code',
        'Dest. Country',
        'Deadweight',
        'Ship Type',
        'Flag',
        'ETA String',
      ];
  const rows = visible.map((row) => {
    const imo = String(row.IMO ?? row['aisStatic.imo'] ?? 'N/A');
    const name = String(row['Vessel Name'] ?? row['aisStatic.name'] ?? 'Unknown Vessel');
    const eta = String(row.ETA ?? formatEtaDate(row['aisVoyage.eta']));
    const dest = String(row['Dest.'] ?? row['voyageDetails.destination'] ?? 'N/A');
    const portCountry = String(row['Dest. Country'] ?? row['voyageDetails.portCountry'] ?? 'N/A');
    const countryCode = lookupCountryCode(portCountry);
    if (isFiveCols) {
      return [imo, name, eta, dest, countryCode];
    }
    const dwt = String(row['Dead Weight'] ?? 'N/A');
    const shipType = String(row['Ship Type'] ?? 'N/A');
    const flag = String(row.Flag ?? 'N/A');
    const etaString = String(row._rawEta || row['aisVoyage.eta'] || '');
    return [imo, name, eta, dest, countryCode, portCountry, dwt, shipType, flag, etaString];
  });
  const content = [headers.join('\t'), ...rows.map((r) => r.join('\t'))].join('\n');
  copyTextToClipboard(
    content,
    `${visible.length} rows (${isFiveCols ? '5 cols' : 'full table'}) copied to clipboard.`
  );
}

function copyMainImos() {
  const visible = getVisibleRows();
  const validImos = visible
    .map((r) => r.IMO ?? r['aisStatic.imo'])
    .filter((imo) => imo != null && String(imo) !== '' && String(imo) !== 'N/A');
  if (!validImos.length) {
    showToast('No valid IMOs to copy.', 'error');
    return;
  }
  copyTextToClipboard(validImos.join('\n'), `${validImos.length} IMOs copied to clipboard.`);
}

function copyExcludedListTable(list, label, isBadData = false) {
  if (!list || !list.length) {
    showToast(`No ${label} vessels to copy.`, 'info');
    return;
  }
  const tz = state.snapshotMeta?.timeZone || state.schedule?.timeZone || 'America/New_York';
  const headers = isBadData
    ? ['IMO', 'Vessel Name', 'Destination', 'Country', 'ETA String']
    : ['IMO', 'Vessel Name', 'ETA', 'Destination', 'Country', 'ETA String'];
  const rows = list.map((v) =>
    isBadData
      ? [
          String(v.imo ?? v.aisStatic?.imo ?? 'N/A'),
          v.vesselName ?? v.aisStatic?.name ?? 'Unknown Vessel',
          v.destination ?? v.voyageDetails?.destination ?? 'N/A',
          v.country ?? v.voyageDetails?.portCountry ?? 'N/A',
          String(v.eta ?? v.aisVoyage?.eta ?? ''),
        ]
      : [
          String(v.imo ?? 'N/A'),
          v.vesselName || 'Unknown Vessel',
          formatEtaDate(v.eta, tz),
          v.destination || 'N/A',
          v.country || 'N/A',
          v.eta != null ? String(v.eta) : '',
        ]
  );
  const content = [headers.join('\t'), ...rows.map((r) => r.join('\t'))].join('\n');
  copyTextToClipboard(content, `${list.length} ${label} vessels copied to clipboard.`);
}

function copyExcludedListImos(list, label) {
  const validImos = (list || [])
    .map((v) => v.imo ?? v.aisStatic?.imo)
    .filter((imo) => imo != null && String(imo) !== '' && String(imo) !== 'N/A');
  if (!validImos.length) {
    showToast(`No ${label} IMOs to copy.`, 'info');
    return;
  }
  copyTextToClipboard(validImos.join('\n'), `${validImos.length} ${label} IMOs copied to clipboard.`);
}

function recomputePipelineView() {
  const meta = state.snapshotMeta;
  const bar = el('pipelineBar');
  const aisPanel = el('aisExclusionsPanel');
  if (!meta || !Array.isArray(meta.validVessels)) {
    bar.classList.add('hidden');
    aisPanel.classList.add('hidden');
    return;
  }

  bar.classList.remove('hidden');
  const tz = meta.timeZone || state.schedule?.timeZone || 'America/New_York';
  const isAisData = meta.dataFetchType === 'aisData' || meta.mode === 'aisData';

  const portExcluded =
    isAisData && state.portExclusionsActive ? (meta.exclusions?.portExcluded || []) : [];
  const dateExcluded =
    isAisData && state.dateFiltersActive ? (meta.exclusions?.dateExcluded || []) : [];

  const portImos = new Set(portExcluded.map((v) => String(v.imo)));
  const dateImos = new Set(dateExcluded.map((v) => String(v.imo)));
  const mutualExcluded = portExcluded.filter((v) => dateImos.has(String(v.imo)));
  const allExcluded = new Set([...portImos, ...dateImos]);

  const displayed =
    allExcluded.size === 0
      ? meta.validVessels
      : meta.validVessels.filter((v) => !allExcluded.has(String(v.aisStatic?.imo ?? '')));

  state.displayedVessels = displayed;
  state.headers = [...DISPLAY_COLUMNS];
  state.rows = displayed.map((v) => mapVesselToTableRow(v, tz));

  const fetchTitle = isAisData ? 'AIS Data' : 'Vessel Positions';
  el('pipelineCountBadge').textContent = `${fetchTitle} (${displayed.length}/${meta.validVessels.length})`;
  const durEl = el('pipelineDurationBadge');
  if (typeof meta.aisDataDuration === 'number') {
    durEl.textContent = `${(meta.aisDataDuration / 1000).toFixed(2)}s`;
    durEl.classList.remove('hidden');
  } else {
    durEl.classList.add('hidden');
  }

  const badBtn = el('btnCopyBadData');
  badBtn.textContent = `Bad Removed: ${meta.validation?.badCount ?? 0}`;
  badBtn.title = meta.validation?.removedVesselsString || 'Copy auto-removed bad records';

  el('pipelinePortFixesBadge').textContent = `Port Fixes: ${meta.portLookup?.correctionsCount ?? 0}`;
  el('pipelinePortFixesBadge').title = `Source: ${meta.portLookup?.source || 'config/port-lookup.json'} (${meta.portLookup?.totalRules ?? 0} rules)`;

  const candCount = (meta.portLookupCandidates || []).length;
  el('btnCopyCandidates').textContent = `Candidates: ${candCount}`;

  const nfBtn = el('btnCopyNotFound');
  if (isAisData) {
    const nfCount = (meta.notFoundImos || []).length;
    nfBtn.textContent = `Not Found (${nfCount})`;
    nfBtn.classList.remove('hidden');
  } else {
    nfBtn.classList.add('hidden');
  }

  // AIS Port Excl. and AIS Date Filters checkboxes are ONLY available for AIS Data fetches
  if (isAisData) {
    aisPanel.classList.remove('hidden');

    el('chkPortExclusions').checked = state.portExclusionsActive;
    el('lblPortExclusions').textContent = `AIS Port Excl. (${meta.exclusions?.enabledPortRulesCount ?? 0})`;
    el('portExcludedCount').textContent = `${portExcluded.length} port exclusions`;
    el('portExclCopyActions').classList.toggle('hidden', !state.portExclusionsActive);

    el('chkDateFilters').checked = state.dateFiltersActive;
    el('dateExcludedCount').textContent = `${dateExcluded.length} date exclusions`;
    el('dateExclCopyActions').classList.toggle('hidden', !state.dateFiltersActive);

    const mutualGroup = el('mutualExclusionGroup');
    if (state.portExclusionsActive && state.dateFiltersActive) {
      mutualGroup.classList.remove('hidden');
      el('mutualExcludedCount').textContent = `Mutually excluded count ${mutualExcluded.length}`;
    } else {
      mutualGroup.classList.add('hidden');
    }
  } else {
    aisPanel.classList.add('hidden');
  }

  const warnEl = el('pipelineWarnings');
  if (Array.isArray(meta.firestoreWarnings) && meta.firestoreWarnings.length > 0) {
    warnEl.textContent = `Pipeline warnings: ${meta.firestoreWarnings.join(' · ')}`;
    warnEl.classList.remove('hidden');
  } else {
    warnEl.classList.add('hidden');
  }

  renderTable();
}

function formatRelativeTime(isoStr) {
  if (!isoStr) return '—';
  const diffSec = Math.max(0, Math.round((Date.now() - new Date(isoStr).getTime()) / 1000));
  if (diffSec < 60) return `${diffSec}s ago`;
  const diffMin = Math.round(diffSec / 60);
  if (diffMin < 60) return `${diffMin} min ago`;
  const diffHr = diffMin / 60;
  if (diffHr < 48) return `${diffHr.toFixed(1)} hr ago`;
  return `${(diffHr / 24).toFixed(1)} days ago`;
}

function formatIntervalMs(ms) {
  const mins = ms / 60000;
  if (mins < 1) return `${Math.round(ms / 1000)} sec`;
  if (mins < 120) return `${mins.toFixed(1)} min`;
  const hrs = mins / 60;
  if (hrs < 48) return `${hrs.toFixed(1)} hrs`;
  return `${(hrs / 24).toFixed(1)} days`;
}

function formatTriggerLabel(trigger) {
  const map = {
    github_schedule: 'GitHub Schedule',
    github_manual: 'GitHub Manual',
    github_actions: 'GitHub Actions',
    local_timer: 'Local Timer',
    local_manual: 'Local Manual',
    cli: 'CLI',
    github_or_prior: 'GitHub / Prior Run',
  };
  return map[trigger] || trigger || 'Unknown';
}

function isScheduledTrigger(trigger) {
  return trigger === 'github_schedule' || trigger === 'local_timer';
}

function renderHistory() {
  const runs = state.history || [];
  el('historyTabCount').textContent = String(runs.length);

  const total = runs.length;
  const okCount = runs.filter((r) => r.status === 'success').length;
  const nowMs = Date.now();
  const last24h = runs.filter((r) => nowMs - new Date(r.timestampIso).getTime() <= 86400000).length;
  const last7d = runs.filter((r) => nowMs - new Date(r.timestampIso).getTime() <= 7 * 86400000).length;

  el('histTotalRuns').textContent = String(total);
  el('histSuccessRate').textContent = total
    ? `${okCount}/${total} succeeded (${Math.round((okCount / total) * 100)}%)`
    : 'No runs yet';
  el('histLast24h').textContent = String(last24h);
  el('histLast7d').textContent = `${last7d} in last 7 days`;

  if (runs.length >= 2) {
    const times = runs
      .map((r) => new Date(r.timestampIso).getTime())
      .filter((t) => !Number.isNaN(t))
      .sort((a, b) => b - a);
    const gaps = [];
    for (let i = 0; i < times.length - 1; i++) {
      const gap = times[i] - times[i + 1];
      if (gap > 0) gaps.push(gap);
    }
    const avgMs = gaps.length ? gaps.reduce((a, b) => a + b, 0) / gaps.length : 0;
    el('histAvgInterval').textContent = avgMs ? `~${formatIntervalMs(avgMs)}` : '—';
  } else {
    el('histAvgInterval').textContent = total === 1 ? 'Need 2+ runs' : '—';
  }

  if (runs.length > 0) {
    const latest = runs[0];
    el('histLastRun').textContent =
      latest.timestampNy || formatDateInTz(latest.timestampIso, state.schedule.timeZone);
    el('histLastRunRel').textContent = `${formatRelativeTime(latest.timestampIso)} · ${formatTriggerLabel(latest.trigger)}`;
  } else {
    el('histLastRun').textContent = 'None yet';
    el('histLastRunRel').textContent = '—';
  }

  let filtered = runs;
  if (state.historyFilter === 'scheduled') {
    filtered = runs.filter((r) => isScheduledTrigger(r.trigger));
  } else if (state.historyFilter === 'manual') {
    filtered = runs.filter((r) => !isScheduledTrigger(r.trigger));
  } else if (state.historyFilter === 'error') {
    filtered = runs.filter((r) => r.status !== 'success');
  }

  const emptyEl = el('historyEmpty');
  const wrapEl = el('historyTableWrapper');
  const tbody = el('historyTableBody');

  if (!filtered.length) {
    emptyEl.classList.remove('hidden');
    wrapEl.classList.add('hidden');
    return;
  }

  emptyEl.classList.add('hidden');
  wrapEl.classList.remove('hidden');
  tbody.innerHTML = '';

  const frag = document.createDocumentFragment();
  for (const run of filtered) {
    const tr = document.createElement('tr');

    const tdTime = document.createElement('td');
    tdTime.textContent = run.timestampNy || formatDateInTz(run.timestampIso, state.schedule.timeZone);

    const tdRel = document.createElement('td');
    tdRel.textContent = formatRelativeTime(run.timestampIso);

    const tdStatus = document.createElement('td');
    const pill = document.createElement('span');
    pill.className = `pill ${run.status === 'success' ? 'pill-ok' : 'pill-danger'}`;
    pill.textContent = run.status === 'success' ? 'Success' : 'Error';
    if (run.error) pill.title = run.error;
    tdStatus.appendChild(pill);

    const tdTrigger = document.createElement('td');
    tdTrigger.textContent = formatTriggerLabel(run.trigger);

    const tdMode = document.createElement('td');
    tdMode.textContent = run.mode || 'aisData';

    const tdCount = document.createElement('td');
    tdCount.textContent = run.status === 'success' ? String(run.recordCount ?? 0) : '0';

    const tdDur = document.createElement('td');
    tdDur.textContent =
      typeof run.durationMs === 'number'
        ? run.durationMs >= 1000
          ? `${(run.durationMs / 1000).toFixed(1)}s`
          : `${run.durationMs}ms`
        : '—';

    const tdActions = document.createElement('td');
    const wrap = document.createElement('div');
    wrap.className = 'action-inline';

    if (run.file && run.fileAvailable !== false) {
      const openBtn = document.createElement('button');
      openBtn.type = 'button';
      openBtn.className = 'btn btn-secondary btn-sm';
      openBtn.textContent = 'Open CSV';
      openBtn.addEventListener('click', async () => {
        el('snapshotSelect').value = run.file;
        await loadSnapshot(run.file);
        switchTab('data');
      });
      wrap.appendChild(openBtn);
    } else if (run.file && run.fileAvailable === false) {
      const prunedPill = document.createElement('span');
      prunedPill.className = 'pill pill-muted';
      prunedPill.textContent = 'CSV Pruned';
      prunedPill.title = `${run.file} was removed by CSV house cleaning`;
      wrap.appendChild(prunedPill);
    } else if (run.error) {
      const errSpan = document.createElement('span');
      errSpan.className = 'muted';
      errSpan.textContent = run.error.slice(0, 80);
      wrap.appendChild(errSpan);
    }

    tdActions.appendChild(wrap);
    tr.append(tdTime, tdRel, tdStatus, tdTrigger, tdMode, tdCount, tdDur, tdActions);
    frag.appendChild(tr);
  }
  tbody.appendChild(frag);
}

function getGoogleSheetsTargetUrl() {
  const s = state.settings;
  if (s.googleSheetUrl) return s.googleSheetUrl;
  if (s.googleSheetId) return `https://docs.google.com/spreadsheets/d/${s.googleSheetId}/edit`;
  return 'https://sheets.new';
}

function openExportGoogleModal() {
  const visible = getVisibleRows();
  if (!state.headers.length || !visible.length) {
    showToast('Load a snapshot with data before exporting to Google Sheets.', 'error');
    return;
  }
  el('exportModalSummary').textContent = `Ready to export ${visible.length} row(s) × ${state.headers.length} column(s) from ${state.activeSourceLabel}.`;

  const hasApiSync =
    state.isLocalServer &&
    (Boolean(state.env.hasGoogleWebhook) ||
      Boolean(state.env.hasGoogleServiceAccount && state.settings.googleSheetId));
  el('btnExportDirectApi').disabled = !hasApiSync;
  el('exportApiHint').textContent = hasApiSync
    ? `Appends directly to tab "${state.settings.googleSheetTab || 'AISData'}" via your configured Google Sheets connection.`
    : 'Not configured yet — use options 1–3 above with zero setup, or configure a webhook later in Settings & Integration.';

  el('exportModalBackdrop').classList.remove('hidden');
}

function closeExportGoogleModal() {
  el('exportModalBackdrop').classList.add('hidden');
}

function triggerCsvDownload(headers, rows, filename) {
  const csv = toCsv(headers, rows);
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = filename;
  link.click();
  URL.revokeObjectURL(link.href);
}

function extractSheetId(urlOrId) {
  if (!urlOrId) return '';
  const match = urlOrId.match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/);
  return match ? match[1] : urlOrId.trim();
}

function formatDateInTz(isoStr, timeZone = 'America/New_York') {
  if (!isoStr) return '—';
  try {
    return new Intl.DateTimeFormat('en-US', {
      timeZone,
      month: 'short',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      timeZoneName: 'short',
    }).format(new Date(isoStr));
  } catch {
    return isoStr;
  }
}

function getLocalToUtcOffsetMinutes(timeZone = 'America/New_York', date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).formatToParts(date);
  const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  const hour = map.hour === '24' ? 0 : Number(map.hour);
  const asUtcMs = Date.UTC(
    Number(map.year),
    Number(map.month) - 1,
    Number(map.day),
    hour,
    Number(map.minute),
    Number(map.second)
  );
  const actualUtcMs = Date.UTC(
    date.getUTCFullYear(),
    date.getUTCMonth(),
    date.getUTCDate(),
    date.getUTCHours(),
    date.getUTCMinutes(),
    date.getUTCSeconds()
  );
  return Math.round((actualUtcMs - asUtcMs) / 60000);
}

function computeClientCronPreview(schedule) {
  if (!schedule.enabled) {
    return ['# Timer is OFF — GitHub Actions cron disabled (manual runs still work)'];
  }
  const days = schedule.daysOfWeek || [0, 1, 2, 3, 4, 5, 6];
  const daysField = days.length === 7 ? '*' : days.join(',');

  if (schedule.mode === 'interval') {
    const mins = Math.max(5, Number(schedule.intervalMinutes) || 60);
    if (mins < 60) return [`- cron: '*/${mins} * * * ${daysField}'`];
    const hrs = Math.max(1, Math.round(mins / 60));
    if (hrs === 1) return [`- cron: '17 * * * ${daysField}'`];
    return [hrs >= 24 ? `- cron: '17 0 * * ${daysField}'` : `- cron: '17 */${hrs} * * ${daysField}'`];
  }

  const offset = getLocalToUtcOffsetMinutes(schedule.timeZone || 'America/New_York');
  const lines = [];
  for (const t of schedule.dailyTimes || ['08:00']) {
    if (!/^\d{2}:\d{2}$/.test(t)) continue;
    const [hh, mm] = t.split(':').map(Number);
    const rawUtc = hh * 60 + mm + offset;
    const shift = Math.floor(rawUtc / 1440);
    const utcMins = ((rawUtc % 1440) + 1440) % 1440;
    const utcH = Math.floor(utcMins / 60);
    const utcM = utcMins % 60;
    const shiftedDays =
      days.length === 7 ? '*' : [...new Set(days.map((d) => ((d + shift) % 7 + 7) % 7))].sort().join(',');
    lines.push(`- cron: '${utcM} ${utcH} * * ${shiftedDays}'  # ${t} ${schedule.timeZone}`);
  }
  return lines.length ? lines : ['# Add at least one time'];
}

function describeClientSchedule(schedule) {
  if (!schedule.enabled) return 'Timer OFF (manual runs only)';
  const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const days = schedule.daysOfWeek || [0, 1, 2, 3, 4, 5, 6];
  const daysText = days.length === 7 ? 'Every day' : days.map((d) => dayNames[d]).join(', ');
  if (schedule.mode === 'interval') {
    const mins = Number(schedule.intervalMinutes) || 10;
    const unit = mins >= 60 && mins % 60 === 0 ? `${mins / 60} hr` : `${mins} min`;
    return `Every ${unit} (${daysText})`;
  }
  return `${daysText} at ${(schedule.dailyTimes || []).join(', ')}`;
}

function renderScheduleForm() {
  const s = state.schedule;
  el('timerEnabledToggle').checked = Boolean(s.enabled);
  el('timerToggleText').textContent = s.enabled ? 'Timer ON' : 'Timer OFF';
  el('scheduleControlsBody').classList.toggle('schedule-disabled', !s.enabled);

  el('modeIntervalBtn').classList.toggle('active', s.mode === 'interval');
  el('modeDailyBtn').classList.toggle('active', s.mode === 'daily');
  el('intervalSection').classList.toggle('hidden', s.mode !== 'interval');
  el('dailySection').classList.toggle('hidden', s.mode !== 'daily');

  el('intervalMinutesInput').value = s.intervalMinutes || 10;
  document.querySelectorAll('.chip[data-interval]').forEach((chip) => {
    chip.classList.toggle('active', Number(chip.dataset.interval) === Number(s.intervalMinutes));
  });

  el('dailyTzLabel').textContent = s.timeZone || 'America/New_York';
  el('scheduleTimeZoneSelect').value = s.timeZone || 'America/New_York';

  const retention = state.settings.maxSnapshotsToKeep ?? 2;
  el('maxSnapshotsInput').value = retention;
  document.querySelectorAll('.chip[data-retention]').forEach((chip) => {
    chip.classList.toggle('active', Number(chip.dataset.retention) === Number(retention));
  });

  const list = el('dailyTimesList');
  list.innerHTML = '';
  const times = s.dailyTimes && s.dailyTimes.length ? s.dailyTimes : ['08:00'];
  times.forEach((timeVal, idx) => {
    const row = document.createElement('div');
    row.className = 'time-row';
    const input = document.createElement('input');
    input.type = 'time';
    input.value = timeVal;
    input.addEventListener('change', (e) => {
      state.schedule.dailyTimes[idx] = e.target.value;
      updateCronPreviewOnly();
    });

    const removeBtn = document.createElement('button');
    removeBtn.type = 'button';
    removeBtn.className = 'btn btn-ghost';
    removeBtn.textContent = 'Remove';
    removeBtn.disabled = times.length <= 1;
    removeBtn.addEventListener('click', () => {
      state.schedule.dailyTimes.splice(idx, 1);
      renderScheduleForm();
    });

    row.appendChild(input);
    row.appendChild(removeBtn);
    list.appendChild(row);
  });

  document.querySelectorAll('#daysOfWeekRow .day-pill').forEach((btn) => {
    const day = Number(btn.dataset.day);
    btn.classList.toggle('active', (s.daysOfWeek || []).includes(day));
  });

  updateCronPreviewOnly();
  applyEditModeUi();
}

function getTimerActionLabel() {
  const mode = state.payload?.mode === 'userlist' ? 'userlist' : 'aisData';
  return mode === 'userlist' ? 'Downloading Vessel Positions' : 'Downloading AIS Data';
}

function updateCronPreviewOnly() {
  const s = state.schedule;
  el('cronPreview').textContent = computeClientCronPreview(s).join('\n');
  el('timerSummaryValue').textContent = `${getTimerActionLabel()} — ${describeClientSchedule(s)}`;
}

function renderTimerStatus() {
  const timer = state.timer;
  const enabled = timer ? timer.enabled : state.schedule.enabled;
  const summary = timer ? timer.summary : describeClientSchedule(state.schedule);
  const tz = state.schedule.timeZone || 'America/New_York';
  const actionLabel = getTimerActionLabel();

  const topBtn = el('timerBadgeBtn');
  if (timer?.isRunning) {
    topBtn.textContent = `${actionLabel}...`;
    topBtn.className = 'badge badge-btn badge-ok';
  } else {
    topBtn.textContent = enabled ? `${actionLabel} · ${summary}` : `Timer OFF · ${actionLabel} paused`;
    topBtn.className = `badge badge-btn ${enabled ? 'badge-ok' : 'badge-warn'}`;
  }

  el('kpiTimerStatus').textContent = timer?.isRunning
    ? `${actionLabel} now...`
    : enabled
      ? `${actionLabel} · ${summary}`
      : `Paused (${actionLabel} OFF)`;

  const pill = el('timerStatePill');
  pill.textContent = timer?.isRunning
    ? `${actionLabel}...`
    : enabled
      ? 'Running (ON)'
      : 'Paused (OFF)';
  pill.className = `pill ${enabled ? 'pill-ok' : 'pill-warn'}`;

  el('timerSummaryValue').textContent = enabled ? `${actionLabel} — ${summary}` : `Paused (${actionLabel} OFF)`;
  el('timerNextRunValue').textContent =
    enabled && timer?.nextRunAt ? formatDateInTz(timer.nextRunAt, tz) : 'Paused';

  if (timer?.lastAutoRunError) {
    el('timerLastRunValue').textContent = `Error: ${timer.lastAutoRunError}`;
  } else if (timer?.lastAutoRunAt) {
    el('timerLastRunValue').textContent = `${formatDateInTz(timer.lastAutoRunAt, tz)} (${timer.lastAutoRunFile || 'OK'})`;
  } else {
    el('timerLastRunValue').textContent = 'None yet this session';
  }
}

function renderTable() {
  const filtered = getVisibleRows();

  el('kpiRecords').textContent = String(filtered.length);
  el('kpiColumns').textContent = String(state.headers.length);
  el('kpiSource').textContent = state.activeSourceLabel;

  const emptyEl = el('tableEmpty');
  const wrapEl = el('tableWrapper');

  if (!state.headers.length) {
    emptyEl.classList.remove('hidden');
    wrapEl.classList.add('hidden');
    return;
  }

  emptyEl.classList.add('hidden');
  wrapEl.classList.remove('hidden');

  const thead = el('tableHead');
  thead.innerHTML = '';
  const trHead = document.createElement('tr');
  for (const header of state.headers) {
    const th = document.createElement('th');
    const indicator = state.sortCol === header ? (state.sortAsc ? ' ▲' : ' ▼') : '';
    th.textContent = `${header}${indicator}`;
    th.addEventListener('click', () => {
      if (state.sortCol === header) {
        state.sortAsc = !state.sortAsc;
      } else {
        state.sortCol = header;
        state.sortAsc = true;
      }
      renderTable();
    });
    trHead.appendChild(th);
  }
  thead.appendChild(trHead);

  const tbody = el('tableBody');
  tbody.innerHTML = '';
  const frag = document.createDocumentFragment();
  for (const row of filtered) {
    const tr = document.createElement('tr');
    for (const header of state.headers) {
      const td = document.createElement('td');
      td.textContent = row[header] ?? '';
      tr.appendChild(td);
    }
    frag.appendChild(tr);
  }
  tbody.appendChild(frag);
}

function updateSheetsUi() {
  const s = state.settings;
  const openBtn = el('btnOpenSheet');
  const sheetUrl =
    s.googleSheetUrl ||
    (s.googleSheetId ? `https://docs.google.com/spreadsheets/d/${s.googleSheetId}/edit` : '');

  if (sheetUrl) {
    openBtn.href = sheetUrl;
    openBtn.classList.remove('hidden');
  } else {
    openBtn.classList.add('hidden');
  }
}

function renderEnvStatus() {
  const list = el('envStatusList');
  if (!state.isLocalServer) {
    list.innerHTML = `
      <li><span>Mode</span><span class="pill pill-muted">Static GitHub Pages</span></li>
      <li><span>Secrets</span><span class="pill pill-muted">Managed in GitHub Settings</span></li>
    `;
    return;
  }

  const items = [
    ['VESSELTRACKER_API_KEY', state.env.hasApiKey],
    ['GOOGLE_SHEETS_WEBHOOK_URL', state.env.hasGoogleWebhook],
    ['GOOGLE_SERVICE_ACCOUNT_JSON', state.env.hasGoogleServiceAccount],
  ];

  list.innerHTML = items
    .map(
      ([name, ok]) =>
        `<li><span>${name}</span><span class="pill ${ok ? 'pill-ok' : 'pill-warn'}">${
          ok ? 'Configured' : 'Not set'
        }</span></li>`
    )
    .join('');
}

function populateSnapshotSelect() {
  const sel = el('snapshotSelect');
  sel.innerHTML = '';
  if (!state.snapshots.length) {
    const opt = document.createElement('option');
    opt.value = '';
    opt.textContent = 'No saved CSV snapshots yet';
    sel.appendChild(opt);
    return;
  }
  for (const snap of state.snapshots) {
    const opt = document.createElement('option');
    opt.value = snap.file;
    opt.textContent = snap.label || snap.file;
    sel.appendChild(opt);
  }
}

function applyDisplayColumns(parsedHeaders, parsedRows) {
  const tz = state.schedule?.timeZone || 'America/New_York';
  const rows = parsedRows.map((row) => {
    const rawEta = row._rawEta || row['ETA String'] || row['aisVoyage.eta'] || '';
    const rawEtaCell = row.ETA !== undefined && row.ETA !== '' ? row.ETA : formatEtaDate(rawEta, tz);
    const dwt = row['Dead Weight'] ?? row['Deadweight'] ?? row['vesselDetails.deadWeight'];
    return {
      IMO: row.IMO || row['aisStatic.imo'] || 'N/A',
      'Vessel Name': row['Vessel Name'] || row['aisStatic.name'] || 'Unknown Vessel',
      ETA: rawEtaCell || 'N/A',
      'Dest.': row['Dest.'] || row.Destination || row['voyageDetails.destination'] || 'N/A',
      'Dest. Country': row['Dest. Country'] || row.Country || row['voyageDetails.portCountry'] || 'N/A',
      'Dead Weight': dwt !== undefined && dwt !== null && String(dwt).trim() !== '' ? dwt : 'N/A',
      'Ship Type': row['Ship Type'] || row['vesselDetails.shipType'] || 'N/A',
      Flag: row.Flag || row['aisStatic.flag'] || 'N/A',
      _rawEta: rawEta,
    };
  });
  return { headers: [...DISPLAY_COLUMNS], rows };
}

async function fetchSnapshotMeta(fileName) {
  const metaName = fileName.replace(/\.csv$/i, '.meta.json');
  const urls = state.isLocalServer
    ? [`/api/snapshot-meta?file=${encodeURIComponent(fileName)}`]
    : [`./data/${encodeURIComponent(metaName)}`, `../data/${encodeURIComponent(metaName)}`];
  for (const u of urls) {
    try {
      const attempt = await fetch(u);
      if (attempt.ok) return await attempt.json();
    } catch {
      // optional companion metadata
    }
  }
  return null;
}

async function loadSnapshot(fileName) {
  if (!fileName) return;
  try {
    const urls = state.isLocalServer
      ? [`/api/snapshot?file=${encodeURIComponent(fileName)}`]
      : [`./data/${encodeURIComponent(fileName)}`, `../data/${encodeURIComponent(fileName)}`];
    let res = null;
    for (const u of urls) {
      const attempt = await fetch(u);
      if (attempt.ok) {
        res = attempt;
        break;
      }
    }
    if (!res) throw new Error(`Could not load ${fileName}`);
    const [csvText, meta] = await Promise.all([res.text(), fetchSnapshotMeta(fileName)]);
    state.activeFile = fileName;
    state.activeSourceLabel = fileName;
    state.sortCol = null;
    state.snapshotMeta = meta;
    state.portExclusionsActive = true;
    state.dateFiltersActive = true;

    if (meta && Array.isArray(meta.validVessels)) {
      recomputePipelineView();
    } else {
      el('pipelineBar').classList.add('hidden');
      const parsed = parseCsv(csvText);
      const projected = applyDisplayColumns(parsed.headers, parsed.rows);
      state.headers = projected.headers;
      state.rows = projected.rows;
      state.displayedVessels = [];
      renderTable();
    }
  } catch (err) {
    showToast(err.message, 'error');
  }
}

async function loadFromGoogleSheet() {
  const btn = el('btnLoadGoogleSheet');
  setFetchLoading(true, {
    label: 'Loading data from Google Sheet...',
    buttonEl: btn,
    buttonText: 'Loading...',
  });
  try {
    if (state.isLocalServer) {
      const res = await fetch('/api/google-sheet');
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to read Google Sheet');
      const rawHeaders = data.headers || [];
      const rawRows = (data.rows || []).map((arr) => {
        const obj = {};
        rawHeaders.forEach((h, i) => {
          obj[h] = arr[i] ?? '';
        });
        return obj;
      });
      const projected = applyDisplayColumns(rawHeaders, rawRows);
      state.snapshotMeta = null;
      el('pipelineBar').classList.add('hidden');
      state.headers = projected.headers;
      state.rows = projected.rows;
      state.activeFile = '';
      state.activeSourceLabel = `Google Sheet (${data.tab || state.settings.googleSheetTab || 'AISData'})`;
      state.sortCol = null;
      renderTable();
      showToast(`Loaded ${state.rows.length} row(s) from Google Sheets.`, 'ok');
      return;
    }

    const csvUrl = state.settings.googleSheetsCsvExportUrl;
    if (!csvUrl) {
      showToast('Add a Published Google Sheets CSV URL in Settings to load live sheets on GitHub Pages.', 'error');
      return;
    }
    const res = await fetch(csvUrl);
    if (!res.ok) throw new Error(`Google Sheet CSV fetch failed (HTTP ${res.status})`);
    const parsed = parseCsv(await res.text());
    const projected = applyDisplayColumns(parsed.headers, parsed.rows);
    state.snapshotMeta = null;
    el('pipelineBar').classList.add('hidden');
    state.headers = projected.headers;
    state.rows = projected.rows;
    state.activeFile = '';
    state.activeSourceLabel = 'Google Sheet (Published CSV)';
    state.sortCol = null;
    renderTable();
    showToast(`Loaded ${state.rows.length} row(s) from Google Sheets.`, 'ok');
  } catch (err) {
    showToast(err.message, 'error');
  } finally {
    setFetchLoading(false, { buttonEl: btn, restoreText: 'Load from Google Sheet' });
  }
}

function loadSamplePreview() {
  state.snapshotMeta = null;
  el('pipelineBar').classList.add('hidden');
  const sampleCsv = [
    'IMO,Vessel Name,ETA,Dest.,Dest. Country,Dead Weight,Ship Type,Flag',
    '9811000,EVER GIVEN,10-Dec-2026,New York,United States of America,199489,Container Ship,PA',
    '9619907,MAERSK MC-KINNEY MOLLER,11-Dec-2026,Newark,United States of America,194153,Container Ship,DK',
    '9703291,MSC OSCAR,12-Dec-2026,Savannah,United States of America,197362,Container Ship,PA',
  ].join('\n');
  const parsed = parseCsv(sampleCsv);
  state.headers = parsed.headers;
  state.rows = parsed.rows;
  state.activeFile = '';
  state.activeSourceLabel = 'Sample Preview Data';
  state.sortCol = null;
  renderTable();
  showToast('Loaded sample AIS preview data.', 'info');
}

function parseImoInput(text) {
  const tokens = String(text || '')
    .split(/[\s,;]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const valid = [];
  const seen = new Set();
  let duplicates = 0;
  const invalid = [];

  for (const tok of tokens) {
    if (!/^\d+$/.test(tok)) {
      invalid.push(tok);
      continue;
    }
    const num = Number.parseInt(tok, 10);
    if (seen.has(num)) {
      duplicates++;
    } else {
      seen.add(num);
      valid.push(num);
    }
  }
  return { valid, duplicates, invalid };
}

function syncPayloadViews({ fromImoBox = false } = {}) {
  const mode = state.payload.mode === 'userlist' ? 'userlist' : 'aisData';
  el('queryModeAisBtn').classList.toggle('active', mode === 'aisData');
  el('queryModeUserlistBtn').classList.toggle('active', mode === 'userlist');
  el('imoEditorSection').classList.toggle('schedule-disabled', mode !== 'aisData');

  if (!fromImoBox) {
    const imos = Array.isArray(state.payload.imo) && state.payload.imo.length
      ? state.payload.imo
      : state.defaultImos;
    el('imoListInput').value = imos.join('\n');
  }

  const parsed = parseImoInput(el('imoListInput').value);
  const badge = el('imoCountBadge');
  const info = el('imoParseInfo');

  if (mode === 'userlist') {
    badge.textContent = 'Full User List';
    badge.className = 'pill pill-warn';
    info.textContent = 'Userlist mode fetches all saved VesselTracker vessels (1 request/hour rate limit).';
  } else if (parsed.valid.length === 0) {
    badge.textContent = 'Default 10 IMOs';
    badge.className = 'pill pill-muted';
    info.textContent = 'Empty list — saving will automatically fall back to the 10 default IMOs.';
  } else {
    badge.textContent = `${parsed.valid.length} valid IMO${parsed.valid.length === 1 ? '' : 's'}`;
    badge.className = `pill ${parsed.invalid.length ? 'pill-warn' : 'pill-ok'}`;
    const extras = [];
    if (parsed.duplicates) extras.push(`${parsed.duplicates} duplicate(s) ignored`);
    if (parsed.invalid.length) extras.push(`ignored non-numeric: ${parsed.invalid.slice(0, 3).join(', ')}`);
    info.textContent = extras.length
      ? `${parsed.valid.length} unique IMO(s) ready (${extras.join('; ')}).`
      : `${parsed.valid.length} unique IMO number(s) ready.`;
  }

  const jsonObj =
    mode === 'aisData'
      ? { ...state.payload, mode: 'aisData', imo: parsed.valid.length ? parsed.valid : [...state.defaultImos] }
      : { ...state.payload, mode: 'userlist', imo: parsed.valid };

  state.payload = jsonObj;
  el('payloadEditor').value = JSON.stringify(jsonObj, null, 2);
}

function loadRemoteAdmin() {
  for (const store of [localStorage, sessionStorage]) {
    try {
      const raw = store.getItem(ADMIN_STORAGE_KEY);
      if (!raw) continue;
      const parsed = JSON.parse(raw);
      if (parsed && parsed.repo && parsed.token) return parsed;
    } catch {
      // ignore storage errors
    }
  }
  return null;
}

function saveRemoteAdmin(cfg, remember = true) {
  state.remoteAdmin = cfg;
  try {
    localStorage.removeItem(ADMIN_STORAGE_KEY);
    sessionStorage.removeItem(ADMIN_STORAGE_KEY);
    if (cfg) {
      const target = remember ? localStorage : sessionStorage;
      target.setItem(ADMIN_STORAGE_KEY, JSON.stringify(cfg));
    }
  } catch {
    // ignore
  }
}

function base64ToBytes(b64) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

async function decryptAuthVault(vault, password) {
  if (!crypto?.subtle) {
    throw new Error('Browser Web Crypto API is required (use HTTPS or localhost).');
  }
  const enc = new TextEncoder();
  const baseKey = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, [
    'deriveKey',
  ]);
  const aesKey = await crypto.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: base64ToBytes(vault.salt),
      iterations: Number(vault.iterations) || 600000,
      hash: 'SHA-256',
    },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['decrypt']
  );

  try {
    const plainBuf = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: base64ToBytes(vault.iv) },
      aesKey,
      base64ToBytes(vault.ciphertext)
    );
    return JSON.parse(new TextDecoder().decode(plainBuf));
  } catch {
    throw new Error('Incorrect password.');
  }
}

async function fetchAuthVault() {
  for (const p of ['./config/auth-vault.json', '../config/auth-vault.json']) {
    try {
      const res = await fetch(`${p}?t=${Date.now()}`);
      if (res.ok) return await res.json();
    } catch {
      // try next path
    }
  }
  return null;
}

function loadLocalAuth() {
  for (const store of [localStorage, sessionStorage]) {
    try {
      if (store.getItem(LOCAL_AUTH_KEY) === 'true') return true;
    } catch {
      // ignore
    }
  }
  return false;
}

function saveLocalAuth(loggedIn, remember = true) {
  state.localLoggedIn = Boolean(loggedIn);
  try {
    localStorage.removeItem(LOCAL_AUTH_KEY);
    sessionStorage.removeItem(LOCAL_AUTH_KEY);
    if (loggedIn) {
      (remember ? localStorage : sessionStorage).setItem(LOCAL_AUTH_KEY, 'true');
    }
  } catch {
    // ignore
  }
}

function isLoggedIn() {
  return state.isLocalServer ? state.localLoggedIn : Boolean(state.remoteAdmin);
}

function canEditControls() {
  return isLoggedIn();
}

function toBase64Utf8(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

function fromBase64Utf8(b64) {
  const bin = atob(b64.replace(/\s+/g, ''));
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

function detectPublicRepoFromUrl() {
  const host = window.location.hostname || '';
  const match = host.match(/^([^.]+)\.github\.io$/i);
  if (!match) return '';
  const owner = match[1];
  const seg = (window.location.pathname || '/').split('/').filter(Boolean)[0];
  return seg ? `${owner}/${seg}` : '';
}

async function autoDiscoverRepos(token, manualRepo = '', manualPublicRepo = '') {
  const headers = {
    Accept: 'application/vnd.github+json',
    Authorization: `Bearer ${token}`,
    'X-GitHub-Api-Version': '2022-11-28',
  };

  let repo = manualRepo.trim();
  let publicRepo = manualPublicRepo.trim() || detectPublicRepoFromUrl();

  if (!repo) {
    const res = await fetch('https://api.github.com/user/repos?per_page=100&sort=updated', { headers });
    if (!res.ok) {
      if (res.status === 401) throw new Error('Invalid or expired access token.');
      throw new Error(`Could not verify token (HTTP ${res.status}).`);
    }
    const repos = await res.json();
    const privateRepos = repos.filter((r) => r.private);

    if (privateRepos.length === 1) {
      repo = privateRepos[0].full_name;
    } else {
      const byName = privateRepos.find((r) => /vesseltrackerauto/i.test(r.name)) ||
        repos.find((r) => /vesseltrackerauto/i.test(r.name));
      if (byName) {
        repo = byName.full_name;
      } else {
        // Fallback: probe accessible repos for config/settings.json
        for (const candidate of privateRepos.slice(0, 10)) {
          const probe = await fetch(
            `https://api.github.com/repos/${candidate.full_name}/contents/config/settings.json?ref=main`,
            { headers }
          );
          if (probe.ok) {
            repo = candidate.full_name;
            break;
          }
        }
      }
    }

    if (!publicRepo) {
      const pub = repos.find((r) => !r.private && r.has_pages && /vesseltracker/i.test(r.name));
      if (pub) publicRepo = pub.full_name;
    }
  } else {
    // Verify token has access to manually specified repo
    const check = await fetch(`https://api.github.com/repos/${repo}`, { headers });
    if (!check.ok) {
      throw new Error(`Token cannot access "${repo}" (HTTP ${check.status}).`);
    }
  }

  if (!repo) {
    throw new Error(
      'Token is valid, but could not auto-detect the private repository. Expand "Advanced" to enter owner/repo once.'
    );
  }

  return { repo, token, publicRepo };
}

async function tryUnlockFromUrlHash() {
  const hash = window.location.hash || '';
  if (!hash.startsWith('#unlock=')) return false;
  const rawToken = decodeURIComponent(hash.slice('#unlock='.length)).trim();
  // Immediately strip token from address bar so it isn't left visible in history/bar
  try {
    window.history.replaceState(null, '', window.location.pathname + window.location.search);
  } catch {
    // ignore
  }
  if (!rawToken) return false;
  try {
    const discovered = await autoDiscoverRepos(rawToken);
    saveRemoteAdmin(discovered);
    showToast('Editing unlocked automatically via bookmark link.', 'ok');
    return true;
  } catch (err) {
    showToast(`Bookmark unlock failed: ${err.message}`, 'error');
    return false;
  }
}

async function remoteApiFetch(repo, apiPath, options = {}) {
  const token = state.remoteAdmin?.token;
  if (!token || !repo) throw new Error('Unlock Editing first to save changes remotely.');
  const res = await fetch(`https://api.github.com/repos/${repo}${apiPath}`, {
    ...options,
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${token}`,
      'X-GitHub-Api-Version': '2022-11-28',
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...(options.headers || {}),
    },
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Remote save failed (HTTP ${res.status}): ${text.slice(0, 220)}`);
  }
  if (res.status === 204) return null;
  return res.json();
}

async function remoteGetFile(repo, filePath) {
  try {
    const data = await remoteApiFetch(repo, `/contents/${filePath}?ref=main`);
    return { sha: data.sha, content: fromBase64Utf8(data.content || '') };
  } catch (err) {
    if (String(err.message).includes('HTTP 404')) return null;
    throw err;
  }
}

async function remotePutFile(repo, filePath, content, message) {
  const existing = await remoteGetFile(repo, filePath);
  const body = {
    message,
    content: toBase64Utf8(content),
    branch: 'main',
    ...(existing?.sha ? { sha: existing.sha } : {}),
  };
  return remoteApiFetch(repo, `/contents/${filePath}`, {
    method: 'PUT',
    body: JSON.stringify(body),
  });
}

function updateWorkflowYamlSchedule(existingYaml, schedule) {
  const tz = schedule.timeZone || 'America/New_York';
  const summary = describeClientSchedule(schedule);
  const cronLines = computeClientCronPreview(schedule)
    .filter((l) => l.startsWith('- cron:'))
    .map((l) => `    ${l.split('#')[0].trim()}`);

  const scheduleBlock =
    schedule.enabled && cronLines.length > 0
      ? ['  schedule:', `    # Managed from dashboard: ${summary}`, ...cronLines].join('\n')
      : '  # schedule disabled from dashboard (manual workflow_dispatch still available)';

  let updated = existingYaml.replace(
    /on:\r?\n[\s\S]*?(?=\r?\n  workflow_dispatch:)/,
    `on:\n${scheduleBlock}`
  );
  updated = updated.replace(/TZ:\s*[^\r\n]+/, `TZ: ${tz}`);
  return updated;
}

function applyEditModeUi() {
  const editable = canEditControls();
  const badge = el('modeBadge');
  const unlockBtn = el('btnAdminUnlock');

  if (editable) {
    badge.textContent = 'Logged In · Full Access';
    badge.className = 'badge badge-ok';
    unlockBtn.textContent = 'Log Out';
    unlockBtn.classList.remove('hidden');
  } else {
    badge.textContent = 'Public View · Read-Only';
    badge.className = 'badge badge-muted';
    unlockBtn.textContent = 'Log In';
    unlockBtn.classList.remove('hidden');
  }

  // Keep local and public UI 100% consistent (4 tabs, same toolbar buttons)
  ['btnPullGitHub', 'btnRefreshHistory', 'btnLoadGoogleSheet', 'btnPushSchedule', 'btnPushPayload', 'btnSaveAndFetch'].forEach((id) => {
    el(id)?.classList.add('hidden');
  });
  document.querySelector('.tab[data-tab="settings"]')?.classList.add('hidden');

  // Toggle Save / Fetch buttons & read-only banners
  el('btnRunFetch')?.classList.toggle('hidden', !editable);
  el('btnSaveSchedule')?.classList.toggle('hidden', !editable);
  el('btnSaveImoList')?.classList.toggle('hidden', !editable);
  el('btnSavePayload')?.classList.toggle('hidden', !editable);

  el('scheduleReadOnlyNotice')?.classList.toggle('hidden', editable);
  el('payloadReadOnlyNotice')?.classList.toggle('hidden', editable);

  // Physically disable schedule & IMO inputs in read-only mode so nothing appears editable without Save
  [
    '#timerEnabledToggle',
    '#modeIntervalBtn',
    '#modeDailyBtn',
    '#intervalMinutesInput',
    '#btnAddTime',
    '#btnAllDays',
    '#btnWeekdays',
    '#scheduleTimeZoneSelect',
    '#maxSnapshotsInput',
    '#queryModeAisBtn',
    '#queryModeUserlistBtn',
    '#btnResetDefaultImos',
    '#btnClearImos',
    '#imoListInput',
    '#payloadEditor',
    '#btnFormatJson',
  ].forEach((selector) => {
    const node = document.querySelector(selector);
    if (node) node.disabled = !editable;
  });

  document
    .querySelectorAll('.chip[data-interval], .chip[data-retention], #daysOfWeekRow .day-pill, #dailyTimesList input, #dailyTimesList button')
    .forEach((node) => {
      node.disabled = !editable;
    });
}

async function saveCurrentPayload() {
  if (!state.isLocalServer && state.remoteAdmin) {
    const repo = state.remoteAdmin.repo;
    const jsonText = `${JSON.stringify(state.payload, null, 2)}\n`;
    await remotePutFile(repo, 'config/payload.json', jsonText, 'chore: update IMO list from dashboard');
    if (state.remoteAdmin.publicRepo) {
      await remotePutFile(
        state.remoteAdmin.publicRepo,
        'config/payload.json',
        jsonText,
        'chore: sync public IMO list from dashboard'
      ).catch(() => {});
    }
    syncPayloadViews();
    return state.payload;
  }

  const res = await fetch('/api/payload', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(state.payload),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Failed to save payload');
  state.payload = data.payload;
  syncPayloadViews();
  return data.payload;
}

function fillSettingsForm() {
  const s = state.settings;
  el('googleSheetUrl').value = s.googleSheetUrl || '';
  el('googleSheetId').value = s.googleSheetId || '';
  el('googleSheetTab').value = s.googleSheetTab || 'AISData';
  el('googleSheetsCsvExportUrl').value = s.googleSheetsCsvExportUrl || '';
}

async function init() {
  try {
    const res = await fetch('/api/status');
    if (res.ok) {
      const data = await res.json();
      state.isLocalServer = true;
      state.localLoggedIn = loadLocalAuth();
      state.settings = data.settings || {};
      state.schedule = data.schedule || state.schedule;
      state.timer = data.timer || null;
      state.env = data.env || {};
      state.snapshots = data.snapshots || [];
      state.history = data.history || [];
      if (Array.isArray(data.defaultImos) && data.defaultImos.length) {
        state.defaultImos = data.defaultImos;
      }
      state.payload = data.payload && Object.keys(data.payload).length
        ? data.payload
        : { mode: 'aisData', imo: [...state.defaultImos] };
    }
  } catch {
    state.isLocalServer = false;
  }

  if (!state.isLocalServer) {
    state.remoteAdmin = loadRemoteAdmin();
    await tryUnlockFromUrlHash();
    async function fetchFirstJson(paths) {
      for (const p of paths) {
        try {
          const r = await fetch(p);
          if (r.ok) return await r.json();
        } catch {
          // try next path
        }
      }
      return null;
    }

    const [publicSettings, payloadData, indexData, histData] = await Promise.all([
      fetchFirstJson(['./config/public-settings.json', '../config/settings.json']),
      fetchFirstJson(['./config/payload.json', '../config/payload.json']),
      fetchFirstJson(['./data/index.json', '../data/index.json']),
      fetchFirstJson(['./data/history.json', '../data/history.json']),
    ]);

    if (publicSettings) {
      state.settings = publicSettings;
      if (publicSettings.schedule) {
        state.schedule = publicSettings.schedule;
      } else {
        state.schedule = {
          ...state.schedule,
          enabled: publicSettings.scheduleEnabled !== false,
          timeZone: publicSettings.timeZone || 'America/New_York',
        };
      }
      if (publicSettings.scheduleLabel) {
        state.timer = {
          enabled: publicSettings.scheduleEnabled !== false,
          summary: publicSettings.scheduleLabel,
        };
      }
    }
    if (payloadData && Object.keys(payloadData).length) {
      state.payload = payloadData;
    }
    if (indexData) state.snapshots = indexData.snapshots || [];
    if (histData) state.history = histData.runs || [];
  }

  // Load config/country-lookup.json for reverse Country Code lookups on clipboard copy
  try {
    const lookupUrls = state.isLocalServer
      ? ['/api/country-lookup']
      : ['./config/country-lookup.json', '../config/country-lookup.json'];
    for (const u of lookupUrls) {
      const r = await fetch(u);
      if (r.ok) {
        const parsed = await r.json();
        if (Array.isArray(parsed)) {
          state.countryLookup = parsed;
          break;
        }
      }
    }
  } catch {
    // non-fatal
  }

  fillSettingsForm();
  syncPayloadViews();
  renderScheduleForm();
  renderTimerStatus();
  renderEnvStatus();
  updateSheetsUi();
  populateSnapshotSelect();
  renderHistory();
  applyEditModeUi();

  await loadConfigFilesList();

  if (state.snapshots.length > 0) {
    await loadSnapshot(state.snapshots[0].file);
  } else {
    renderTable();
  }
}

// Tab switching
document.querySelectorAll('.tab').forEach((btn) => {
  btn.addEventListener('click', () => switchTab(btn.dataset.tab));
});
el('timerBadgeBtn').addEventListener('click', () => switchTab('schedule'));

// Schedule & Timer UI handlers
el('timerEnabledToggle').addEventListener('change', (e) => {
  state.schedule.enabled = e.target.checked;
  renderScheduleForm();
});

el('modeIntervalBtn').addEventListener('click', () => {
  state.schedule.mode = 'interval';
  renderScheduleForm();
});

el('modeDailyBtn').addEventListener('click', () => {
  state.schedule.mode = 'daily';
  if (!state.schedule.dailyTimes || !state.schedule.dailyTimes.length) {
    state.schedule.dailyTimes = ['08:00'];
  }
  renderScheduleForm();
});

el('intervalMinutesInput').addEventListener('input', (e) => {
  state.schedule.intervalMinutes = Math.max(5, Number(e.target.value) || 5);
  document.querySelectorAll('.chip[data-interval]').forEach((chip) => {
    chip.classList.toggle('active', Number(chip.dataset.interval) === Number(state.schedule.intervalMinutes));
  });
  updateCronPreviewOnly();
});

document.querySelectorAll('.chip[data-interval]').forEach((chip) => {
  chip.addEventListener('click', () => {
    state.schedule.intervalMinutes = Number(chip.dataset.interval);
    renderScheduleForm();
  });
});

el('btnAddTime').addEventListener('click', () => {
  if (!Array.isArray(state.schedule.dailyTimes)) state.schedule.dailyTimes = [];
  state.schedule.dailyTimes.push('12:00');
  renderScheduleForm();
});

document.querySelectorAll('#daysOfWeekRow .day-pill').forEach((btn) => {
  btn.addEventListener('click', () => {
    const day = Number(btn.dataset.day);
    const set = new Set(state.schedule.daysOfWeek || []);
    if (set.has(day) && set.size > 1) {
      set.delete(day);
    } else {
      set.add(day);
    }
    state.schedule.daysOfWeek = [...set].sort();
    renderScheduleForm();
  });
});

el('btnAllDays').addEventListener('click', () => {
  state.schedule.daysOfWeek = [0, 1, 2, 3, 4, 5, 6];
  renderScheduleForm();
});

el('btnWeekdays').addEventListener('click', () => {
  state.schedule.daysOfWeek = [1, 2, 3, 4, 5];
  renderScheduleForm();
});

el('scheduleTimeZoneSelect').addEventListener('change', (e) => {
  state.schedule.timeZone = e.target.value;
  el('dailyTzLabel').textContent = state.schedule.timeZone;
  updateCronPreviewOnly();
});

el('maxSnapshotsInput').addEventListener('input', (e) => {
  state.settings.maxSnapshotsToKeep = Math.max(0, Math.round(Number(e.target.value) || 0));
  document.querySelectorAll('.chip[data-retention]').forEach((chip) => {
    chip.classList.toggle(
      'active',
      Number(chip.dataset.retention) === Number(state.settings.maxSnapshotsToKeep)
    );
  });
});

document.querySelectorAll('.chip[data-retention]').forEach((chip) => {
  chip.addEventListener('click', () => {
    state.settings.maxSnapshotsToKeep = Number(chip.dataset.retention);
    renderScheduleForm();
  });
});

el('btnSaveSchedule').addEventListener('click', async () => {
  const btn = el('btnSaveSchedule');
  btn.disabled = true;
  try {
    if (!state.isLocalServer && state.remoteAdmin) {
      const repo = state.remoteAdmin.repo;
      const summary = describeClientSchedule(state.schedule);
      const cronLines = computeClientCronPreview(state.schedule)
        .filter((l) => l.startsWith('- cron:'))
        .map((l) => l.replace(/^- cron:\s*'([^']+)'.*/, '$1'));
      const maxSnapshotsToKeep = state.settings.maxSnapshotsToKeep ?? 2;

      const existingSettingsFile = await remoteGetFile(repo, 'config/settings.json');
      const baseSettings = existingSettingsFile ? JSON.parse(existingSettingsFile.content) : {};
      const updatedSettings = {
        ...baseSettings,
        timeZone: state.schedule.timeZone || 'America/New_York',
        maxSnapshotsToKeep,
        scheduleCron: cronLines.join('; '),
        scheduleLabel: summary,
        schedule: state.schedule,
      };

      await remotePutFile(
        repo,
        'config/settings.json',
        `${JSON.stringify(updatedSettings, null, 2)}\n`,
        `chore: update schedule settings (${summary})`
      );

      // Update workflow file too (requires workflow permission if token has it; otherwise settings.json still controls scheduled runs)
      let workflowUpdated = false;
      try {
        const wfFile = await remoteGetFile(repo, '.github/workflows/fetch-ais.yml');
        if (wfFile?.content) {
          const nextYaml = updateWorkflowYamlSchedule(wfFile.content, state.schedule);
          await remotePutFile(
            repo,
            '.github/workflows/fetch-ais.yml',
            nextYaml,
            `chore: update schedule workflow (${summary})`
          );
          workflowUpdated = true;
        }
      } catch {
        workflowUpdated = false;
      }

      if (state.remoteAdmin.publicRepo) {
        const publicSettings = {
          timeZone: updatedSettings.timeZone,
          maxSnapshotsToKeep,
          scheduleCron: updatedSettings.scheduleCron,
          scheduleLabel: summary,
          scheduleEnabled: state.schedule.enabled !== false,
          schedule: state.schedule,
          updatedAt: new Date().toISOString(),
        };
        await remotePutFile(
          state.remoteAdmin.publicRepo,
          'config/public-settings.json',
          `${JSON.stringify(publicSettings, null, 2)}\n`,
          `chore: update public schedule settings (${summary})`
        ).catch(() => {});
      }

      state.settings = updatedSettings;
      state.timer = { enabled: state.schedule.enabled !== false, summary };
      renderScheduleForm();
      renderTimerStatus();
      showToast(
        workflowUpdated
          ? `Saved schedule (${summary}) and updated cloud workflow.`
          : `Saved config/settings.json (${summary}). Grant "Workflows: Read and write" on your token to also update the workflow cron automatically.`,
        'ok'
      );
      return;
    }

    const res = await fetch('/api/schedule', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...state.schedule,
        maxSnapshotsToKeep: state.settings.maxSnapshotsToKeep ?? 2,
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Failed to save schedule');
    state.settings = data.settings;
    state.schedule = data.schedule;
    state.timer = data.timer;
    if (data.snapshots) state.snapshots = data.snapshots;
    if (data.history) state.history = data.history;
    populateSnapshotSelect();
    renderScheduleForm();
    renderTimerStatus();
    renderHistory();
    const prunedMsg = data.pruned?.length ? ` Pruned ${data.pruned.length} older CSV(s).` : '';
    showToast(
      `Saved schedule (${data.timer.summary}) & updated workflow.${prunedMsg}`,
      'ok'
    );
  } catch (err) {
    showToast(err.message, 'error');
  } finally {
    btn.disabled = false;
  }
});

// Simple Password Login modal handlers
el('btnAdminUnlock').addEventListener('click', () => {
  if (isLoggedIn()) {
    if (state.isLocalServer) {
      saveLocalAuth(false);
    } else {
      saveRemoteAdmin(null);
    }
    applyEditModeUi();
    showToast('Logged out.', 'info');
    return;
  }
  el('adminPasswordInput').value = '';
  el('adminDetectedStatus').textContent = '';
  el('btnClearAdminCreds').classList.add('hidden');
  el('adminModalBackdrop').classList.remove('hidden');
  el('adminPasswordInput').focus();
});

el('btnCloseAdminModal').addEventListener('click', () => {
  el('adminModalBackdrop').classList.add('hidden');
});

el('adminModalBackdrop').addEventListener('click', (e) => {
  if (e.target === el('adminModalBackdrop')) el('adminModalBackdrop').classList.add('hidden');
});

el('adminUnlockForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const password = el('adminPasswordInput').value;
  const remember = el('adminRememberCheckbox').checked;
  if (!password) return;

  const btn = el('btnUnlockSubmit');
  btn.disabled = true;
  btn.textContent = 'Checking...';
  el('adminDetectedStatus').textContent = '';
  try {
    if (state.isLocalServer) {
      const res = await fetch('/api/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Incorrect password.');
      saveLocalAuth(true, remember);
    } else {
      const vault = await fetchAuthVault();
      if (!vault || !vault.ciphertext) {
        throw new Error('Password login has not been configured yet.');
      }
      const creds = await decryptAuthVault(vault, password);
      if (!creds.token || !creds.repo) {
        throw new Error('Login vault is incomplete.');
      }
      saveRemoteAdmin(creds, remember);
    }
    el('adminModalBackdrop').classList.add('hidden');
    el('adminPasswordInput').value = '';
    applyEditModeUi();
    showToast('Logged in! You can now edit the timer, IMOs, and click Fetch Now.', 'ok');
  } catch (err) {
    el('adminDetectedStatus').textContent = err.message;
    showToast(err.message, 'error');
  } finally {
    btn.disabled = false;
    btn.textContent = 'Log In';
  }
});

el('btnClearAdminCreds').addEventListener('click', () => {
  if (state.isLocalServer) {
    saveLocalAuth(false);
  } else {
    saveRemoteAdmin(null);
  }
  el('adminModalBackdrop').classList.add('hidden');
  applyEditModeUi();
  showToast('Logged out.', 'info');
});

el('btnPushSchedule').addEventListener('click', async () => {
  const btn = el('btnPushSchedule');
  btn.disabled = true;
  btn.textContent = 'Pushing...';
  try {
    const res = await fetch('/api/push-schedule', { method: 'POST' });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Git push failed');
    showToast(data.message || 'Pushed schedule to GitHub.', 'ok');
  } catch (err) {
    showToast(err.message, 'error');
  } finally {
    btn.disabled = false;
    btn.textContent = 'Push Schedule to GitHub';
  }
});

// Data, Parameters, and Settings handlers
el('snapshotSelect').addEventListener('change', (e) => loadSnapshot(e.target.value));
el('searchInput').addEventListener('input', () => renderTable());
el('btnSampleData').addEventListener('click', loadSamplePreview);
el('btnLoadGoogleSheet').addEventListener('click', loadFromGoogleSheet);

el('btnDownloadCsv').addEventListener('click', () => {
  const visible = getVisibleRows();
  if (!state.headers.length || !visible.length) {
    showToast('No data loaded to download.', 'error');
    return;
  }
  triggerCsvDownload(state.headers, visible, state.activeFile || 'vesseltracker-ais.csv');
});

// Export to Google Sheets modal handlers
el('btnExportGoogle').addEventListener('click', openExportGoogleModal);
el('btnCloseExportModal').addEventListener('click', closeExportGoogleModal);
el('exportModalBackdrop').addEventListener('click', (e) => {
  if (e.target === el('exportModalBackdrop')) closeExportGoogleModal();
});

el('btnExportCopyAndOpen').addEventListener('click', async () => {
  const visible = getVisibleRows();
  const tsv = toTsv(state.headers, visible);
  try {
    await navigator.clipboard.writeText(tsv);
    window.open(getGoogleSheetsTargetUrl(), '_blank', 'noopener,noreferrer');
    closeExportGoogleModal();
    showToast(`Copied ${visible.length} row(s) and opened Google Sheets — press Ctrl+V in cell A1.`, 'ok');
  } catch (err) {
    showToast(`Clipboard error: ${err.message}`, 'error');
  }
});

el('btnExportCopyOnly').addEventListener('click', async () => {
  const visible = getVisibleRows();
  const tsv = toTsv(state.headers, visible);
  try {
    await navigator.clipboard.writeText(tsv);
    closeExportGoogleModal();
    showToast(`Copied ${visible.length} row(s) as TSV — paste into any Google Sheet with Ctrl+V.`, 'ok');
  } catch (err) {
    showToast(`Clipboard error: ${err.message}`, 'error');
  }
});

el('btnExportCsvAndOpen').addEventListener('click', () => {
  const visible = getVisibleRows();
  triggerCsvDownload(state.headers, visible, state.activeFile || 'vesseltracker-ais.csv');
  window.open(getGoogleSheetsTargetUrl(), '_blank', 'noopener,noreferrer');
  closeExportGoogleModal();
  showToast('Downloaded CSV and opened Google Sheets — use File -> Import -> Upload.', 'ok');
});

el('btnExportDirectApi').addEventListener('click', async () => {
  const visible = getVisibleRows();
  const btn = el('btnExportDirectApi');
  btn.disabled = true;
  try {
    const res = await fetch('/api/sync-sheets', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        headers: state.headers,
        rows: visible,
        source: state.activeSourceLabel,
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Google Sheets sync failed');
    closeExportGoogleModal();
    showToast(`Pushed ${data.rowsAppended} row(s) to Google Sheets (${data.method}).`, 'ok');
  } catch (err) {
    showToast(err.message, 'error');
  } finally {
    btn.disabled = false;
  }
});

// History tab handlers
document.querySelectorAll('.chip[data-hist-filter]').forEach((chip) => {
  chip.addEventListener('click', () => {
    state.historyFilter = chip.dataset.histFilter;
    document.querySelectorAll('.chip[data-hist-filter]').forEach((c) => {
      c.classList.toggle('active', c === chip);
    });
    renderHistory();
  });
});

el('btnRefreshHistory').addEventListener('click', async () => {
  try {
    const res = await fetch('/api/history');
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Could not refresh history');
    state.history = data.history || [];
    state.snapshots = data.snapshots || state.snapshots;
    if (data.timer) state.timer = data.timer;
    populateSnapshotSelect();
    renderHistory();
    renderTimerStatus();
    showToast(`Refreshed history (${state.history.length} run(s)).`, 'ok');
  } catch (err) {
    showToast(err.message, 'error');
  }
});

el('btnPullGitHub').addEventListener('click', async () => {
  const btn = el('btnPullGitHub');
  btn.disabled = true;
  btn.textContent = 'Pulling...';
  try {
    const res = await fetch('/api/pull-github', { method: 'POST' });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Git pull failed');
    state.history = data.history || [];
    state.snapshots = data.snapshots || state.snapshots;
    populateSnapshotSelect();
    renderHistory();
    showToast(data.message || 'Pulled latest runs from GitHub.', 'ok');
  } catch (err) {
    showToast(err.message, 'error');
  } finally {
    btn.disabled = false;
    btn.textContent = 'Pull Latest from GitHub';
  }
});

// Dynamic IMO List & Payload handlers
el('queryModeAisBtn').addEventListener('click', () => {
  state.payload.mode = 'aisData';
  syncPayloadViews({ fromImoBox: true });
});

el('queryModeUserlistBtn').addEventListener('click', () => {
  state.payload.mode = 'userlist';
  syncPayloadViews({ fromImoBox: true });
});

el('imoListInput').addEventListener('input', () => {
  syncPayloadViews({ fromImoBox: true });
});

el('btnResetDefaultImos').addEventListener('click', () => {
  state.payload = { mode: 'aisData', imo: [...state.defaultImos] };
  syncPayloadViews();
  showToast(`Loaded the ${state.defaultImos.length} default IMO numbers — click Save IMO List to apply.`, 'info');
});

el('btnClearImos').addEventListener('click', () => {
  el('imoListInput').value = '';
  syncPayloadViews({ fromImoBox: true });
});

el('btnSaveImoList').addEventListener('click', async () => {
  try {
    syncPayloadViews({ fromImoBox: true });
    const saved = await saveCurrentPayload();
    showToast(
      saved.mode === 'aisData'
        ? `Saved ${saved.imo.length} IMO number(s) to config/payload.json.`
        : 'Saved full userlist mode to config/payload.json.',
      'ok'
    );
  } catch (err) {
    showToast(`Could not save IMO list: ${err.message}`, 'error');
  }
});

el('btnSaveAndFetch').addEventListener('click', async () => {
  const btn = el('btnSaveAndFetch');
  setFetchLoading(true, {
    label: 'Saving IMO list & fetching AIS data...',
    buttonEl: btn,
    buttonText: 'Saving & Fetching...',
  });
  try {
    syncPayloadViews({ fromImoBox: true });
    await saveCurrentPayload();
    const res = await fetch('/api/fetch', { method: 'POST' });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Fetch failed');
    state.snapshots = data.snapshots || state.snapshots;
    if (data.history) state.history = data.history;
    populateSnapshotSelect();
    renderHistory();
    if (data.file) {
      el('snapshotSelect').value = data.file;
      await loadSnapshot(data.file);
    }
    switchTab('data');
    showToast(`Saved IMO list and fetched ${data.recordCount} record(s) -> ${data.file}.`, 'ok');
  } catch (err) {
    showToast(err.message, 'error');
  } finally {
    setFetchLoading(false, { buttonEl: btn, restoreText: 'Save & Fetch Now' });
  }
});

el('btnPushPayload').addEventListener('click', async () => {
  const btn = el('btnPushPayload');
  btn.disabled = true;
  btn.textContent = 'Pushing...';
  try {
    syncPayloadViews({ fromImoBox: true });
    await saveCurrentPayload();
    const res = await fetch('/api/push-schedule', { method: 'POST' });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Git push failed');
    showToast('Saved and pushed IMO list to GitHub Actions.', 'ok');
  } catch (err) {
    showToast(err.message, 'error');
  } finally {
    btn.disabled = false;
    btn.textContent = 'Push IMO List to GitHub';
  }
});

el('btnFormatJson').addEventListener('click', () => {
  try {
    const parsed = JSON.parse(el('payloadEditor').value);
    state.payload = parsed;
    syncPayloadViews();
    el('payloadStatus').textContent = 'Valid JSON.';
  } catch (err) {
    el('payloadStatus').textContent = `Invalid JSON: ${err.message}`;
  }
});

el('btnSavePayload').addEventListener('click', async () => {
  try {
    state.payload = JSON.parse(el('payloadEditor').value);
    await saveCurrentPayload();
    showToast('Saved config/payload.json.', 'ok');
  } catch (err) {
    showToast(`Could not save payload: ${err.message}`, 'error');
  }
});

el('googleSheetUrl').addEventListener('input', (e) => {
  const id = extractSheetId(e.target.value);
  if (id) el('googleSheetId').value = id;
});

el('settingsForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const updated = {
    ...state.settings,
    googleSheetUrl: el('googleSheetUrl').value.trim(),
    googleSheetId: el('googleSheetId').value.trim() || extractSheetId(el('googleSheetUrl').value.trim()),
    googleSheetTab: el('googleSheetTab').value.trim() || 'AISData',
    googleSheetsCsvExportUrl: el('googleSheetsCsvExportUrl').value.trim(),
  };
  try {
    const res = await fetch('/api/settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(updated),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Failed to save settings');
    state.settings = data.settings;
    updateSheetsUi();
    showToast('Saved Google Sheets settings.', 'ok');
  } catch (err) {
    showToast(err.message, 'error');
  }
});

async function runFetchWithActiveImos(triggerBtn, restoreText = 'Fetch Now') {
  const usingTempImos = Array.isArray(state.sessionImos) && state.sessionImos.length > 0;
  setFetchLoading(true, {
    label: usingTempImos
      ? `Fetching & processing AIS data (${state.sessionImos.length} custom IMO${state.sessionImos.length === 1 ? '' : 's'})...`
      : 'Fetching & processing AIS data...',
    buttonEl: triggerBtn,
    buttonText: 'Fetching...',
  });
  try {
    if (!state.isLocalServer && state.remoteAdmin) {
      const dispatchBody = usingTempImos
        ? { ref: 'main', inputs: { imos: state.sessionImos.join(',') } }
        : { ref: 'main' };
      await remoteApiFetch(
        state.remoteAdmin.repo,
        '/actions/workflows/fetch-ais.yml/dispatches',
        {
          method: 'POST',
          body: JSON.stringify(dispatchBody),
        }
      );
      showToast('Triggered cloud fetch workflow — refresh in ~20 seconds to see the new snapshot.', 'ok');
      return;
    }

    const fetchOpts = usingTempImos
      ? {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ imo: state.sessionImos }),
        }
      : { method: 'POST' };

    const res = await fetch('/api/fetch', fetchOpts);
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Fetch failed');
    state.snapshots = data.snapshots || state.snapshots;
    if (data.history) state.history = data.history;
    populateSnapshotSelect();
    renderHistory();
    if (data.file) {
      el('snapshotSelect').value = data.file;
      await loadSnapshot(data.file);
    }
    switchTab('data');
    const sheetsNote = data.sheets && !data.sheets.skipped ? ' & synced to Google Sheets' : '';
    const customNote = usingTempImos ? ` (using ${state.sessionImos.length} custom IMOs)` : '';
    showToast(`Saved ${data.recordCount} record(s) to ${data.file}${customNote}${sheetsNote}.`, 'ok');
  } catch (err) {
    showToast(err.message, 'error');
  } finally {
    setFetchLoading(false, { buttonEl: triggerBtn, restoreText });
  }
}

el('btnRunFetch').addEventListener('click', () => runFetchWithActiveImos(el('btnRunFetch'), 'Fetch Now'));

el('btnCopyTableFull').addEventListener('click', () => copyMainTable(false));
el('btnCopyTable5Cols').addEventListener('click', () => copyMainTable(true));
el('btnCopyImos').addEventListener('click', () => copyMainImos());

el('chkPortExclusions').addEventListener('change', (e) => {
  state.portExclusionsActive = Boolean(e.target.checked);
  recomputePipelineView();
});

el('chkDateFilters').addEventListener('change', (e) => {
  state.dateFiltersActive = Boolean(e.target.checked);
  recomputePipelineView();
});

el('btnCopyPortExclTable').addEventListener('click', () =>
  copyExcludedListTable(state.snapshotMeta?.exclusions?.portExcluded || [], 'port-excluded')
);
el('btnCopyPortExclImos').addEventListener('click', () =>
  copyExcludedListImos(state.snapshotMeta?.exclusions?.portExcluded || [], 'port-excluded')
);
el('btnCopyDateExclTable').addEventListener('click', () =>
  copyExcludedListTable(state.snapshotMeta?.exclusions?.dateExcluded || [], 'date-excluded')
);
el('btnCopyDateExclImos').addEventListener('click', () =>
  copyExcludedListImos(state.snapshotMeta?.exclusions?.dateExcluded || [], 'date-excluded')
);
el('btnCopyMutualTable').addEventListener('click', () =>
  copyExcludedListTable(state.snapshotMeta?.exclusions?.mutuallyExcluded || [], 'mutually excluded')
);
el('btnCopyMutualImos').addEventListener('click', () =>
  copyExcludedListImos(state.snapshotMeta?.exclusions?.mutuallyExcluded || [], 'mutually excluded')
);
el('btnCopyBadData').addEventListener('click', () =>
  copyExcludedListTable(state.snapshotMeta?.badDataSet || [], 'bad data', true)
);
el('btnCopyCandidates').addEventListener('click', () => {
  const candidates = state.snapshotMeta?.portLookupCandidates || [];
  if (!candidates.length) {
    showToast('No port lookup candidates to copy.', 'info');
    return;
  }
  const text = candidates.map((c) => `${c.port}\t${c.count}\t${(c.imos || []).join(', ')}`).join('\n');
  copyTextToClipboard(text, `${candidates.length} port lookup candidates copied to clipboard.`);
});
el('btnCopyNotFound').addEventListener('click', () => {
  const list = state.snapshotMeta?.notFoundImos || [];
  if (!list.length) {
    showToast('No Not Found IMOs to copy.', 'info');
    return;
  }
  copyTextToClipboard(list.join('\n'), `${list.length} Not Found IMOs copied to clipboard.`);
});

// --- Config Files Tab (Friendly JSON & Raw JSON Viewer) ---

const CONFIG_FILE_HELP = {
  'payload.json': {
    summary:
      'Controls which VesselTracker API mode runs and the exact list of vessel IMO numbers requested on every fetch.',
    bullets: [
      '<strong>mode</strong>: <code>aisData</code> queries specific IMOs via <code>POST /api/v1/AISData</code>; <code>userlist</code> fetches your saved VesselTracker user list.',
      '<strong>imo</strong>: Array of IMO numbers submitted to the API. Any IMO not present in the final valid results is reported under <strong>Not Found</strong>.',
      'Edit and save this list in the <strong>Request Parameters</strong> tab (or edit <code>config/payload.json</code> directly).',
    ],
  },
  'settings.json': {
    summary:
      'Controls the automated fetch schedule, snapshot house cleaning, API endpoints, and optional Google Sheets integration.',
    bullets: [
      '<strong>schedule</strong>: Turns the automated timer ON/OFF and defines repeating intervals or daily times, active days of week, and timezone.',
      '<strong>maxSnapshotsToKeep</strong>: Automatically prunes older CSV + metadata snapshots after each run (<code>0</code> = keep all).',
      '<strong>apiUrl / aisDataUrl</strong>: VesselTracker REST endpoints used during fetches.',
      '<strong>googleSheet*</strong>: Optional Google Sheet URL, ID, tab name, and published CSV URL.',
    ],
  },
  'public-settings.json': {
    summary:
      'Sanitized, non-secret copy of Fetch Settings published for the static dashboard view.',
    bullets: [
      'Includes timezone, snapshot retention count, and active schedule rules.',
      'Never includes private API keys, webhooks, or credentials.',
    ],
  },
  'date-filters.json': {
    summary:
      'Defines both the allowed destination countries for validation (Step 4) and the ETA cutoff offsets for post-load Date Filters (Step 5).',
    bullets: [
      '<strong>Allowed countries</strong>: Any vessel whose resolved destination country is not in an active column (<code>aisData: true</code> for AIS Data, <code>vesselPositions: true</code> for User List) is auto-removed as an invalid country.',
      '<strong>selectedValue</strong>: Day offset from UTC today used for <code>vesselPositions</code>. For <code>aisData</code>, a <code>-14</code> day UTC offset is always hardcoded.',
      '<strong>countries</strong>: 2-letter ISO country codes mapped to full names via <code>config/country-lookup.json</code>.',
    ],
  },
  'port-exclusions.json': {
    summary:
      'Lists specific Country Code + Port pairs excluded during post-load filtering (Step 5, ON by default).',
    bullets: [
      '<strong>Matching rule</strong>: Case-insensitive match against a vessel’s resolved <code>Dest.</code> and <code>Dest. Country</code>.',
      '<strong>All entries are active</strong>: Every item in this file is enabled automatically — delete an entry from the file to stop excluding that port.',
      'You can toggle <strong>AIS Port Excl.</strong> ON/OFF anytime on the <strong>Data &amp; Sheets</strong> tab to inspect excluded vessels.',
    ],
  },
  'country-lookup.json': {
    summary:
      'Reference table mapping 2-letter ISO country codes (<code>CountryCode</code>) to standardized full country names (<code>CountryFullName</code>).',
    bullets: [
      'Used in <strong>Step 4</strong> to convert <code>goodCountryCode</code> from Port Lookup rules and allowed codes from Date Inclusions into full country names.',
      'Used in <strong>Step 5</strong> to resolve <code>CountryCode</code> in Port Exclusions.',
      'Used in <strong>Step 6</strong> clipboard exports (<code>Copy Table</code> / <code>Copy 5 Cols</code>) to reverse-lookup the 2-letter <code>Country Code</code>.',
    ],
  },
  'port-lookup.json': {
    summary:
      'Standardizes messy or abbreviated raw AIS destination strings (<code>aisVoyage.dest</code>) into clean port and country names (Step 4).',
    bullets: [
      '<strong>badPort</strong>: Matched after sanitizing <code>aisVoyage.dest</code> and extracting everything after the last <code>&gt;</code>.',
      '<strong>goodPort</strong>: Overwrites <code>voyageDetails.destination</code> when matched.',
      '<strong>goodCountryCode</strong>: Resolved via <code>country-lookup.json</code> to overwrite <code>voyageDetails.portCountry</code>.',
      'Unmatched destinations with blank port details are tracked under <strong>Candidates</strong> on the Data tab.',
    ],
  },
};

function openConfigInfoModal(fileName) {
  const fileMeta = state.configFiles.find((f) => f.name === fileName);
  const help = CONFIG_FILE_HELP[fileName] || {
    summary: fileMeta?.description || 'JSON configuration file used by Vessel Tracker Auto.',
    bullets: [],
  };
  el('configInfoModalTitle').textContent = fileMeta?.title || fileName;
  el('configInfoModalFile').textContent = `config/${fileName}`;
  const bulletsHtml = help.bullets.length
    ? `<ul>${help.bullets.map((b) => `<li>${b}</li>`).join('')}</ul>`
    : '';
  el('configInfoModalBody').innerHTML = `<p>${help.summary}</p>${bulletsHtml}`;
  el('configInfoModalBackdrop').classList.remove('hidden');
}

function closeConfigInfoModal() {
  el('configInfoModalBackdrop').classList.add('hidden');
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes)) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function highlightJsonHtml(jsonText) {
  const escaped = escapeHtml(jsonText);
  return escaped.replace(
    /("(\\u[a-zA-Z0-9]{4}|\\[^u]|[^\\"])*"(\s*:)?|\b(true|false|null)\b|-?\d+(?:\.\d*)?(?:[eE][+-]?\d+)?)/g,
    (match) => {
      if (match.startsWith('"')) {
        if (match.endsWith(':')) {
          return `<span class="json-syn-key">${match}</span>`;
        }
        return `<span class="json-syn-str">${match}</span>`;
      }
      if (match === 'true' || match === 'false') {
        return `<span class="json-syn-bool">${match}</span>`;
      }
      if (match === 'null') {
        return `<span class="json-syn-null">${match}</span>`;
      }
      return `<span class="json-syn-num">${match}</span>`;
    }
  );
}

function lookupCountryFullNameByCode(code) {
  if (!code) return '';
  const upper = String(code).toUpperCase();
  const found = state.countryLookup.find((c) => String(c.CountryCode || '').toUpperCase() === upper);
  return found ? found.CountryFullName : '';
}

async function loadConfigFilesList() {
  try {
    if (state.isLocalServer) {
      const res = await fetch('/api/config-files');
      if (res.ok) {
        const data = await res.json();
        state.configFiles = Array.isArray(data.files) ? data.files : [];
      }
    } else {
      const staticCandidates = [
        { name: 'payload.json', title: 'Payload & IMOs', description: 'Active query mode and IMO list' },
        { name: 'public-settings.json', title: 'Fetch Settings', description: 'Schedule and retention settings' },
        { name: 'date-filters.json', title: 'Date Inclusions', description: 'Allowed country columns and day offsets' },
        { name: 'port-exclusions.json', title: 'Port Exclusions', description: 'Post-load excluded ports by country' },
        { name: 'country-lookup.json', title: 'Country Lookup', description: 'ISO country codes to full country names' },
        { name: 'port-lookup.json', title: 'Port Lookup', description: 'Raw AIS destination to standardized port/country rules' },
      ];
      const available = [];
      for (const item of staticCandidates) {
        try {
          const r = await fetch(`./config/${encodeURIComponent(item.name)}`, { method: 'HEAD' });
          if (r.ok) available.push({ ...item, itemCount: null, sizeBytes: null });
        } catch {
          // ignore unavailable
        }
      }
      state.configFiles = available;
    }
  } catch {
    state.configFiles = [];
  }

  el('configsTabCount').textContent = String(state.configFiles.length);
  renderConfigFileCards();
}

function renderConfigFileCards() {
  const container = el('configFileCards');
  container.innerHTML = '';
  if (!state.configFiles.length) {
    container.innerHTML = '<div class="muted">No JSON configuration files found in config/.</div>';
    return;
  }

  const frag = document.createDocumentFragment();
  for (const file of state.configFiles) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `config-file-card${state.activeConfigName === file.name ? ' active' : ''}`;
    btn.setAttribute('role', 'tab');
    btn.setAttribute('aria-selected', state.activeConfigName === file.name ? 'true' : 'false');

    const countText =
      file.itemCount != null
        ? `${file.itemCount.toLocaleString()} ${file.rootType === 'array' ? 'items' : 'keys'}`
        : '';
    const sizeText = file.sizeBytes != null ? formatBytes(file.sizeBytes) : '';
    const badge = countText || sizeText || 'JSON';

    const help = CONFIG_FILE_HELP[file.name];
    const infoTooltip = help ? help.summary : (file.description || 'Configuration info');

    btn.innerHTML = `
      <div class="config-card-top">
        <span class="config-card-title">${escapeHtml(file.title)}</span>
        <div class="config-card-top-right">
          <span class="pill pill-muted">${escapeHtml(badge)}</span>
          <span class="info-icon-btn" role="button" tabindex="0" data-info-file="${escapeHtml(file.name)}" title="${escapeHtml(infoTooltip)}" aria-label="About ${escapeHtml(file.title)}">i</span>
        </div>
      </div>
      <div class="config-card-file">config/${escapeHtml(file.name)}${sizeText && countText ? ` · ${escapeHtml(sizeText)}` : ''}</div>
      <div class="config-card-desc">${escapeHtml(file.description || '')}</div>
    `;
    const infoBtn = btn.querySelector('.info-icon-btn');
    infoBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      openConfigInfoModal(file.name);
    });
    infoBtn.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        e.stopPropagation();
        openConfigInfoModal(file.name);
      }
    });
    btn.addEventListener('click', () => loadConfigFile(file.name));
    frag.appendChild(btn);
  }
  container.appendChild(frag);
}

async function loadConfigFile(fileName) {
  if (!fileName) return;
  state.activeConfigName = fileName;
  state.configPage = 1;
  state.configSortCol = null;
  state.configSortAsc = true;
  state.configColFilters = {};
  el('configSearchInput').value = '';
  renderConfigFileCards();

  const meta = state.configFiles.find((f) => f.name === fileName);
  el('configViewerTitle').textContent = meta ? `${meta.title} (config/${fileName})` : `config/${fileName}`;
  el('configViewerSubtitle').textContent = 'Loading...';
  el('configViewerContent').innerHTML =
    '<div class="empty-state"><span class="spinner spinner-lg"></span><p>Loading JSON...</p></div>';
  el('configPagerRow').classList.add('hidden');

  try {
    const url = state.isLocalServer
      ? `/api/config-file?name=${encodeURIComponent(fileName)}`
      : `./config/${encodeURIComponent(fileName)}`;
    const res = await fetch(url, { cache: 'no-store' });
    if (!res.ok) throw new Error(`Could not load config/${fileName} (HTTP ${res.status})`);
    const raw = await res.text();
    const parsed = JSON.parse(raw);

    state.activeConfigRaw = raw;
    state.activeConfigData = parsed;

    const itemCount = Array.isArray(parsed)
      ? `${parsed.length.toLocaleString()} item(s)`
      : parsed && typeof parsed === 'object'
        ? `${Object.keys(parsed).length} top-level key(s)`
        : 'Value';
    const sizeStr = formatBytes(new Blob([raw]).size);
    const updatedStr = meta?.updatedAt
      ? ` · Updated ${formatDateInTz(meta.updatedAt, state.schedule?.timeZone)}`
      : '';
    el('configViewerSubtitle').textContent = `${itemCount} · ${sizeStr}${updatedStr}`;

    renderConfigViewer();
  } catch (err) {
    el('configViewerSubtitle').textContent = 'Load failed';
    el('configViewerContent').innerHTML = `<div class="empty-state"><h3>Could not read config/${escapeHtml(fileName)}</h3><p>${escapeHtml(err.message)}</p></div>`;
  }
}

function getConfigTableColumns(rawArray) {
  const colSet = new Set();
  const sampleLimit = Math.min((rawArray || []).length, 50);
  for (let i = 0; i < sampleLimit; i++) {
    const item = rawArray[i];
    if (item && typeof item === 'object' && !Array.isArray(item)) {
      for (const k of Object.keys(item)) colSet.add(k);
    }
  }
  const cols = Array.from(colSet);
  const showResolvedCountry =
    (cols.includes('CountryCode') || cols.includes('goodCountryCode')) && !cols.includes('CountryFullName');
  if (showResolvedCountry) {
    cols.push('__countryName');
  }
  return cols;
}

function getConfigColumnLabel(col) {
  return col === '__countryName' ? 'Country Name' : col;
}

function getConfigCellValue(item, col) {
  if (col === '__countryName') {
    const code = item?.CountryCode || item?.goodCountryCode || '';
    return lookupCountryFullNameByCode(code) || '';
  }
  const val = item?.[col];
  return val === null || val === undefined ? '' : val;
}

function hasActiveConfigFilters() {
  if (el('configSearchInput').value.trim()) return true;
  return Object.values(state.configColFilters).some((v) => String(v || '').trim() !== '');
}

function getFilteredConfigData() {
  const data = state.activeConfigData;
  const query = el('configSearchInput').value.trim().toLowerCase();
  const activeColEntries = Object.entries(state.configColFilters)
    .map(([col, val]) => [col, String(val || '').trim().toLowerCase()])
    .filter(([, val]) => val !== '');

  if (Array.isArray(data)) {
    const isObjArray = data.length > 0 && data[0] && typeof data[0] === 'object' && !Array.isArray(data[0]);
    const showResolvedCountry =
      isObjArray &&
      (Object.hasOwn(data[0], 'CountryCode') || Object.hasOwn(data[0], 'goodCountryCode')) &&
      !Object.hasOwn(data[0], 'CountryFullName');

    let matched = data;
    const isFiltered = Boolean(query) || activeColEntries.length > 0;

    if (isFiltered) {
      matched = data.filter((item) => {
        if (query) {
          let globalHit = false;
          if (item && typeof item === 'object') {
            for (const val of Object.values(item)) {
              if (Array.isArray(val)) {
                if (val.some((v) => String(v).toLowerCase().includes(query))) {
                  globalHit = true;
                  break;
                }
              } else if (val != null && String(val).toLowerCase().includes(query)) {
                globalHit = true;
                break;
              }
            }
            if (!globalHit && showResolvedCountry) {
              const resolved = String(getConfigCellValue(item, '__countryName')).toLowerCase();
              if (resolved.includes(query)) globalHit = true;
            }
          } else if (String(item ?? '').toLowerCase().includes(query)) {
            globalHit = true;
          }
          if (!globalHit) return false;
        }

        for (const [col, filterText] of activeColEntries) {
          const cellVal = String(getConfigCellValue(item, col) ?? '').toLowerCase();
          if (!cellVal.includes(filterText)) return false;
        }
        return true;
      });
    }

    if (state.configSortCol && isObjArray) {
      const col = state.configSortCol;
      const dir = state.configSortAsc ? 1 : -1;
      matched = [...matched].sort((a, b) => {
        const av = getConfigCellValue(a, col);
        const bv = getConfigCellValue(b, col);
        const an = Number(av);
        const bn = Number(bv);
        if (av !== '' && bv !== '' && !Number.isNaN(an) && !Number.isNaN(bn)) {
          return (an - bn) * dir;
        }
        return String(av).toLowerCase().localeCompare(String(bv).toLowerCase()) * dir;
      });
    }

    return { data: matched, total: matched.length, filtered: isFiltered };
  }

  if (!query) return { data, total: null, filtered: false };

  if (data && typeof data === 'object') {
    const matchedObj = {};
    for (const [k, v] of Object.entries(data)) {
      const hay = `${k} ${JSON.stringify(v)}`.toLowerCase();
      if (hay.includes(query)) matchedObj[k] = v;
    }
    return { data: matchedObj, total: Object.keys(matchedObj).length, filtered: true };
  }

  return { data, total: null, filtered: false };
}

function renderFriendlyValueEl(val) {
  const wrap = document.createElement('div');
  wrap.className = 'json-kv-val';

  if (val === null || val === undefined) {
    const span = document.createElement('span');
    span.className = 'json-val-null';
    span.textContent = 'null';
    wrap.appendChild(span);
    return wrap;
  }
  if (typeof val === 'boolean') {
    const span = document.createElement('span');
    span.className = val ? 'json-val-bool-true' : 'json-val-bool-false';
    span.textContent = val ? 'Yes (true)' : 'No (false)';
    wrap.appendChild(span);
    return wrap;
  }
  if (typeof val === 'number') {
    const span = document.createElement('span');
    span.className = 'json-val-num';
    span.textContent = String(val);
    wrap.appendChild(span);
    return wrap;
  }
  if (typeof val === 'string') {
    const span = document.createElement('span');
    span.className = val === '' ? 'json-val-null' : 'json-val-str';
    span.textContent = val === '' ? '(empty)' : val;
    wrap.appendChild(span);
    return wrap;
  }
  if (Array.isArray(val)) {
    if (val.length === 0) {
      const span = document.createElement('span');
      span.className = 'json-val-null';
      span.textContent = '(empty list)';
      wrap.appendChild(span);
      return wrap;
    }
    const allPrimitives = val.every((x) => x === null || typeof x !== 'object');
    if (allPrimitives) {
      const list = document.createElement('div');
      list.className = 'json-pill-list';
      for (const item of val) {
        const chip = document.createElement('span');
        chip.className = 'json-chip';
        chip.textContent = String(item);
        list.appendChild(chip);
      }
      wrap.appendChild(list);
      return wrap;
    }
    const pre = document.createElement('pre');
    pre.className = 'json-raw-pre';
    pre.innerHTML = highlightJsonHtml(JSON.stringify(val, null, 2));
    wrap.appendChild(pre);
    return wrap;
  }
  if (typeof val === 'object') {
    const nested = document.createElement('div');
    nested.className = 'json-nested-box json-kv-grid';
    for (const [k, v] of Object.entries(val)) {
      const row = document.createElement('div');
      row.className = 'json-kv-row';
      const keyEl = document.createElement('div');
      keyEl.className = 'json-kv-key';
      keyEl.textContent = k;
      row.append(keyEl, renderFriendlyValueEl(v));
      nested.appendChild(row);
    }
    wrap.appendChild(nested);
    return wrap;
  }
  wrap.textContent = String(val);
  return wrap;
}

function renderDateFiltersFriendly(columns, container) {
  if (!columns.length) {
    container.innerHTML = '<div class="empty-state"><h3>No matching date-inclusion columns</h3></div>';
    return;
  }
  const grid = document.createElement('div');
  grid.className = 'date-cols-grid';

  columns.forEach((col, idx) => {
    const card = document.createElement('div');
    card.className = 'date-col-card';

    const offset = Number(col.selectedValue ?? 0);
    const offsetStr = offset > 0 ? `+${offset}d` : `${offset}d`;

    const header = document.createElement('div');
    header.className = 'date-col-header';
    header.innerHTML = `
      <strong>Column ${idx + 1}</strong>
      <span class="pill pill-muted" title="Vessel Positions day offset (AIS Data always uses -14d)">Offset: ${escapeHtml(offsetStr)}</span>
    `;

    const badges = document.createElement('div');
    badges.className = 'date-col-badges';
    badges.innerHTML = `
      <span class="pill ${col.vesselPositions ? 'pill-ok' : 'pill-warn'}">Vessels: ${col.vesselPositions ? 'ON' : 'OFF'}</span>
      <span class="pill ${col.aisData ? 'pill-ok' : 'pill-warn'}">AIS Data: ${col.aisData ? 'ON' : 'OFF'}</span>
      <span class="pill pill-muted">${(col.countries || []).length} countries</span>
    `;

    const list = document.createElement('div');
    list.className = 'json-pill-list';
    if (!col.countries || col.countries.length === 0) {
      const empty = document.createElement('span');
      empty.className = 'json-val-null';
      empty.textContent = '(no countries)';
      list.appendChild(empty);
    } else {
      for (const code of col.countries) {
        const chip = document.createElement('span');
        chip.className = 'json-chip';
        const fullName = lookupCountryFullNameByCode(code);
        chip.textContent = fullName ? `${code} · ${fullName}` : code;
        list.appendChild(chip);
      }
    }

    card.append(header, badges, list);
    grid.appendChild(card);
  });

  container.appendChild(grid);
}

let configColFilterTimer = null;

function renderArrayTableFriendly(items, container, cols) {
  let table = container.querySelector(`table.config-table[data-config-file="${CSS.escape(state.activeConfigName)}"]`);

  if (!table) {
    container.innerHTML = '';
    const wrap = document.createElement('div');
    wrap.className = 'table-wrapper';
    table = document.createElement('table');
    table.className = 'config-table';
    table.dataset.configFile = state.activeConfigName;

    const thead = document.createElement('thead');

    // Row 1: Clickable Sortable Column Headers
    const trHead = document.createElement('tr');
    const numTh = document.createElement('th');
    numTh.textContent = '#';
    trHead.appendChild(numTh);

    for (const col of cols) {
      const th = document.createElement('th');
      th.className = 'sortable-th';
      th.dataset.col = col;
      th.title = `Sort by ${getConfigColumnLabel(col)}`;
      th.addEventListener('click', () => {
        if (state.configSortCol === col) {
          state.configSortAsc = !state.configSortAsc;
        } else {
          state.configSortCol = col;
          state.configSortAsc = true;
        }
        state.configPage = 1;
        renderConfigViewer();
      });
      trHead.appendChild(th);
    }
    thead.appendChild(trHead);

    // Row 2: Per-Column Filter Inputs
    const trFilter = document.createElement('tr');
    trFilter.className = 'col-filter-row';

    const clearTh = document.createElement('th');
    const clearBtn = document.createElement('button');
    clearBtn.type = 'button';
    clearBtn.className = 'btn btn-ghost col-filter-clear hidden';
    clearBtn.dataset.clearFilters = '1';
    clearBtn.textContent = 'Clear';
    clearBtn.title = 'Clear search and all column filters';
    clearBtn.addEventListener('click', () => {
      el('configSearchInput').value = '';
      state.configColFilters = {};
      state.configPage = 1;
      table.querySelectorAll('input.col-filter-input').forEach((inp) => {
        inp.value = '';
      });
      renderConfigViewer();
    });
    clearTh.appendChild(clearBtn);
    trFilter.appendChild(clearTh);

    for (const col of cols) {
      const th = document.createElement('th');
      const input = document.createElement('input');
      input.type = 'search';
      input.className = 'col-filter-input';
      input.dataset.col = col;
      input.placeholder = `Filter ${getConfigColumnLabel(col)}...`;
      input.value = state.configColFilters[col] || '';
      input.addEventListener('input', (e) => {
        state.configColFilters[col] = e.target.value;
        clearTimeout(configColFilterTimer);
        configColFilterTimer = setTimeout(() => {
          state.configPage = 1;
          renderConfigViewer();
        }, 120);
      });
      th.appendChild(input);
      trFilter.appendChild(th);
    }
    thead.appendChild(trFilter);

    const tbody = document.createElement('tbody');
    table.append(thead, tbody);
    wrap.appendChild(table);
    container.appendChild(wrap);
  }

  // Update sort indicators & clear button visibility without destroying focused filter inputs
  table.querySelectorAll('th.sortable-th').forEach((th) => {
    const col = th.dataset.col;
    const isActive = state.configSortCol === col;
    th.classList.toggle('sort-active', isActive);
    const arrow = isActive ? (state.configSortAsc ? '▲' : '▼') : '⇅';
    th.innerHTML = `${escapeHtml(getConfigColumnLabel(col))}<span class="sort-arrow">${arrow}</span>`;
  });

  const clearBtn = table.querySelector('[data-clear-filters="1"]');
  if (clearBtn) {
    clearBtn.classList.toggle('hidden', !hasActiveConfigFilters());
  }

  const tbody = table.querySelector('tbody');
  tbody.innerHTML = '';

  if (!items.length) {
    const tr = document.createElement('tr');
    const td = document.createElement('td');
    td.colSpan = cols.length + 1;
    td.className = 'muted';
    td.style.textAlign = 'center';
    td.style.padding = '24px';
    td.textContent = 'No matching entries for the current filter.';
    tr.appendChild(td);
    tbody.appendChild(tr);
    return;
  }

  const startIndex = (state.configPage - 1) * state.configPageSize;
  const frag = document.createDocumentFragment();

  items.forEach((item, idx) => {
    const tr = document.createElement('tr');
    const tdIdx = document.createElement('td');
    tdIdx.className = 'muted';
    tdIdx.textContent = String(startIndex + idx + 1);
    tr.appendChild(tdIdx);

    for (const col of cols) {
      const td = document.createElement('td');
      const val = getConfigCellValue(item, col);
      if (typeof val === 'boolean') {
        const pill = document.createElement('span');
        pill.className = `pill ${val ? 'pill-ok' : 'pill-warn'}`;
        pill.textContent = val ? 'Enabled' : 'Disabled';
        td.appendChild(pill);
      } else if (col === 'CountryCode' || col === 'goodCountryCode') {
        const chip = document.createElement('span');
        chip.className = 'json-chip';
        chip.textContent = String(val ?? '');
        td.appendChild(chip);
      } else if (col === '__countryName') {
        td.textContent = val ? String(val) : '—';
      } else {
        td.textContent = val === null || val === undefined ? '' : String(val);
      }
      tr.appendChild(td);
    }

    frag.appendChild(tr);
  });

  tbody.appendChild(frag);
}

function renderConfigViewer() {
  const container = el('configViewerContent');
  const pagerRow = el('configPagerRow');

  el('btnConfigViewFriendly').classList.toggle('active', state.configViewMode === 'friendly');
  el('btnConfigViewRaw').classList.toggle('active', state.configViewMode === 'raw');

  if (state.activeConfigData === null || state.activeConfigData === undefined) {
    pagerRow.classList.add('hidden');
    container.innerHTML = '<div class="empty-state"><h3>Select a config file above</h3></div>';
    return;
  }

  const { data } = getFilteredConfigData();
  const isArray = Array.isArray(data);
  const pageSize = state.configViewMode === 'raw' ? 200 : state.configPageSize;

  let displayData = data;
  if (isArray && data.length > pageSize) {
    const totalPages = Math.max(1, Math.ceil(data.length / pageSize));
    state.configPage = Math.min(Math.max(1, state.configPage), totalPages);
    const start = (state.configPage - 1) * pageSize;
    const end = Math.min(data.length, start + pageSize);
    displayData = data.slice(start, end);

    pagerRow.classList.remove('hidden');
    el('configPagerInfo').textContent = `Showing ${(start + 1).toLocaleString()}–${end.toLocaleString()} of ${data.length.toLocaleString()} entries (Page ${state.configPage} of ${totalPages})`;
    el('btnConfigPrevPage').disabled = state.configPage <= 1;
    el('btnConfigNextPage').disabled = state.configPage >= totalPages;
  } else {
    state.configPage = 1;
    if (isArray && hasActiveConfigFilters()) {
      pagerRow.classList.remove('hidden');
      el('configPagerInfo').textContent = `Showing ${data.length.toLocaleString()} matching of ${state.activeConfigData.length.toLocaleString()} entries`;
      el('btnConfigPrevPage').disabled = true;
      el('btnConfigNextPage').disabled = true;
    } else {
      pagerRow.classList.add('hidden');
    }
  }

  if (state.configViewMode === 'raw') {
    container.innerHTML = '';
    const pre = document.createElement('pre');
    pre.className = 'json-raw-pre';
    pre.innerHTML = highlightJsonHtml(JSON.stringify(displayData, null, 2));
    container.appendChild(pre);
    return;
  }

  // Friendly View
  if (state.activeConfigName === 'date-filters.json' && Array.isArray(displayData)) {
    container.innerHTML = '';
    renderDateFiltersFriendly(displayData, container);
    return;
  }

  if (Array.isArray(state.activeConfigData)) {
    const cols = getConfigTableColumns(state.activeConfigData);
    if (cols.length > 0) {
      renderArrayTableFriendly(displayData, container, cols);
      return;
    }
    container.innerHTML = '';
    container.appendChild(renderFriendlyValueEl(displayData));
    return;
  }

  container.innerHTML = '';
  if (displayData && typeof displayData === 'object') {
    const entries = Object.entries(displayData);
    if (!entries.length) {
      container.innerHTML = '<div class="empty-state"><h3>No matching keys</h3></div>';
      return;
    }
    const grid = document.createElement('div');
    grid.className = 'json-kv-grid';
    for (const [k, v] of entries) {
      const row = document.createElement('div');
      row.className = 'json-kv-row';
      const keyEl = document.createElement('div');
      keyEl.className = 'json-kv-key';
      keyEl.textContent = k;

      if (state.activeConfigName === 'payload.json' && k === 'imo' && Array.isArray(v)) {
        const imoWrap = document.createElement('div');
        imoWrap.className = 'payload-imo-wrap';

        const defaultImos = v.map(Number).filter((n) => !Number.isNaN(n));
        const currentText =
          state.sessionImosText !== null ? state.sessionImosText : defaultImos.join('\n');

        const header = document.createElement('div');
        header.className = 'payload-imo-header';
        const countLabel = document.createElement('span');
        countLabel.className = 'muted';

        const actions = document.createElement('div');
        actions.className = 'toolbar-buttons';

        const copyBtn = document.createElement('button');
        copyBtn.type = 'button';
        copyBtn.className = 'btn btn-secondary btn-xs';
        copyBtn.textContent = 'Copy IMOs';

        const resetBtn = document.createElement('button');
        resetBtn.type = 'button';
        resetBtn.className = 'btn btn-ghost btn-xs';
        resetBtn.textContent = 'Reset to Default';

        const fetchCustomBtn = document.createElement('button');
        fetchCustomBtn.type = 'button';
        fetchCustomBtn.className = 'btn btn-primary btn-xs';
        fetchCustomBtn.textContent = 'Fetch Now with These IMOs';

        const textarea = document.createElement('textarea');
        textarea.className = 'payload-imo-textarea';
        textarea.spellcheck = false;
        textarea.placeholder = 'Enter IMO numbers (one per line, comma, or space separated)...';
        textarea.rows = Math.max(12, Math.min(24, defaultImos.length + 4));
        textarea.value = currentText;

        const syncImoEditorState = () => {
          const parsed = parseImoInput(textarea.value);
          const isSameAsDefault =
            parsed.valid.length === defaultImos.length &&
            parsed.valid.every((num, idx) => num === defaultImos[idx]);

          if (isSameAsDefault) {
            state.sessionImos = null;
            state.sessionImosText = null;
          } else {
            state.sessionImos = parsed.valid;
            state.sessionImosText = textarea.value;
          }

          const parts = [
            `${parsed.valid.length.toLocaleString()} valid IMO${parsed.valid.length === 1 ? '' : 's'}`,
          ];
          if (parsed.duplicates) parts.push(`${parsed.duplicates} dup ignored`);
          if (parsed.invalid.length) parts.push(`${parsed.invalid.length} invalid ignored`);

          if (isSameAsDefault) {
            countLabel.textContent = `${parts.join(' · ')} · Default list (editable for next fetch)`;
            resetBtn.classList.add('hidden');
          } else if (parsed.valid.length === 0) {
            countLabel.textContent = '0 valid IMOs — Fetch Now will fall back to default list';
            resetBtn.classList.remove('hidden');
          } else {
            countLabel.textContent = `${parts.join(' · ')} · Temporary override active for Fetch Now (not saved to disk)`;
            resetBtn.classList.remove('hidden');
          }

          fetchCustomBtn.disabled = parsed.valid.length === 0;
        };

        textarea.addEventListener('input', syncImoEditorState);

        copyBtn.addEventListener('click', () => {
          const parsed = parseImoInput(textarea.value);
          if (!parsed.valid.length) {
            showToast('No valid IMOs to copy.', 'error');
            return;
          }
          copyTextToClipboard(parsed.valid.join('\n'), `Copied ${parsed.valid.length} IMO numbers to clipboard.`);
        });

        resetBtn.addEventListener('click', () => {
          textarea.value = defaultImos.join('\n');
          syncImoEditorState();
          showToast('Reset IMO list to default payload.json values.', 'info');
        });

        fetchCustomBtn.addEventListener('click', () => {
          syncImoEditorState();
          runFetchWithActiveImos(fetchCustomBtn, 'Fetch Now with These IMOs');
        });

        actions.append(copyBtn, resetBtn, fetchCustomBtn);
        header.append(countLabel, actions);
        imoWrap.append(header, textarea);
        row.append(keyEl, imoWrap);
        syncImoEditorState();
      } else {
        row.append(keyEl, renderFriendlyValueEl(v));
      }
      grid.appendChild(row);
    }
    container.appendChild(grid);
    return;
  }

  container.appendChild(renderFriendlyValueEl(displayData));
}

let configSearchTimer = null;
el('configSearchInput').addEventListener('input', () => {
  clearTimeout(configSearchTimer);
  configSearchTimer = setTimeout(() => {
    state.configPage = 1;
    renderConfigViewer();
  }, 120);
});

el('btnConfigViewFriendly').addEventListener('click', () => {
  state.configViewMode = 'friendly';
  state.configPage = 1;
  renderConfigViewer();
});

el('btnConfigViewRaw').addEventListener('click', () => {
  state.configViewMode = 'raw';
  state.configPage = 1;
  renderConfigViewer();
});

el('btnConfigPrevPage').addEventListener('click', () => {
  if (state.configPage > 1) {
    state.configPage--;
    renderConfigViewer();
  }
});

el('btnConfigNextPage').addEventListener('click', () => {
  state.configPage++;
  renderConfigViewer();
});

el('btnConfigCopyJson').addEventListener('click', () => {
  if (state.activeConfigData == null) {
    showToast('Select a config file first.', 'error');
    return;
  }
  const { data, filtered } = getFilteredConfigData();
  const text = filtered ? JSON.stringify(data, null, 2) : state.activeConfigRaw || JSON.stringify(data, null, 2);
  copyTextToClipboard(
    text,
    `Copied ${filtered ? 'filtered ' : ''}config/${state.activeConfigName} JSON to clipboard.`
  );
});

el('btnConfigDownloadJson').addEventListener('click', () => {
  if (!state.activeConfigName || state.activeConfigData == null) {
    showToast('Select a config file first.', 'error');
    return;
  }
  const blob = new Blob([state.activeConfigRaw || JSON.stringify(state.activeConfigData, null, 2)], {
    type: 'application/json;charset=utf-8;',
  });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = state.activeConfigName;
  link.click();
  URL.revokeObjectURL(link.href);
});

el('btnConfigRefresh').addEventListener('click', async () => {
  await loadConfigFilesList();
  if (state.activeConfigName) {
    await loadConfigFile(state.activeConfigName);
  }
  showToast('Refreshed configuration files.', 'ok');
});

el('btnCloseConfigInfoModal').addEventListener('click', closeConfigInfoModal);
el('configInfoModalBackdrop').addEventListener('click', (e) => {
  if (e.target === el('configInfoModalBackdrop')) closeConfigInfoModal();
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !el('configInfoModalBackdrop').classList.contains('hidden')) {
    closeConfigInfoModal();
  }
});

init();
