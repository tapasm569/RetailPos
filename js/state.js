const CLIENT_ID = 'cli_' + Math.random().toString(36).slice(2, 10);
const LOCAL_PREFIX = 'retail_pos_v5_';
const SAVED_USER_KEY = 'retail_pos_logged_user_v5';
const LINKED_STORE_KEY = 'retail_pos_linked_store_uid';
const LOCAL_API_KEY = 'retail_pos_gst_apikey_local';
const SYNC_QUEUE_PREFIX = 'retail_pos_sync_queue_v1_';
const LOCAL_COUNTER_CODE_KEY = 'retail_pos_counter_code_local_v1';
const LOCAL_USE_COUNTER_CODE_KEY = 'retail_pos_use_counter_code_v1';
const LOCAL_COUNTER_CONFIGURED_KEY = 'retail_pos_counter_configured_v1';
const LOCAL_INV_SEQ_KEY = 'retail_pos_inv_seq_local_v1';

function safeDocId(id) {
  return String(id || '').replace(/\//g, '_');
}

function validateCounterCode(raw) {
  const clean = String(raw || '').trim().toUpperCase();
  return /^[A-Z0-9]{1,3}$/.test(clean) ? clean : '';
}

function isCounterConfiguredOnThisPc() {
  try { return localStorage.getItem(LOCAL_COUNTER_CONFIGURED_KEY) === '1'; } catch (_) { return false; }
}

function markCounterConfiguredOnThisPc() {
  try { localStorage.setItem(LOCAL_COUNTER_CONFIGURED_KEY, '1'); } catch (_) {}
}

function isUsingCounterCode() {
  if (typeof IS_SALESPERSON_APP !== 'undefined' && IS_SALESPERSON_APP) return true;
  if (typeof isSalespersonMode === 'function' && isSalespersonMode()) return true;
  try {
    const v = localStorage.getItem(LOCAL_USE_COUNTER_CODE_KEY);
    if (v === '0') return false;
    if (v === '1') return true;
  } catch (_) {}
  return false;
}

function setUseCounterCode(enabled) {
  try { localStorage.setItem(LOCAL_USE_COUNTER_CODE_KEY, enabled ? '1' : '0'); } catch (_) {}
}

function getLocalCounterCode() {
  try {
    const saved = validateCounterCode(localStorage.getItem(LOCAL_COUNTER_CODE_KEY));
    if (saved) return saved;
  } catch (_) {}
  if (typeof IS_SALESPERSON_APP !== 'undefined' && IS_SALESPERSON_APP) {
    const rnd = Math.random().toString(36).replace(/[^a-z0-9]/gi, '').toUpperCase().slice(0, 2).padEnd(2, '1');
    const fallback = 'S' + rnd;
    setLocalCounterCode(fallback);
    return fallback;
  }
  return '';
}

function setLocalCounterCode(raw) {
  const clean = validateCounterCode(raw);
  if (!clean) return false;
  try { localStorage.setItem(LOCAL_COUNTER_CODE_KEY, clean); } catch (_) {}
  if (typeof st !== 'undefined' && st?.store) st.store.counterCode = clean;
  return true;
}

function getLocalInvSeqMap() {
  try {
    const parsed = JSON.parse(localStorage.getItem(LOCAL_INV_SEQ_KEY) || '{}');
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch (_) { return {}; }
}

function setLocalInvSeq(seqKey, nextSeq) {
  try {
    const map = getLocalInvSeqMap();
    map[seqKey] = nextSeq;
    localStorage.setItem(LOCAL_INV_SEQ_KEY, JSON.stringify(map));
  } catch (_) {}
}

function validateCustomInvoiceNo(raw) {
  const s = String(raw || '').trim().toUpperCase();
  if (!s) return { ok: false, error: 'Invoice number cannot be empty' };
  if (s.length > 16) return { ok: false, error: 'GST Rule 46(b): Invoice number cannot exceed 16 characters' };
  if (!/^[A-Z0-9][A-Z0-9/-]*$/.test(s) || s.includes('//') || s.endsWith('/')) {
    return { ok: false, error: 'Allowed GST characters only: A-Z, 0-9, hyphen (-), and slash (/)' };
  }
  const dup = (st?.invoices || []).some(inv => !inv?.deleted && String(inv?.id || '').toUpperCase() === s);
  if (dup) return { ok: false, error: `Invoice number "${s}" already exists` };
  return { ok: true, value: s };
}

let IS_SALESPERSON_APP = new URLSearchParams(window.location.search).get('app') === 'salesperson';
let currentUser = null;
let activeSalesperson = null; saveSpSession(null);
let pinLocked = false;
let syncLabel = 'Offline (Local)';
let syncState = 'warn';
let syncTimer = null;
let diskBackupTimer = null;
let isApplyingRemote = false;
let cloudHasPending = false;
let cloudAuthVerified = false;
let lastLocalBackupSnap = null;
let modalOpen = false;

const GST_STATES = {
  '01':'Jammu & Kashmir','02':'Himachal Pradesh','03':'Punjab','04':'Chandigarh',
  '05':'Uttarakhand','06':'Haryana','07':'Delhi','08':'Rajasthan','09':'Uttar Pradesh',
  '10':'Bihar','11':'Sikkim','12':'Arunachal Pradesh','13':'Nagaland','14':'Manipur',
  '15':'Mizoram','16':'Tripura','17':'Meghalaya','18':'Assam','19':'West Bengal',
  '20':'Jharkhand','21':'Odisha','22':'Chhattisgarh','23':'Madhya Pradesh','24':'Gujarat',
  '26':'Dadra & Nagar Haveli and Daman & Diu','27':'Maharashtra','29':'Karnataka',
  '30':'Goa','31':'Lakshadweep','32':'Kerala','33':'Tamil Nadu','34':'Puducherry',
  '35':'Andaman & Nicobar','36':'Telangana','37':'Andhra Pradesh','38':'Ladakh'
};

function normState(s) {
  return String(s || '').trim().toLowerCase().replace(/[^a-z]/g, '');
}

function gstStateCode(stateName) {
  const n = normState(stateName);
  if (!n) return '';
  const entry = Object.entries(GST_STATES).find(([, v]) => normState(v) === n);
  return entry ? entry[0] : '';
}

function formatPlaceOfSupply(stateName) {
  const s = String(stateName || st?.store?.state || '').trim();
  if (!s) return '-';
  const code = gstStateCode(s);
  return code ? `${s} (${code})` : s;
}

function getFinancialYearCode(d = new Date()) {
  const y = d.getFullYear();
  const startY = d.getMonth() >= 3 ? y : y - 1;
  const endY = startY + 1;
  return `${String(startY % 100).padStart(2, '0')}${String(endY % 100).padStart(2, '0')}`;
}

// GST Rule 46(b): Consecutive serial number <= 16 chars (optional Counter Code + Custom Prefix/Start/FY)
function buildInvoiceSeriesPrefix(opts = {}) {
  const fy = getFinancialYearCode(new Date());
  const useCounter = opts.useCounter !== undefined ? Boolean(opts.useCounter) : isUsingCounterCode();
  const ccRaw = opts.counterCode !== undefined ? opts.counterCode : getLocalCounterCode();
  const cc = useCounter ? (validateCounterCode(ccRaw) || 'C1') : '';
  const includeFy = opts.includeFy !== undefined ? Boolean(opts.includeFy) : (st?.store?.invIncludeFy !== false);
  const rawPfx = String(opts.prefix !== undefined ? opts.prefix : (st?.store?.prefix || 'INV'))
    .trim().toUpperCase().replace(/[^A-Z0-9/-]/g, '');

  if (includeFy) {
    const cleanPfx = rawPfx.replace(/[^A-Z0-9]/g, '') || 'INV';
    if (cc) {
      const maxPfx = Math.max(1, 5 - cc.length);
      return `${cleanPfx.slice(0, maxPfx)}${cc}/${fy}/`;
    }
    return `${cleanPfx.slice(0, 5)}/${fy}/`;
  } else {
    if (cc) {
      const cleanPfx = rawPfx.replace(/[^A-Z0-9-]/g, '').replace(/^-+|-+$/g, '') || 'INV';
      const maxPfx = Math.max(1, 10 - cc.length);
      return `${cleanPfx.slice(0, maxPfx)}${cc}-`;
    }
    const sep = rawPfx.endsWith('/') ? '/' : '-';
    const cleanPfx = rawPfx.replace(/[/-]+$/g, '') || 'INV';
    return `${cleanPfx.slice(0, 10)}${sep}`;
  }
}

function previewNextInvoiceNo(opts = {}) {
  const seriesPrefix = buildInvoiceSeriesPrefix(opts);
  const startNo = Math.max(1, Math.floor(Number(opts.startNo !== undefined ? opts.startNo : (st?.store?.invStartNo || 1)) || 1));
  const localMap = getLocalInvSeqMap();
  let maxSeq = Math.max(startNo - 1, Number(localMap[seriesPrefix] || 0));
  (st?.invoices || []).forEach(inv => {
    const id = String(inv?.id || '').toUpperCase();
    if (id.startsWith(seriesPrefix)) {
      const tail = id.slice(seriesPrefix.length);
      if (/^\d+$/.test(tail)) {
        const n = parseInt(tail, 10);
        if (Number.isFinite(n) && n > maxSeq) maxSeq = n;
      }
    }
  });
  let seq = maxSeq + 1;
  while (true) {
    const cand = `${seriesPrefix}${String(seq).padStart(4, '0')}`;
    const exists = (st?.invoices || []).some(inv => String(inv?.id || '').toUpperCase() === cand);
    if (!exists) return cand;
    seq++;
  }
}

function genInvoiceNo() {
  const seriesPrefix = buildInvoiceSeriesPrefix();
  const nextId = previewNextInvoiceNo();
  const tail = parseInt(nextId.slice(seriesPrefix.length), 10);
  if (Number.isFinite(tail)) setLocalInvSeq(seriesPrefix, tail);
  return nextId;
}

function detectUsedCounterCodes() {
  const counts = {};
  (st?.invoices || []).forEach(inv => {
    if (!inv || inv.deleted) return;
    if (inv.counterCode) {
      const c = validateCounterCode(inv.counterCode);
      if (c) { counts[c] = (counts[c] || 0) + 1; return; }
    }
    const id = String(inv.id || '').toUpperCase();
    const leg = id.match(/^[A-Z]+-([A-Z0-9]{1,3})-/);
    if (leg && leg[1]) { counts[leg[1]] = (counts[leg[1]] || 0) + 1; return; }
    const slash = id.match(/^([A-Z0-9]+)\/\d{4}\/\d+$/);
    if (slash && slash[1]) {
      const basePfx = String(st?.store?.prefix || 'INV').toUpperCase().replace(/[^A-Z0-9]/g, '') || 'INV';
      const head = slash[1];
      if (head !== basePfx) {
        const m = head.match(/([CS]\d{1,2}|[A-Z]\d{1,2})$/);
        if (m && m[1]) counts[m[1]] = (counts[m[1]] || 0) + 1;
      }
    }
  });
  return counts;
}

function countInvoicesUsingCode(code) {
  const cc = validateCounterCode(code);
  if (!cc) return { count: 0, sample: '' };
  const candidateSeries = buildInvoiceSeriesPrefix({ useCounter: true, counterCode: cc });
  let count = 0, sample = '';
  (st?.invoices || []).forEach(inv => {
    if (!inv || inv.deleted) return;
    const id = String(inv.id || '').toUpperCase();
    const matched = (validateCounterCode(inv.counterCode) === cc)
      || id.startsWith(candidateSeries)
      || id.includes(`-${cc}-`);
    if (matched) {
      count++;
      if (!sample) sample = inv.id;
    }
  });
  return { count, sample };
}

function stateOptionsHtml(selectedState) {
  const normSel = normState(selectedState);
  return Object.values(GST_STATES).map(name =>
    `<option value="${esc(name)}" ${normState(name) === normSel ? 'selected' : ''}>${esc(name)}</option>`
  ).join('');
}

function thumb(txt, bg, fg = '#fff') {
  const safeTxt = String(txt || 'ITM').replace(/[^A-Z0-9]/gi, '').slice(0, 3) || 'ITM';
  return 'data:image/svg+xml;utf8,' + encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="40" height="40" rx="5" fill="${bg}"/><text x="20" y="24" text-anchor="middle" fill="${fg}" font-family="sans-serif" font-size="11" font-weight="700">${safeTxt}</text></svg>`
  );
}

function safeImgSrc(src, fallbackLabel = 'ITM') {
  const s = String(src || '').trim();
  if (/^data:image\/(png|jpeg|jpg|webp|svg\+xml);/i.test(s)) return esc(s);
  return esc(thumb(fallbackLabel.slice(0, 3).toUpperCase(), '#3f62e0'));
}

let _docIdSeq = 0;
function randomIdSuffix() {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID().replace(/-/g, '').slice(0, 16).toUpperCase();
    }
    if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
      const bytes = new Uint8Array(8);
      crypto.getRandomValues(bytes);
      return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('').toUpperCase();
    }
  } catch (_) {}
  _docIdSeq = (_docIdSeq + 1) % 1679616;
  const ts = Date.now().toString(36).toUpperCase();
  const seq = _docIdSeq.toString(36).toUpperCase().padStart(4, '0');
  const r1 = Math.random().toString(36).slice(2, 10).toUpperCase();
  const r2 = Math.random().toString(36).slice(2, 10).toUpperCase();
  return `${ts}${seq}${r1}${r2}`;
}

function genDocId(prefix) {
  const cCode = (typeof getLocalCounterCode === 'function' ? getLocalCounterCode() : '') || 'PC';
  const cleanCc = cCode.replace(/[^A-Z0-9]/gi, '').toUpperCase() || 'PC';
  return `${prefix}${cleanCc}-${randomIdSuffix()}`;
}

function blankInvoiceTab(id, title) {
  return {
    id, type: 'invoice', title,
    customerId: 'c0', priceListId: 'pl-std', deliveryMode: '', shipTo: '', salesperson: '',
    billDiscPct: 0, autoRound: true, taxInclusive: false, notes: '', redeemPoints: 0, useCredits: 0, customInvNo: '',
    items: []
  };
}

function defaultState() {
  return {
    shell: 'pos', officePage: 'items',
    officeReport: 'Sales by Item', reportDateFrom: '', reportDateTo: '',
    itemFilter: 'Active Items', pkgFilter: 'All Packages', poFilter: 'All', billFilter: 'All',
    dueFilter: 'All',
    selectedCustId: '', custSubTab: 'overview', selectedVendorId: '', vendorSubTab: 'overview',
    selectedSessionId: '', sessionSubTab: 'overview', sidebarCollapsed: false,
    navOpen: { inventory: true, sales: true, purchases: true, reportsSales: true },
    store: {
      setupDone: false,
      name: '', branch: 'Main Branch', register: 'Default Register', counterCode: 'C1',
      cashier: '', cashierPin: '', cashierRole: 'Owner',
      address: '', phone: '', gstin: '', state: 'West Bengal',
      prefix: 'INV-', receiptPaper: '80mm', footer: 'Thank you for shopping with us!',
      allowNegativeStock: false, loyaltyEarnPct: 1, invIncludeFy: true, invStartNo: 1, allowCustomInvNo: false, invSeqMap: {},
      gstApiProvider: 'gstportal',
      _updatedAt: 0
    },
    itemGroups: [],
    salespersons: [],
    priceLists: [
      { id: 'pl-std', name: 'Standard Retail', mode: 'markup', pct: 0 },
      { id: 'pl-whl', name: 'Wholesale (-10%)', mode: 'discount', pct: 10 },
      { id: 'pl-vip', name: 'VIP Member (-5%)', mode: 'discount', pct: 5 }
    ],
    compositeItems: [],
    conflicts: [],
    posTabs: [blankInvoiceTab('pt-1', 'Sales Invoice')],
    activePosTabId: 'pt-1',
    heldCarts: [],
    items: [],
    customers: [
      { id:'c0', name:'Walk-in Customer', phone:'', email:'', gstin:'', state:'', address:'', receivables:0, credits:0, loyalty:0, type:'Individual', terms:'Due On Receipt', comments:[] }
    ],
    packages: [],
    salesOrders: [],
    invoices: [],
    customerPayments: [],
    returns: [],
    creditNotes: [],
    adjustments: [],
    vendors: [],
    purchaseOrders: [],
    purchaseReceives: [],
    bills: [],
    paymentsMade: [],
    vendorCredits: [],
    sessions: []
  };
}

let st = defaultState();

function localKey(uid) { return LOCAL_PREFIX + (uid || (currentUser ? currentUser.uid : 'guest')); }
const LOCAL_API_KEYS_MAP = 'retail_pos_gst_apikeys_v2';
const LOCAL_GSTIN_CACHE = 'retail_pos_gstin_cache_v1';
const PAID_GST_PROVIDERS = ['gstincheck', 'appyflow', 'gstinapi'];

function getLocalGstApiKeysMap() {
  try {
    const raw = localStorage.getItem(LOCAL_API_KEYS_MAP);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') return parsed;
    }
    const legacy = (localStorage.getItem(LOCAL_API_KEY) || '').trim();
    if (legacy) {
      const p = (typeof st !== 'undefined' && PAID_GST_PROVIDERS.includes(st?.store?.gstApiProvider))
        ? st.store.gstApiProvider
        : 'gstinapi';
      const migrated = { [p]: legacy };
      localStorage.setItem(LOCAL_API_KEYS_MAP, JSON.stringify(migrated));
      return migrated;
    }
  } catch (e) {}
  return {};
}

function getLocalGstApiKey(provider = null) {
  try {
    const p = provider || st?.store?.gstApiProvider || 'gstportal';
    if (!PAID_GST_PROVIDERS.includes(p)) return '';
    const map = getLocalGstApiKeysMap();
    return String(map[p] || '').trim();
  } catch (e) { return ''; }
}

function setLocalGstApiKey(k, provider = null) {
  try {
    const p = provider || st?.store?.gstApiProvider || 'gstportal';
    if (!PAID_GST_PROVIDERS.includes(p)) return;
    const map = getLocalGstApiKeysMap();
    const cleaned = String(k || '').trim();
    if (cleaned) map[p] = cleaned;
    else delete map[p];
    localStorage.setItem(LOCAL_API_KEYS_MAP, JSON.stringify(map));
    if (cleaned) localStorage.setItem(LOCAL_API_KEY, cleaned);
  } catch (e) {}
}

function getCachedGstin(gstin) {
  try {
    const raw = localStorage.getItem(LOCAL_GSTIN_CACHE);
    if (!raw) return null;
    const cache = JSON.parse(raw);
    const entry = cache && cache[gstin];
    if (!entry || !entry.savedAt || Date.now() - entry.savedAt > 30 * 86400000) return null;
    return entry.data || null;
  } catch (e) { return null; }
}

function setCachedGstin(gstin, data) {
  try {
    if (!gstin || gstin === '00AAAAA0000A1ZT' || !data) return;
    const raw = localStorage.getItem(LOCAL_GSTIN_CACHE);
    const cache = (raw ? JSON.parse(raw) : {}) || {};
    cache[gstin] = { savedAt: Date.now(), data };
    const keys = Object.keys(cache);
    if (keys.length > 300) {
      keys.sort((a, b) => (cache[a]?.savedAt || 0) - (cache[b]?.savedAt || 0))
        .slice(0, keys.length - 300)
        .forEach(k => delete cache[k]);
    }
    localStorage.setItem(LOCAL_GSTIN_CACHE, JSON.stringify(cache));
  } catch (e) {}
}

function loadLocal(uid) {
  try {
    const raw = localStorage.getItem(localKey(uid));
    if (raw) {
      const parsed = JSON.parse(raw);
      const merged = Object.assign(defaultState(), parsed);
      merged.store = Object.assign(defaultState().store, parsed.store || {});
      delete merged.store.gstApiKey;
      merged.store.counterCode = getLocalCounterCode();
      if (!merged.customers || !merged.customers.some(c => c.id === 'c0')) {
        merged.customers = [defaultState().customers[0], ...(merged.customers || [])];
      }
      if (!merged.posTabs || !merged.posTabs.length) {
        merged.posTabs = [blankInvoiceTab('pt-1', 'Sales Invoice')];
        merged.activePosTabId = 'pt-1';
      }
      loadSyncQueue(uid);
      return merged;
    }
  } catch (e) {}
  loadSyncQueue(uid);
  return defaultState();
}

const dirtyRecords = new Set();
const deletedRecords = [];
const pendingStockDeltas = {};
const forceRestoreKeys = new Set();
let syncInFlight = false;
let syncQueuedAgain = false;

function syncQueueKey(uid) {
  return SYNC_QUEUE_PREFIX + (uid || currentUser?.uid || 'guest');
}

function hasPendingSync() {
  return dirtyRecords.size > 0 || deletedRecords.length > 0 || forceRestoreKeys.size > 0 || Object.keys(pendingStockDeltas).length > 0;
}

function persistSyncQueue(uid = currentUser?.uid) {
  if (!uid) return;
  try {
    localStorage.setItem(syncQueueKey(uid), JSON.stringify({
      dirty: Array.from(dirtyRecords),
      deleted: deletedRecords,
      stockDeltas: pendingStockDeltas,
      forceRestore: Array.from(forceRestoreKeys)
    }));
  } catch (_) {}
}

function loadSyncQueue(uid) {
  dirtyRecords.clear();
  deletedRecords.length = 0;
  forceRestoreKeys.clear();
  Object.keys(pendingStockDeltas).forEach(k => delete pendingStockDeltas[k]);
  if (!uid) return;
  try {
    const raw = localStorage.getItem(syncQueueKey(uid));
    if (!raw) return;
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed.dirty)) parsed.dirty.forEach(k => { if (k) dirtyRecords.add(String(k)); });
    if (Array.isArray(parsed.forceRestore)) parsed.forceRestore.forEach(k => { if (k) forceRestoreKeys.add(String(k)); });
    if (Array.isArray(parsed.deleted)) {
      parsed.deleted.forEach(d => {
        if (d && d.colName && d.id) deletedRecords.push({ colName: String(d.colName), id: String(d.id) });
        else if (Array.isArray(d) && d[0] && d[1]) deletedRecords.push({ colName: String(d[0]), id: String(d[1]) });
      });
    }
    if (parsed.stockDeltas && typeof parsed.stockDeltas === 'object') {
      Object.entries(parsed.stockDeltas).forEach(([k, v]) => {
        const n = Number(v);
        if (k && Number.isFinite(n) && Math.abs(n) > 0.0001) pendingStockDeltas[k] = n;
      });
    }
    cloudHasPending = hasPendingSync();
  } catch (_) {}
}

function markDirty(collectionName, id, stampLocalTs = true) {
  if (!id) return;
  if (typeof isSalespersonMode === 'function' && isSalespersonMode() && !['invoices', 'customers'].includes(collectionName)) {
    return;
  }
  dirtyRecords.add(`${collectionName}:${id}`);
  if (stampLocalTs && typeof st !== 'undefined' && st) {
    const now = Date.now();
    if (collectionName === 'settings' && st.store) {
      st.store._updatedAt = now;
      st.store._clientId = CLIENT_ID;
    } else if (Array.isArray(st[collectionName])) {
      const rec = st[collectionName].find(r => r && r.id === id);
      if (rec) {
        rec._updatedAt = now;
        rec._clientId = CLIENT_ID;
      }
    }
  }
}

function markDeleted(collectionName, id) {
  if (!collectionName || !id) return;
  const sid = String(id);
  dirtyRecords.delete(`${collectionName}:${sid}`);
  forceRestoreKeys.delete(`${collectionName}:${sid}`);
  if (!deletedRecords.some(d => d.colName === collectionName && d.id === sid)) {
    deletedRecords.push({ colName: collectionName, id: sid });
  }
  persistSyncQueue();
}

function queueStockDelta(itemId, deltaQty) {
  if (!itemId || !Number.isFinite(Number(deltaQty)) || Number(deltaQty) === 0) return;
  const id = String(itemId);
  const next = +((Number(pendingStockDeltas[id]) || 0) + Number(deltaQty)).toFixed(3);
  if (Math.abs(next) < 0.0001) delete pendingStockDeltas[id];
  else pendingStockDeltas[id] = next;
  persistSyncQueue();
}

function safeWriteLocal(uid, stateObj) {
  if (!uid) return true;
  const serialized = JSON.stringify(stateObj);
  try {
    localStorage.setItem(localKey(uid), serialized);
    return true;
  } catch (e) {
    // Strip bloated inline item images (>40KB) and retry so new bills are never lost
    let trimmed = false;
    try {
      const compact = JSON.parse(serialized);
      (compact.items || []).forEach(it => {
        if (typeof it.img === 'string' && it.img.length > 40000) {
          it.img = thumb((it.name || 'ITM').slice(0, 3).toUpperCase(), '#3f62e0');
          trimmed = true;
        }
      });
      if (trimmed) {
        localStorage.setItem(localKey(uid), JSON.stringify(compact));
        (stateObj.items || []).forEach(it => {
          if (typeof it.img === 'string' && it.img.length > 40000) {
            it.img = thumb((it.name || 'ITM').slice(0, 3).toUpperCase(), '#3f62e0');
          }
        });
        toast('Local storage almost full: large item photos were trimmed to protect your bills.', 'warn');
        return true;
      }
    } catch (_) {}
    if (window.posAPI?.saveBackup) {
      window.posAPI.saveBackup(serialized).then(res => {
        if (res && res.ok) {
          toast('Local storage full! Verified emergency disk backup saved — export & archive old data.', 'warn');
        } else {
          toast('CRITICAL: Local storage full AND disk backup failed! Export Backup JSON immediately.', 'err');
        }
      }).catch(() => {
        toast('CRITICAL: Local storage full AND disk backup failed! Export Backup JSON immediately.', 'err');
      });
    } else {
      toast('CRITICAL: Local storage is full! Export Backup JSON immediately.', 'err');
    }
    return false;
  }
}

function save(dirtyHints = []) {
  if (!currentUser) return;
  dirtyHints.forEach(([col, id]) => markDirty(col, id));
  if (Array.isArray(st.salespersons)) st.salespersons.forEach(x => { if (x && "password" in x) delete x.password; });
  persistSyncQueue(currentUser.uid);

  const ok = safeWriteLocal(currentUser.uid, st);
  const serialized = JSON.stringify(st);

  if (window.posAPI?.saveBackup) {
    clearTimeout(diskBackupTimer);
    if (!ok) {
      window.posAPI.saveBackup(serialized).catch(() => {});
    } else {
      diskBackupTimer = setTimeout(() => {
        window.posAPI.saveBackup(serialized).catch(() => {});
      }, 2000);
    }
  }

  if (window.fbBridge && !isApplyingRemote && hasPendingSync()) {
    cloudHasPending = true;
    refreshSyncBadge();
    clearTimeout(syncTimer);
    syncTimer = setTimeout(() => flushDirtyToCloud(), 500);
  }
}

async function flushDirtyToCloud(forceAll = false) {
  if (!currentUser || !window.fbBridge) return;
  if (forceAll) {
    markDirty('settings', 'main', false);
    const cols = ['items','customers','salesOrders','invoices','customerPayments','returns','creditNotes','adjustments','vendors','purchaseOrders','purchaseReceives','bills','paymentsMade','vendorCredits','sessions','packages'];
    cols.forEach(c => (st[c] || []).forEach(r => { if (r && r.id && !(c === 'customers' && r.id === 'c0')) markDirty(c, r.id, false); }));
    persistSyncQueue(currentUser.uid);
  }
  if (!hasPendingSync()) {
    cloudHasPending = false;
    refreshSyncBadge();
    return;
  }
  if (!navigator.onLine || String(currentUser.uid).startsWith('google_')) {
    cloudHasPending = true;
    refreshSyncBadge();
    return;
  }
  if (syncInFlight) {
    syncQueuedAgain = true;
    return;
  }
  syncInFlight = true;
  let anyFailure = false;
  try {
    // 1. Flush queued atomic stock deltas safely (without double-applying)
    const deltaEntries = Object.entries(pendingStockDeltas);
    for (const [itemId, deltaQty] of deltaEntries) {
      if (!deltaQty || Math.abs(deltaQty) < 0.0001) {
        delete pendingStockDeltas[itemId];
        continue;
      }
      try {
        await window.fbBridge.adjustStockAtomic(currentUser.uid, itemId, deltaQty);
        const cur = Number(pendingStockDeltas[itemId] || 0);
        const rem = +(cur - deltaQty).toFixed(3);
        if (Math.abs(rem) < 0.0001) delete pendingStockDeltas[itemId];
        else pendingStockDeltas[itemId] = rem;
      } catch (err) {
        anyFailure = true;
        console.warn('Queued stock delta retry later:', itemId, err?.message || err);
      }
    }

    // 2. Flush dirty docs and deletions, removing ONLY those that succeeded
    if (dirtyRecords.size > 0 || deletedRecords.length > 0) {
      const dirtySnap = new Set(dirtyRecords);
      const deletedSnap = deletedRecords.map(d => ({ colName: d.colName, id: d.id }));
      const restoreSnap = new Set(forceRestoreKeys);
      const res = await window.fbBridge.syncRecords(currentUser.uid, st, dirtySnap, deletedSnap, CLIENT_ID, restoreSnap);
      if (res && Array.isArray(res.succeededDirty)) {
        res.succeededDirty.forEach(k => {
          dirtyRecords.delete(k);
          forceRestoreKeys.delete(k);
        });
      }
      if (res && Array.isArray(res.succeededDeletes)) {
        const doneDel = new Set(res.succeededDeletes.map(d => `${d.colName}:${d.id}`));
        for (let i = deletedRecords.length - 1; i >= 0; i--) {
          if (doneDel.has(`${deletedRecords[i].colName}:${deletedRecords[i].id}`)) {
            deletedRecords.splice(i, 1);
          }
        }
      }
      if ((res?.failedDirty?.length || 0) > 0 || (res?.failedDeletes?.length || 0) > 0) {
        anyFailure = true;
      }
    }

    persistSyncQueue(currentUser.uid);
    cloudHasPending = hasPendingSync();
    if (anyFailure) {
      syncLabel = 'Sync Error';
      syncState = 'err';
      const chip = document.getElementById('sync-chip-el');
      if (chip) {
        chip.className = 'sync-chip err';
        chip.innerHTML = `<span class="dot"></span><span>${esc(syncLabel)}</span>`;
      }
    } else {
      refreshSyncBadge();
    }
  } catch (err) {
    persistSyncQueue(currentUser.uid);
    cloudHasPending = hasPendingSync();
    syncLabel = 'Sync Error';
    syncState = 'err';
    const chip = document.getElementById('sync-chip-el');
    if (chip) {
      chip.className = 'sync-chip err';
      chip.innerHTML = `<span class="dot"></span><span>${esc(syncLabel)}</span>`;
    }
  } finally {
    syncInFlight = false;
    if (syncQueuedAgain) {
      syncQueuedAgain = false;
      setTimeout(() => flushDirtyToCloud(), 400);
    }
  }
}

function refreshSyncBadge() {
  if (!navigator.onLine) {
    syncLabel = cloudHasPending ? 'Offline (Queued)' : 'Offline (Local)';
    syncState = 'warn';
  } else if (!cloudAuthVerified && !isSalespersonMode()) {
    syncLabel = 'Re-auth Required';
    syncState = 'err';
  } else if (cloudHasPending) {
    syncLabel = 'Syncing...';
    syncState = 'warn';
  } else {
    syncLabel = 'Cloud Synced';
    syncState = 'ok';
  }
  const chip = document.getElementById('sync-chip-el');
  if (chip) {
    chip.className = 'sync-chip' + (syncState === 'ok' ? '' : ' ' + syncState);
    chip.innerHTML = `<span class="dot"></span><span>${esc(syncLabel)}</span>`;
  }
}

function fmt(n) { return '₹' + Number(n || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }
function fmtRs(n) { return 'Rs.' + Number(n || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }
function esc(s) {
  if (s === null || s === undefined) return '';
  return String(s).replace(/[&<>"']/g, m => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[m]));
}
function todayStr() { return new Date().toLocaleDateString('en-GB', { day:'2-digit', month:'short', year:'numeric' }); }
function localISO(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function todayISO() { return localISO(new Date()); }
function activePosTab() { return st.posTabs.find(t => t.id === st.activePosTabId) || st.posTabs[0]; }
function getCust(id) { return st.customers.find(c => c.id === id) || st.customers[0]; }
function getVendor(id) { return st.vendors.find(v => v.id === id) || st.vendors[0]; }
function getItem(id) { return st.items.find(i => i.id === id); }
function openSession() { return st.sessions.find(s => s.status === 'Open'); }
function vendorPayable(vid) {
  return +(st.bills.filter(b => b.vendorId === vid && b.status !== 'Void' && b.status !== 'Draft').reduce((s, b) => s + Number(b.balance || 0), 0)).toFixed(2);
}
function storeInitials() { return esc((st.store.name || 'RP').split(/\s+/).map(w => w[0]).join('').slice(0,2).toUpperCase() || 'RP'); }

function avatarHtml() {
  const init = (currentUser?.displayName || currentUser?.email || st.store.cashier || 'RP').replace(/[^a-zA-Z0-9]/g, '').slice(0, 2).toUpperCase() || 'RP';
  const url = currentUser?.photoURL || '';
  if (url && /^https?:\/\//i.test(url)) {
    return `<img src="${esc(url)}" alt="${esc(init)}" data-fallback="${esc(init)}" referrerpolicy="no-referrer" crossorigin="anonymous" onerror="this.parentElement.textContent=this.dataset.fallback">`;
  }
  return esc(init);
}

function toast(msg, kind = '') {
  const el = document.createElement('div');
  el.className = 'toast ' + kind;
  el.textContent = msg;
  document.getElementById('toasts').appendChild(el);
  setTimeout(() => { el.style.opacity = '0'; el.style.transition = '0.25s'; setTimeout(() => el.remove(), 250); }, 2800);
}

function validateGstinChecksum(gstin) {
  const g = String(gstin || '').trim().toUpperCase();
  if (!/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/.test(g)) return false;
  const chars = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  let sum = 0;
  for (let i = 0; i < 14; i++) {
    const prod = chars.indexOf(g[i]) * (i % 2 === 0 ? 1 : 2);
    sum += Math.floor(prod / 36) + (prod % 36);
  }
  return g[14] === chars[(36 - (sum % 36)) % 36];
}

function applyGstinFieldsToForm(prefix, gstin, data, fallbackState) {
  const canonicalState = GST_STATES[gstin.slice(0, 2)] || data.state || fallbackState || st.store.state;
  if (data.tradeName && document.getElementById(`${prefix}-n`)) document.getElementById(`${prefix}-n`).value = data.tradeName;
  if (data.legalName && document.getElementById(`${prefix}-co`)) document.getElementById(`${prefix}-co`).value = data.legalName;
  const stEl = document.getElementById(`${prefix}-st`);
  if (canonicalState && stEl) stEl.value = canonicalState;
  if (data.address && document.getElementById(`${prefix}-ad`)) document.getElementById(`${prefix}-ad`).value = data.address;
  return canonicalState;
}

async function fetchGstinDetails(gstinInputId, prefix = 'vm', forceFresh = false) {
  const gstin = (document.getElementById(gstinInputId)?.value || '').trim().toUpperCase();
  const statusEl = document.getElementById('gst-fetch-status');
  const isSandbox = gstin === '00AAAAA0000A1ZT';
  if (!isSandbox && !validateGstinChecksum(gstin)) {
    toast('Invalid 15-digit GSTIN (check digit failed)', 'err');
    if (statusEl) statusEl.innerHTML = '<span style="color:var(--red)">Invalid GSTIN format or check digit</span>';
    return;
  }
  const stateFromCode = GST_STATES[gstin.slice(0, 2)] || st.store.state;
  const provider = st.store.gstApiProvider || 'gstportal';
  const key = getLocalGstApiKey(provider);

  if (!forceFresh && !isSandbox) {
    const cached = getCachedGstin(gstin);
    if (cached && (cached.tradeName || cached.legalName) && cached.address) {
      const finalState = applyGstinFieldsToForm(prefix, gstin, cached, stateFromCode);
      const cancelled = String(cached.status || '').toLowerCase().includes('cancel');
      if (statusEl) {
        statusEl.innerHTML = `<span style="color:${cancelled?'var(--red)':'var(--green)'};font-weight:600">${esc(cached.status || 'Active')} (Cached) • PAN: ${gstin.slice(2,12)} • State: ${esc(finalState)}</span> <button type="button" class="btn-line" style="padding:1px 6px;font-size:10.5px;margin-left:6px" onclick="fetchGstinDetails('${esc(gstinInputId)}','${esc(prefix)}',true)">Refresh Live</button>`;
      }
      toast(`Loaded cached GSTIN details for ${cached.tradeName || gstin}`, cancelled ? 'warn' : 'ok');
      return;
    }
  }

  if (provider === 'offline') {
    const finalState = applyGstinFieldsToForm(prefix, gstin, { state: stateFromCode }, stateFromCode);
    if (statusEl) statusEl.innerHTML = `<span style="color:var(--green);font-weight:600">Valid Checksum • PAN: ${gstin.slice(2,12)} • State: ${esc(finalState)}</span>`;
    toast(`Valid GSTIN — State set to ${finalState}`, 'ok');
    return;
  }

  if (provider === 'gstportal') {
    if (window.posAPI?.gstPortalCaptcha) {
      await openInlineGstCaptcha(gstin, prefix, stateFromCode);
      return;
    }
    const finalState = applyGstinFieldsToForm(prefix, gstin, { state: stateFromCode }, stateFromCode);
    if (statusEl) statusEl.innerHTML = `<span style="color:var(--amber);font-weight:600">Valid Checksum • State: ${esc(finalState)} (Free CAPTCHA lookup requires the Windows Desktop App)</span>`;
    toast(`Valid GSTIN — State set to ${finalState}`, 'ok');
    return;
  }

  if (!key) {
    applyGstinFieldsToForm(prefix, gstin, { state: stateFromCode }, stateFromCode);
    const labelMap = { gstincheck: 'GSTINCheck', appyflow: 'AppyFlow', gstinapi: 'gstinapi.in' };
    const msg = `No API key saved for ${labelMap[provider] || provider}. Open Preferences → GSTIN Lookup to save a key or switch to Free GST Portal.`;
    if (statusEl) statusEl.innerHTML = `<span style="color:var(--red)">${esc(msg)}</span>`;
    toast(msg, 'err');
    return;
  }

  if (statusEl) statusEl.innerHTML = '<span style="color:var(--blue)">Fetching GSTIN details...</span>';
  try {
    let data = null;
    if (window.posAPI?.lookupGstin) {
      const resp = await window.posAPI.lookupGstin({ provider, apiKey: key, gstin });
      if (resp && resp.ok === false) throw new Error(resp.error || 'GSTIN lookup failed');
      data = resp && resp.data ? resp.data : resp;
    } else if (provider === 'gstinapi') {
      const res = await fetch(`https://www.gstinapi.in/v1/gstin/${encodeURIComponent(gstin)}`, { headers: { 'x-api-key': key } });
      const json = await res.json();
      if (!res.ok || json.error || json.status === false) throw new Error(json.message || json.error || 'gstinapi.in lookup failed');
      const d = json.data || json;
      if (!d.trade_name && !d.legal_name && !d.tradeNam && !d.lgnm) throw new Error(json.message || 'GSTIN not found');
      data = { tradeName: d.trade_name || d.tradeNam || d.legal_name || d.lgnm || '', legalName: d.legal_name || d.lgnm || '', state: GST_STATES[d.state_code] || stateFromCode, address: [d.address, d.pincode].filter(Boolean).join(', '), status: d.status || 'Active' };
    } else if (provider === 'appyflow') {
      const res = await fetch(`https://appyflow.in/api/verifyGST?gstNo=${encodeURIComponent(gstin)}&key_secret=${encodeURIComponent(key)}`);
      const json = await res.json();
      if (json.error) throw new Error(json.message || 'AppyFlow error');
      const info = json.taxpayerInfo || {}, a = info.pradr?.addr || {};
      if (!info.tradeNam && !info.lgnm) throw new Error(json.message || 'GSTIN not found');
      data = { tradeName: info.tradeNam || info.lgnm || '', legalName: info.lgnm || '', state: stateFromCode, address: [a.bno, a.bnm, a.flno, a.st, a.loc, a.dst, a.stcd, a.pncd].filter(Boolean).join(', '), status: info.sts || 'Active' };
    } else {
      const res = await fetch(`https://sheet.gstincheck.co.in/check/${encodeURIComponent(key)}/${encodeURIComponent(gstin)}`);
      const json = await res.json();
      if (!json.flag) throw new Error(json.message || 'GSTIN not found');
      const d = json.data || {};
      data = { tradeName: d.tradeNam || d.lgnm || '', legalName: d.lgnm || '', state: stateFromCode, address: d.pradr?.adr || '', status: d.sts || 'Active' };
    }

    const finalState = applyGstinFieldsToForm(prefix, gstin, data, stateFromCode);
    setCachedGstin(gstin, { ...data, state: finalState });

    const cancelled = String(data.status || '').toLowerCase().includes('cancel');
    if (statusEl) statusEl.innerHTML = `<span style="color:${cancelled?'var(--red)':'var(--green)'};font-weight:600">${esc(data.status || 'Active')} • PAN: ${gstin.slice(2,12)} • State: ${esc(finalState)}</span>`;
    toast(`Loaded GSTIN details for ${data.tradeName || gstin}`, cancelled ? 'warn' : 'ok');
  } catch (err) {
    applyGstinFieldsToForm(prefix, gstin, { state: stateFromCode }, stateFromCode);
    const msg = String(err?.message || err || 'Lookup failed').replace(/^Error invoking remote method '[^']+':\s*Error:\s*/i, '');
    if (statusEl) statusEl.innerHTML = `<span style="color:var(--red)">${esc(msg)}</span>`;
    toast('GST Lookup error: ' + msg, 'err');
  }
}

function parseCsvText(text) {
  const src = String(text || '').replace(/^\uFEFF/, '');
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (inQuotes) {
      if (ch === '"') {
        if (i + 1 < src.length && src[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else {
      if (ch === '"') {
        inQuotes = true;
      } else if (ch === ',') {
        row.push(field.trim());
        field = '';
      } else if (ch === '\r') {
        if (i + 1 < src.length && src[i + 1] === '\n') i++;
        row.push(field.trim());
        if (row.some(c => c !== '')) rows.push(row);
        row = [];
        field = '';
      } else if (ch === '\n') {
        row.push(field.trim());
        if (row.some(c => c !== '')) rows.push(row);
        row = [];
        field = '';
      } else {
        field += ch;
      }
    }
  }
  row.push(field.trim());
  if (row.some(c => c !== '')) rows.push(row);
  return rows;
}

function parseCsvRow(line) {
  const rows = parseCsvText(line);
  return rows[0] || [];
}

function detectBinaryOrExcelBuffer(buffer, fileName = '') {
  if (/\.(xlsx|xlsm|xls|ods|zip|pdf|doc|docx)$/i.test(String(fileName || '').trim())) {
    return 'Excel/binary file selected. Open it in Excel and use File → Save As → CSV (Comma delimited) (*.csv).';
  }
  const bytes = new Uint8Array(buffer || new ArrayBuffer(0));
  if (bytes.length >= 2 && bytes[0] === 0x50 && bytes[1] === 0x4B) {
    return 'Detected an Excel (.xlsx) / ZIP file instead of plain-text CSV. Save it as CSV (Comma delimited) (*.csv) first.';
  }
  if (bytes.length >= 4 && bytes[0] === 0xD0 && bytes[1] === 0xCF && bytes[2] === 0x11 && bytes[3] === 0xE0) {
    return 'Detected a legacy Excel (.xls) binary file instead of plain-text CSV. Save it as CSV (Comma delimited) (*.csv) first.';
  }
  const isUtf16 = bytes.length >= 2 && ((bytes[0] === 0xFF && bytes[1] === 0xFE) || (bytes[0] === 0xFE && bytes[1] === 0xFF));
  if (!isUtf16) {
    const checkLen = Math.min(bytes.length, 4096);
    for (let i = 0; i < checkLen; i++) {
      if (bytes[i] === 0x00) {
        return 'Selected file contains binary data and is not a valid text CSV. Export it as CSV (UTF-8 / Comma delimited) (*.csv).';
      }
    }
  }
  return '';
}

function readCsvFileText(file, onText) {
  const extErr = detectBinaryOrExcelBuffer(new ArrayBuffer(0), file?.name || '');
  if (extErr) return toast(extErr, 'err');
  const reader = new FileReader();
  reader.onerror = () => toast('Could not read the selected file', 'err');
  reader.onload = () => {
    const buf = reader.result;
    const binErr = detectBinaryOrExcelBuffer(buf, file?.name || '');
    if (binErr) return toast(binErr, 'err');
    const bytes = new Uint8Array(buf);
    let encoding = 'utf-8';
    if (bytes.length >= 2 && bytes[0] === 0xFF && bytes[1] === 0xFE) encoding = 'utf-16le';
    else if (bytes.length >= 2 && bytes[0] === 0xFE && bytes[1] === 0xFF) encoding = 'utf-16be';
    let text = '';
    try {
      text = new TextDecoder(encoding).decode(bytes);
    } catch (_) {
      text = new TextDecoder('utf-8').decode(bytes);
    }
    onText(text);
  };
  reader.readAsArrayBuffer(file);
}

function exportCSV(which) {
  const rows = which === 'items'
    ? [['Name','SKU','Barcode','HSN','Unit','Category','Brand','PurchaseRate','SellingRate','Stock','Reorder','TaxRate'], ...st.items.map(i=>[i.name,i.sku,i.barcode,i.hsn||'',i.unit||'PCS',i.category,i.brand,i.purchaseRate,i.sellingRate,i.stock,i.reorder,i.taxRate])]
    : [['PO#','Date','Vendor','Status','Total'], ...st.purchaseOrders.map(p=>[p.id,p.date,getVendor(p.vendorId).name,p.status,p.total])];
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([rows.map(r=>r.map(v=>`"${String(v ?? '').replace(/"/g,'""')}"`).join(',')).join('\n')], { type:'text/csv' }));
  a.download = `retail-pos-${which}-${todayISO()}.csv`;
  a.click();
}

function openImportItemsCSVModal() {
  openModal('Import Items from CSV', `
    <p style="font-size:12px;color:var(--muted)">CSV columns: <code>Name, SKU, Barcode, HSN, Unit, Category, Brand, PurchaseRate, SellingRate, Stock, Reorder, TaxRate</code></p>
    <input id="csv-file-inp" type="file" accept=".csv,text/csv">
  `, `<button type="button" class="btn-line" onclick="closeModal()">Cancel</button><button type="button" class="btn-blue" onclick="processItemsCSV()">Import Items</button>`);
}

function processItemsCSV() {
  const file = document.getElementById('csv-file-inp')?.files?.[0];
  if (!file) return toast('Choose a CSV file first', 'err');
  readCsvFileText(file, (text) => {
    const rows = parseCsvText(text);
    if (rows.length < 2) return toast('CSV has no data rows', 'err');
    let added = 0, skipped = 0;
    const hints = [];
    for (let idx = 1; idx < rows.length; idx++) {
      const cols = rows[idx];
      const name = cols[0];
      if (!name) continue;
      const sku = cols[1] || '', barcode = cols[2] || '';
      if ((sku && st.items.some(x => x.sku && x.sku.toLowerCase() === sku.toLowerCase())) ||
          (barcode && st.items.some(x => x.barcode && x.barcode === barcode))) {
        skipped++; continue;
      }
      const id = genDocId('ITM-');
      st.items.unshift({
        id, name, sku, barcode, hsn: cols[3] || '', unit: cols[4] || 'PCS',
        category: cols[5] || 'General', brand: cols[6] || '', manufacturer: cols[6] || '',
        account: 'Sales', status: 'Active',
        purchaseRate: Math.max(0, parseZohoNum(cols[7], 0)),
        sellingRate: Math.max(0, parseZohoNum(cols[8], 0)),
        stock: Math.max(0, parseZohoNum(cols[9], 0)),
        reorder: Math.max(0, parseZohoNum(cols[10], 5)),
        taxRate: Math.min(100, Math.max(0, parseZohoNum(cols[11], 0))),
        img: thumb(name.slice(0,3).toUpperCase(), '#3f62e0')
      });
      hints.push(['items', id]);
      added++;
    }
    closeModal();
    render(hints);
    toast(`Imported ${added} items${skipped ? ` (${skipped} duplicates skipped)` : ''}`, 'ok');
  });
}

function backupJSON() {
  const copy = JSON.parse(JSON.stringify(st));
  delete copy.store?.gstApiKey;
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([JSON.stringify(copy, null, 2)], { type:'application/json' }));
  a.download = `retail-pos-backup-${todayISO()}.json`;
  a.click();
}

function openRestoreBackupModal() {
  openModal('Restore from JSON Backup', `
    <p style="font-size:12px;color:var(--muted)">Select a previously exported <code>retail-pos-backup-*.json</code> file to restore your store data locally and queue cloud sync.</p>
    <input id="restore-file-inp" type="file" accept=".json,application/json">
  `, `<button type="button" class="btn-line" onclick="closeModal()">Cancel</button><button type="button" class="btn-blue" onclick="processRestoreBackup()">Restore Backup</button>`);
}

function validateAndBuildRestoredState(parsed) {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Backup root must be a valid JSON object');
  }
  if (!parsed.store || typeof parsed.store !== 'object' || Array.isArray(parsed.store)) {
    throw new Error('Backup is missing a valid "store" object');
  }
  if (!Array.isArray(parsed.items)) {
    throw new Error('Backup is missing a valid "items" array');
  }

  const requiredArrayCols = [
    'items', 'customers', 'salesOrders', 'invoices', 'customerPayments',
    'returns', 'creditNotes', 'adjustments', 'vendors', 'purchaseOrders',
    'purchaseReceives', 'bills', 'paymentsMade', 'vendorCredits', 'sessions',
    'packages', 'itemGroups'
  ];

  for (const col of requiredArrayCols) {
    if (parsed[col] === undefined) continue;
    if (!Array.isArray(parsed[col])) {
      throw new Error(`Corrupted backup: "${col}" must be an array`);
    }
    for (let i = 0; i < parsed[col].length; i++) {
      const rec = parsed[col][i];
      if (!rec || typeof rec !== 'object' || Array.isArray(rec)) {
        throw new Error(`Corrupted backup: invalid record at ${col}[${i}]`);
      }
      const key = col === 'packages' ? (rec.id || rec.pkgNo) : rec.id;
      if (!key || typeof key !== 'string') {
        throw new Error(`Corrupted backup: missing string ID at ${col}[${i}]`);
      }
      if (col === 'items') {
        if (!rec.name || typeof rec.name !== 'string') {
          throw new Error(`Corrupted backup: item at items[${i}] is missing name`);
        }
        if (rec.stock !== undefined && !Number.isFinite(Number(rec.stock))) {
          throw new Error(`Corrupted backup: invalid stock number on item "${rec.name}"`);
        }
        if (rec.sellingRate !== undefined && !Number.isFinite(Number(rec.sellingRate))) {
          throw new Error(`Corrupted backup: invalid sellingRate on item "${rec.name}"`);
        }
      }
      if (col === 'invoices') {
        if (!Array.isArray(rec.items)) {
          throw new Error(`Corrupted backup: invoice "${rec.id}" has invalid items list`);
        }
        if (!rec.summary || typeof rec.summary !== 'object' || Array.isArray(rec.summary)) {
          throw new Error(`Corrupted backup: invoice "${rec.id}" is missing summary object`);
        }
      }
    }
  }

  const base = defaultState();
  const next = Object.assign(base, JSON.parse(JSON.stringify(parsed)));
  next.store = Object.assign(defaultState().store, next.store || {}, { _updatedAt: Date.now() });
  delete next.store.gstApiKey;
  next.store.setupDone = true;
  if (!next.customers.some(c => c.id === 'c0')) {
    next.customers = [defaultState().customers[0], ...next.customers];
  }
  if (!Array.isArray(next.posTabs) || !next.posTabs.length) {
    next.posTabs = [blankInvoiceTab('pt-1', 'Sales Invoice')];
    next.activePosTabId = 'pt-1';
  }
  return {
    state: next,
    report: {
      items: next.items.length,
      customers: next.customers.filter(c => c.id !== 'c0').length,
      invoices: next.invoices.length,
      vendors: next.vendors.length,
      bills: next.bills.length,
      returns: next.returns.length
    }
  };
}

function processRestoreBackup() {
  const file = document.getElementById('restore-file-inp')?.files?.[0];
  if (!file) return toast('Choose a JSON backup file first', 'err');
  const reader = new FileReader();
  reader.onload = () => {
    const prevSnapshot = JSON.stringify(st);
    try {
      const parsed = JSON.parse(String(reader.result || '{}'));
      const { state: nextState, report } = validateAndBuildRestoredState(parsed);

      const cols = ['items','customers','salesOrders','invoices','customerPayments','returns','creditNotes','adjustments','vendors','purchaseOrders','purchaseReceives','bills','paymentsMade','vendorCredits','sessions','packages'];
      const hints = [['settings', 'main']];
      const restoreNow = Date.now();
      const restoredKeySet = new Set();
      cols.forEach(c => {
        (nextState[c] || []).forEach(rec => {
          if (rec && rec.id && !(c === 'customers' && rec.id === 'c0')) {
            rec.deleted = false;
            rec._deletedAt = 0;
            rec._updatedAt = restoreNow;
            rec._clientId = CLIENT_ID;
            hints.push([c, rec.id]);
            restoredKeySet.add(`${c}:${rec.id}`);
            if (c === 'items') delete pendingStockDeltas[rec.id];
          }
        });
      });
      for (let i = deletedRecords.length - 1; i >= 0; i--) {
        if (restoredKeySet.has(`${deletedRecords[i].colName}:${deletedRecords[i].id}`)) {
          deletedRecords.splice(i, 1);
        }
      }
      restoredKeySet.forEach(k => forceRestoreKeys.add(k));

      lastLocalBackupSnap = prevSnapshot;
      st = nextState;
      closeModal();
      render(hints);
      toast(`Restored: ${report.items} items, ${report.invoices} invoices, ${report.customers} customers, ${report.bills} bills`, 'ok');
    } catch (err) {
      // Atomic rollback so original state is never left corrupted
      try { st = JSON.parse(prevSnapshot); } catch (_) {}
      toast('Restore rejected (original data preserved): ' + err.message, 'err');
    }
  };
  reader.readAsText(file);
}

function isSalespersonMode() {
  const sp = (typeof activeSalesperson !== 'undefined' && activeSalesperson && activeSalesperson.username)
    ? activeSalesperson
    : loadSpSession();
  return Boolean((typeof IS_SALESPERSON_APP !== 'undefined' && IS_SALESPERSON_APP) || (sp && sp.username));
}

function applyAuthModeUI() {
  const titleEl = document.getElementById('auth-app-title');
  const descEl = document.getElementById('auth-app-desc');
  const oPanel = document.getElementById('owner-login-panel');
  const sPanel = document.getElementById('sales-login-panel');
  if (IS_SALESPERSON_APP) {
    if (titleEl) titleEl.textContent = 'Retail POS — Salesperson';
    if (descEl) descEl.textContent = 'Sales-only counter terminal. Sign in with the credentials provided by your store owner.';
    if (oPanel) oPanel.remove();
    if (sPanel) sPanel.style.display = 'block';
  } else {
    if (titleEl) titleEl.textContent = 'Retail POS — Owner';
    if (descEl) descEl.textContent = 'Sign in with your Google account to manage your store, inventory, and billing.';
    if (sPanel) sPanel.remove();
    if (oPanel) oPanel.style.display = 'block';
  }
}
applyAuthModeUI();

function findStoreWithSalesperson(username, password, storeCodeOverride = '') {
  const uNorm = String(username || '').trim().toLowerCase();
  const pass = String(password || '');
  const matchInCur = (st.salespersons || []).find(sp =>
    sp.active !== false &&
    String(sp.username || '').trim().toLowerCase() === uNorm &&
    String(sp.password || '') === pass
  );
  if (matchInCur) return { sp: matchInCur, uid: currentUser?.uid || storeCodeOverride || null, stateObj: st };

  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    if (!k || !k.startsWith(LOCAL_PREFIX)) continue;
    const uid = k.slice(LOCAL_PREFIX.length);
    if (storeCodeOverride && uid !== storeCodeOverride) continue;
    try {
      const data = JSON.parse(localStorage.getItem(k));
      const found = (data.salespersons || []).find(sp =>
        sp.active !== false &&
        String(sp.username || '').trim().toLowerCase() === uNorm &&
        String(sp.password || '') === pass
      );
      if (found) {
        return { sp: found, uid, stateObj: Object.assign(defaultState(), data) };
      }
    } catch (_) {}
  }
  return null;
}

async function loginAsSalesperson() {
  const storeCodeInp = (document.getElementById('sp-login-store')?.value || '').trim() || (localStorage.getItem(LINKED_STORE_KEY) || '').trim();
  const spCounterRaw = (document.getElementById('sp-login-counter')?.value || '').trim().toUpperCase();
  if (!spCounterRaw || !validateCounterCode(spCounterRaw)) {
    return toast('Counter Code must be 1–3 letters/numbers (e.g. S1, C2, C10)', 'err');
  }
  setUseCounterCode(true);
  setLocalCounterCode(spCounterRaw);
  markCounterConfiguredOnThisPc();
  const userInp = (document.getElementById('sp-login-user')?.value || '').trim();
  const passInp = document.getElementById('sp-login-pass')?.value || '';
  const msg = document.getElementById('auth-status-msg');

  if (!storeCodeInp || !userInp || !passInp) {
    if (msg) { msg.textContent = 'Enter Store Link Code, Login ID, and Password.'; msg.style.color = 'var(--red)'; }
    return toast('Store Link Code, Login ID, and Password are required', 'err');
  }
  try {
    if (msg) { msg.textContent = 'Verifying secured staff login...'; msg.style.color = 'var(--muted)'; }
    const { user, staff } = await window.fbBridge.signInSalesperson(storeCodeInp, userInp, passInp);
    try { localStorage.setItem(LINKED_STORE_KEY, storeCodeInp); } catch (_) {}
    currentUser = { uid: storeCodeInp, email: user.email || '', displayName: staff.name || userInp, photoURL: '' };
    st = loadLocal(storeCodeInp);
    activeSalesperson = { id: staff.staffUid || user.uid, staffUid: user.uid, name: staff.name || userInp, username: staff.username || userInp };
    if (typeof saveSpSession === 'function') saveSpSession(activeSalesperson);
    cloudAuthVerified = true;
    st.shell = 'pos';
    if (activePosTab().type === 'invoice') activePosTab().salesperson = activeSalesperson.name;
    document.getElementById('auth-screen').classList.add('hidden');
    document.getElementById('setup-screen').classList.add('hidden');
    refreshSyncBadge();
    render();
    if (window.subscribeStoreForUid) window.subscribeStoreForUid(storeCodeInp, true);
    focusScan();
    toast('Signed in as ' + activeSalesperson.name, 'ok');
  } catch (err) {
    const errText = err?.message || 'Invalid credentials or account disabled.';
    if (msg) { msg.textContent = errText; msg.style.color = 'var(--red)'; }
    toast(errText, 'err');
  }
}

function logoutSalespersonToLogin() {
  activeSalesperson = null; saveSpSession(null);
  const passEl = document.getElementById('sp-login-pass');
  if (passEl) passEl.value = '';
  document.getElementById('auth-screen').classList.remove('hidden');
  applyAuthModeUI();
}

/* ==================== ZOHO POS CSV MIGRATION WIZARD ==================== */
function openZohoMigrationModal() {
  openModal('Migrate Data from Zoho POS', `
    <p style="font-size:12px;color:var(--muted);line-height:1.45">
      Export your CSV files from <b>Zoho POS</b> (Items, Customers, Vendors) and upload them below.
      Columns are auto-detected from Zoho's standard export format.
    </p>
    <div style="display:flex;flex-direction:column;gap:10px;margin-top:6px">
      <div style="border:1px solid var(--border);border-radius:6px;padding:10px;background:var(--bg-sub)">
        <div style="font-weight:600;margin-bottom:4px">1. Zoho POS Items CSV</div>
        <div style="display:flex;gap:8px;align-items:center">
          <input id="zm-items-file" type="file" accept=".csv,text/csv" style="flex:1">
          <button type="button" class="btn-blue" onclick="importZohoCSV('items')">Import Items</button>
        </div>
      </div>

      <div style="border:1px solid var(--border);border-radius:6px;padding:10px;background:var(--bg-sub)">
        <div style="font-weight:600;margin-bottom:4px">2. Zoho POS Customers CSV</div>
        <div style="display:flex;gap:8px;align-items:center">
          <input id="zm-cust-file" type="file" accept=".csv,text/csv" style="flex:1">
          <button type="button" class="btn-blue" onclick="importZohoCSV('customers')">Import Customers</button>
        </div>
      </div>

      <div style="border:1px solid var(--border);border-radius:6px;padding:10px;background:var(--bg-sub)">
        <div style="font-weight:600;margin-bottom:4px">3. Zoho POS Vendors CSV</div>
        <div style="display:flex;gap:8px;align-items:center">
          <input id="zm-vend-file" type="file" accept=".csv,text/csv" style="flex:1">
          <button type="button" class="btn-blue" onclick="importZohoCSV('vendors')">Import Vendors</button>
        </div>
      </div>

      <div id="zm-log" style="font-size:12px;color:var(--green);min-height:18px"></div>
    </div>
  `, `<button type="button" class="btn-line" onclick="closeModal()">Done</button>`, true);
}

function zohoCol(rowObj, candidates) {
  for (const c of candidates) {
    const k = c.toLowerCase().replace(/[^a-z0-9]/g, '');
    if (rowObj[k] !== undefined && String(rowObj[k]).trim() !== '') {
      return String(rowObj[k]).trim();
    }
  }
  return '';
}

const GST_STATE_ABBR = {
  'JK':'Jammu & Kashmir','HP':'Himachal Pradesh','PB':'Punjab','CH':'Chandigarh',
  'UK':'Uttarakhand','UT':'Uttarakhand','UA':'Uttarakhand','HR':'Haryana',
  'DL':'Delhi','RJ':'Rajasthan','UP':'Uttar Pradesh','BR':'Bihar','SK':'Sikkim',
  'AR':'Arunachal Pradesh','NL':'Nagaland','MN':'Manipur','MZ':'Mizoram',
  'TR':'Tripura','ML':'Meghalaya','AS':'Assam','WB':'West Bengal','JH':'Jharkhand',
  'OD':'Odisha','OR':'Odisha','CG':'Chhattisgarh','CT':'Chhattisgarh',
  'MP':'Madhya Pradesh','GJ':'Gujarat','DN':'Dadra & Nagar Haveli and Daman & Diu',
  'DD':'Dadra & Nagar Haveli and Daman & Diu','MH':'Maharashtra','KA':'Karnataka',
  'GA':'Goa','LD':'Lakshadweep','KL':'Kerala','TN':'Tamil Nadu','PY':'Puducherry',
  'AN':'Andaman & Nicobar','TS':'Telangana','TG':'Telangana',
  'AP':'Andhra Pradesh','AD':'Andhra Pradesh','LA':'Ladakh'
};

const STATE_NAME_ALIASES = {
  'chattisgarh':'Chhattisgarh',
  'pondicherry':'Puducherry',
  'orissa':'Odisha',
  'uttaranchal':'Uttarakhand',
  'newdelhi':'Delhi',
  'nctofdelhi':'Delhi',
  'jammuandkashmir':'Jammu & Kashmir',
  'andamanandnicobar':'Andaman & Nicobar',
  'andamanandnicobarislands':'Andaman & Nicobar',
  'dadraandnagarhaveli':'Dadra & Nagar Haveli and Daman & Diu',
  'damananddiu':'Dadra & Nagar Haveli and Daman & Diu',
  'dadraandnagarhavelianddamananddiu':'Dadra & Nagar Haveli and Daman & Diu',
  'lakshadweepislands':'Lakshadweep',
  'telengana':'Telangana'
};

function parseZohoNum(val, fallback = 0) {
  if (val === null || val === undefined) return fallback;
  let s = String(val).trim();
  if (!s) return fallback;
  // Strip currency words/symbols before extracting digits so "Rs. 1,250" never becomes ".1250"
  s = s.replace(/(?:^|[\s\-+(:])(?:INR|USD|EUR|GBP|Rs\.?|Re\.?)(?=[\s\d.,+-]|$)/gi, (m) => {
    const ch = m[0];
    return (ch === '-' || ch === '+') ? ch : ' ';
  });
  s = s.replace(/[₹$€£]/g, '').replace(/\/-/g, '').replace(/[,\s]/g, '');
  const m = s.match(/[-+]?(?:\d+(?:\.\d*)?|\.\d+)/);
  if (!m) return fallback;
  const n = parseFloat(m[0]);
  return Number.isFinite(n) ? n : fallback;
}

function resolveZohoStateMatch(raw) {
  const s = String(raw || '').trim();
  if (!s) return { state: st.store.state || 'West Bengal', matched: true };

  // 1. Match 2-digit GST TIN code prefix or parenthesized code (e.g. "19-West Bengal", "27", "Maharashtra (27)")
  const codeLead = s.match(/^(\d{2})(?:\s*[-–:]|\s+[A-Za-z]|\s*$)/);
  if (codeLead && GST_STATES[codeLead[1]]) return { state: GST_STATES[codeLead[1]], matched: true };
  const codeParen = s.match(/\((\d{2})\)/);
  if (codeParen && GST_STATES[codeParen[1]]) return { state: GST_STATES[codeParen[1]], matched: true };

  // 2. Match 2-letter GST/ISO state abbreviation (e.g. "MH", "WB", "IN-MH", "TN - Tamil Nadu")
  const abbrMatch = s.match(/^(?:IN[-_\s]*)?([A-Za-z]{2})(?:\s*[-–/:]\s*.*)?$/i);
  if (abbrMatch) {
    const ab = abbrMatch[1].toUpperCase();
    if (GST_STATE_ABBR[ab]) return { state: GST_STATE_ABBR[ab], matched: true };
  }

  // 3. Exact match on full state name or known alias
  const norm = normState(s.replace(/^IN[-_\s]+/i, ''));
  const exact = Object.values(GST_STATES).find(v => normState(v) === norm);
  if (exact) return { state: exact, matched: true };
  if (STATE_NAME_ALIASES[norm]) return { state: STATE_NAME_ALIASES[norm], matched: true };

  // 4. Safe substring match ONLY for long strings (>= 6 chars) so abbreviations never cross-match
  if (norm.length >= 6) {
    const sub = Object.values(GST_STATES).find(v => {
      const nv = normState(v);
      return nv.includes(norm) || norm.includes(nv);
    });
    if (sub) return { state: sub, matched: true };
  }

  return { state: st.store.state || 'West Bengal', matched: false };
}

function resolveZohoState(raw) {
  return resolveZohoStateMatch(raw).state;
}

function importZohoCSV(kind) {
  const inputId = kind === 'items' ? 'zm-items-file' : kind === 'customers' ? 'zm-cust-file' : 'zm-vend-file';
  const file = document.getElementById(inputId)?.files?.[0];
  if (!file) return toast(`Select a Zoho ${kind} CSV file first`, 'err');

  readCsvFileText(file, (rawText) => {
    const rows = parseCsvText(rawText);
    if (rows.length < 2) return toast('CSV file has no data rows', 'err');

    const rawHeaders = rows[0];
    const normHeaders = rawHeaders.map(h => h.toLowerCase().replace(/[^a-z0-9]/g, ''));

    let added = 0, skipped = 0, unknownStates = 0;
    const hints = [];

    for (let i = 1; i < rows.length; i++) {
      const cols = rows[i];
      const row = {};
      normHeaders.forEach((h, idx) => { row[h] = cols[idx] ?? ''; });

      if (kind === 'items') {
        const name = zohoCol(row, ['Item Name', 'Name', 'Product Name']);
        if (!name) continue;
        const sku = zohoCol(row, ['SKU', 'Item Code']);
        const barcode = zohoCol(row, ['UPC', 'EAN', 'ISBN', 'Barcode', 'Part Number']);
        if ((sku && st.items.some(x => x.sku && x.sku.toLowerCase() === sku.toLowerCase())) ||
            (barcode && st.items.some(x => x.barcode && x.barcode === barcode))) {
          skipped++; continue;
        }
        const category = zohoCol(row, ['Category Name', 'Item Group Name', 'Category', 'Group']) || 'General';
        st.itemGroups = st.itemGroups || [];
        if (!st.itemGroups.some(g => g.name.toLowerCase() === category.toLowerCase())) {
          st.itemGroups.push({ id: genDocId('GRP-'), name: category, desc: 'Imported from Zoho POS' });
          hints.push(['settings', 'main']);
        }
        const statusRaw = zohoCol(row, ['Status']).toLowerCase();
        const taxRaw = zohoCol(row, ['Intra State Tax Rate', 'Tax Percentage', 'Tax Rate', 'GST %', 'Intra State Tax Name']);
        const id = genDocId('ITM-');
        st.items.unshift({
          id,
          name,
          sku,
          barcode,
          hsn: zohoCol(row, ['HSN/SAC', 'HSN', 'SAC']),
          unit: zohoCol(row, ['Unit', 'Usage unit']) || 'PCS',
          category,
          brand: zohoCol(row, ['Brand', 'Manufacturer']),
          manufacturer: zohoCol(row, ['Manufacturer', 'Brand']),
          account: 'Sales',
          status: statusRaw === 'inactive' ? 'Inactive' : 'Active',
          purchaseRate: Math.max(0, parseZohoNum(zohoCol(row, ['Purchase Rate', 'Purchase Price', 'Cost Price']), 0)),
          sellingRate: Math.max(0, parseZohoNum(zohoCol(row, ['Rate', 'Selling Price', 'Sales Rate', 'MRP']), 0)),
          stock: Math.max(0, parseZohoNum(zohoCol(row, ['Stock On Hand', 'Opening Stock', 'Available Stock', 'Stock']), 0)),
          reorder: Math.max(0, parseZohoNum(zohoCol(row, ['Reorder Point', 'Reorder Level']), 5)),
          taxRate: Math.min(100, Math.max(0, parseZohoNum(taxRaw, 0))),
          img: thumb(name.slice(0, 3).toUpperCase(), '#3f62e0')
        });
        hints.push(['items', id]);
        added++;
      } else if (kind === 'customers') {
        const name = zohoCol(row, ['Display Name', 'Customer Name', 'Contact Name', 'Name']);
        if (!name || name.toLowerCase() === 'walk-in customer') continue;
        const phone = zohoCol(row, ['MobilePhone', 'Phone', 'Mobile', 'Work Phone']);
        if (st.customers.some(c => c.name.toLowerCase() === name.toLowerCase() && (!phone || c.phone === phone))) {
          skipped++; continue;
        }
        const addr = [
          zohoCol(row, ['Billing Address', 'Billing Street', 'Address']),
          zohoCol(row, ['Billing City', 'City']),
          zohoCol(row, ['Billing Code', 'Pincode'])
        ].filter(Boolean).join(', ');
        const id = genDocId('CUST-');
        st.customers.push({
          id,
          name,
          phone,
          email: zohoCol(row, ['EmailID', 'Email', 'Email Address']),
          gstin: zohoCol(row, ['GST Identification Number (GSTIN)', 'GSTIN', 'Tax ID']).toUpperCase(),
          state: (() => { const r = resolveZohoStateMatch(zohoCol(row, ['Place of Supply', 'Billing State', 'State'])); if (!r.matched) unknownStates++; return r.state; })(),
          address: addr,
          receivables: Math.max(0, parseZohoNum(zohoCol(row, ['Opening Balance', 'Receivables', 'Unused Receivables']), 0)),
          credits: Math.max(0, parseZohoNum(zohoCol(row, ['Unused Credits', 'Credits']), 0)),
          loyalty: 0,
          type: zohoCol(row, ['Customer Sub Type', 'Type']) || 'Business',
          terms: zohoCol(row, ['Payment Terms Label', 'Payment Terms']) || 'Due On Receipt',
          comments: []
        });
        hints.push(['customers', id]);
        added++;
      } else if (kind === 'vendors') {
        const name = zohoCol(row, ['Display Name', 'Vendor Name', 'Contact Name', 'Name']);
        if (!name) continue;
        if (st.vendors.some(v => v.name.toLowerCase() === name.toLowerCase())) {
          skipped++; continue;
        }
        const addr = [
          zohoCol(row, ['Billing Address', 'Billing Street', 'Address']),
          zohoCol(row, ['Billing City', 'City']),
          zohoCol(row, ['Billing Code', 'Pincode'])
        ].filter(Boolean).join(', ');
        const id = genDocId('VND-');
        st.vendors.unshift({
          id,
          name,
          company: zohoCol(row, ['Company Name', 'Company']) || name,
          contact: zohoCol(row, ['First Name', 'Primary Contact']),
          phone: zohoCol(row, ['MobilePhone', 'Phone', 'Work Phone']),
          email: zohoCol(row, ['EmailID', 'Email']),
          gstin: zohoCol(row, ['GST Identification Number (GSTIN)', 'GSTIN']).toUpperCase(),
          state: (() => { const r = resolveZohoStateMatch(zohoCol(row, ['Source of Supply', 'Billing State', 'State'])); if (!r.matched) unknownStates++; return r.state; })(),
          terms: zohoCol(row, ['Payment Terms Label', 'Payment Terms']) || 'Net 15',
          address: addr,
          status: 'Active',
          unusedCredits: 0,
          comments: [],
          timeline: []
        });
        hints.push(['vendors', id]);
        added++;
      }
    }

    st.store._updatedAt = Date.now();
    render(hints);
    const logEl = document.getElementById('zm-log');
    const stateWarn = unknownStates ? ` (${unknownStates} unrecognized state(s) defaulted to ${st.store.state || 'West Bengal'} — verify CGST/IGST)` : '';
    const summary = `✓ Imported ${added} Zoho ${kind}${skipped ? ` (${skipped} duplicates skipped)` : ''}${stateWarn}.`;
    if (logEl) logEl.textContent = summary;
    toast(summary, unknownStates ? 'warn' : 'ok');
  });
}

async function openInlineGstCaptcha(gstin, prefix, fallbackState) {
  const statusEl = document.getElementById('gst-fetch-status');
  if (!statusEl) return;
  statusEl.innerHTML = '<span style="color:var(--blue)">Loading GST Portal CAPTCHA...</span>';
  try {
    const res = await window.posAPI.gstPortalCaptcha();
    if (!res || res.ok === false || !res.image) throw new Error(res?.error || 'Could not load CAPTCHA from GST Portal');
    statusEl.innerHTML = `
      <div style="margin-top:6px;padding:8px;border:1px solid var(--border);border-radius:5px;background:var(--bg-sub);display:flex;align-items:center;gap:8px;flex-wrap:wrap">
        <img src="${res.image}" alt="CAPTCHA" style="height:34px;border:1px solid var(--border-s);border-radius:3px;background:#fff">
        <input id="gst-cap-inp" placeholder="Enter CAPTCHA" style="width:120px;padding:5px 8px" onkeydown="if(event.key==='Enter'){event.preventDefault();submitInlineGstCaptcha('${esc(gstin)}','${esc(prefix)}','${esc(fallbackState)}')}">
        <button type="button" class="btn-green" style="padding:5px 10px" onclick="submitInlineGstCaptcha('${esc(gstin)}','${esc(prefix)}','${esc(fallbackState)}')">Verify</button>
        <button type="button" class="btn-line" style="padding:5px 8px" onclick="openInlineGstCaptcha('${esc(gstin)}','${esc(prefix)}','${esc(fallbackState)}')">Refresh</button>
      </div>
    `;
    setTimeout(() => document.getElementById('gst-cap-inp')?.focus(), 20);
  } catch (err) {
    const msg = String(err?.message || err || 'CAPTCHA load failed').replace(/^Error invoking remote method '[^']+':\s*Error:\s*/i, '');
    statusEl.innerHTML = `<span style="color:var(--red)">${esc(msg)}</span>`;
    toast('CAPTCHA load failed: ' + msg, 'err');
  }
}

async function submitInlineGstCaptcha(gstin, prefix, fallbackState) {
  const cap = (document.getElementById('gst-cap-inp')?.value || '').trim();
  const statusEl = document.getElementById('gst-fetch-status');
  if (!cap) return toast('Enter the CAPTCHA shown in the image', 'warn');
  if (statusEl) statusEl.innerHTML = '<span style="color:var(--blue)">Verifying with GST Portal...</span>';

  try {
    const resp = await window.posAPI.gstPortalLookup({ gstin, captcha: cap });
    if (resp && resp.ok === false) throw new Error(resp.error || 'GST Portal verification failed');
    const data = resp && resp.data ? resp.data : resp;
    const finalState = applyGstinFieldsToForm(prefix, gstin, data, fallbackState);
    setCachedGstin(gstin, { ...data, state: finalState });

    const cancelled = String(data.status || '').toLowerCase().includes('cancel');
    if (statusEl) statusEl.innerHTML = `<span style="color:${cancelled?'var(--red)':'var(--green)'};font-weight:600">${esc(data.status || 'Active')} • ${esc(data.taxpayerType || 'Regular')} • PAN: ${gstin.slice(2,12)} • State: ${esc(finalState)}</span>`;
    toast('Loaded GSTIN details for ' + (data.tradeName || gstin), cancelled ? 'warn' : 'ok');
  } catch (err) {
    const msg = String(err?.message || err || 'Verification failed').replace(/^Error invoking remote method '[^']+':\s*Error:\s*/i, '');
    toast(msg, 'err');
    await openInlineGstCaptcha(gstin, prefix, fallbackState);
  }
}

/* ==================== IN-APP UPDATE CHECKER ==================== */
let latestUpdateInfo = null;

async function checkForAppUpdates(manual = false) {
  if (!window.posAPI?.checkAppUpdate) {
    if (manual) toast('In-app updates are only available in the Windows desktop app', 'warn');
    return;
  }
  if (!navigator.onLine) {
    if (manual) toast('Connect to the internet to check for updates', 'warn');
    return;
  }
  if (manual) toast('Checking for updates...', 'ok');
  try {
    const info = await window.posAPI.checkAppUpdate();
    latestUpdateInfo = info;
    if (info.updateAvailable) {
      openModal('Update Available — v' + info.latestVersion, `
        <div style="display:flex;flex-direction:column;gap:10px">
          <div style="font-size:13px">A new version of <b>${IS_SALESPERSON_APP ? 'Retail POS Salesperson' : 'Retail POS'}</b> is ready.</div>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;background:var(--bg-sub);padding:10px;border-radius:6px;border:1px solid var(--border)">
            <div><div style="font-size:11px;color:var(--muted)">CURRENT VERSION</div><b>v${esc(info.currentVersion)}</b></div>
            <div><div style="font-size:11px;color:var(--muted)">LATEST VERSION</div><b style="color:var(--green)">v${esc(info.latestVersion)}</b></div>
          </div>
          ${info.releaseNotes ? `<div style="font-size:12px;color:var(--muted);max-height:140px;overflow-y:auto;white-space:pre-line;border:1px solid var(--border);padding:8px;border-radius:5px">${esc(info.releaseNotes)}</div>` : ''}
          <div id="upd-dl-status" style="font-size:12px;color:var(--blue)"></div>
        </div>
      `, `
        <button type="button" class="btn-line" onclick="closeModal()">Later</button>
        <button type="button" class="btn-line" onclick="window.posAPI.openExternalUrl('${esc(info.releaseUrl)}')">View on GitHub</button>
        ${info.downloadUrl ? `<button id="btn-dl-upd" type="button" class="btn-green" onclick="startAppUpdateDownload()">Download &amp; Install</button>` : ''}
      `);
    } else if (manual) {
      toast('You are on the latest version (v' + info.currentVersion + ')', 'ok');
    }
  } catch (err) {
    if (manual) toast('Update check failed: ' + err.message, 'err');
  }
}

async function startAppUpdateDownload() {
  if (!latestUpdateInfo?.downloadUrl) return;
  const btn = document.getElementById('btn-dl-upd');
  const statusEl = document.getElementById('upd-dl-status');
  if (btn) btn.disabled = true;
  if (statusEl) statusEl.textContent = 'Downloading ' + latestUpdateInfo.fileName + ' to your Downloads folder...';
  try {
    await window.posAPI.downloadAppUpdate({
      downloadUrl: latestUpdateInfo.downloadUrl,
      fileName: latestUpdateInfo.fileName
    });
    if (statusEl) {
      statusEl.style.color = 'var(--green)';
      statusEl.textContent = 'Installer launched! Follow the setup window to finish updating.';
    }
    toast('Update downloaded and installer launched', 'ok');
  } catch (err) {
    if (statusEl) {
      statusEl.style.color = 'var(--red)';
      statusEl.textContent = err.message;
    }
    toast('Update download failed: ' + err.message, 'err');
    if (btn) btn.disabled = false;
  }
}

// Auto-check silently 6 seconds after app opens
setTimeout(() => { checkForAppUpdates(false); }, 6000);

const SP_SESSION_KEY_V2 = 'retail_pos_sp_session_v2';

function saveSpSession(sp) {
  try {
    if (sp && sp.username) {
      sessionStorage.setItem(SP_SESSION_KEY_V2, JSON.stringify(sp));
      localStorage.setItem(SP_SESSION_KEY_V2, JSON.stringify(sp));
    } else {
      sessionStorage.removeItem(SP_SESSION_KEY_V2);
      localStorage.removeItem(SP_SESSION_KEY_V2);
    }
  } catch (_) {}
}

function loadSpSession() {
  if (typeof activeSalesperson !== 'undefined' && activeSalesperson && activeSalesperson.username) {
    return activeSalesperson;
  }
  try {
    const raw = sessionStorage.getItem(SP_SESSION_KEY_V2) || localStorage.getItem(SP_SESSION_KEY_V2);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && parsed.username) {
        activeSalesperson = parsed;
        return parsed;
      }
    }
  } catch (_) {}
  return null;
}

function amountInWordsINR(value) {
  const numeric = Number(value) || 0;
  const isNeg = numeric < 0;
  const totalPaise = Math.round(Math.abs(numeric) * 100);
  const rupeePart = Math.floor(totalPaise / 100);
  const paisePart = totalPaise % 100;

  const unitsMap = {
    0: 'Zero', 1: 'One', 2: 'Two', 3: 'Three', 4: 'Four',
    5: 'Five', 6: 'Six', 7: 'Seven', 8: 'Eight', 9: 'Nine',
    10: 'Ten', 11: 'Eleven', 12: 'Twelve', 13: 'Thirteen', 14: 'Fourteen',
    15: 'Fifteen', 16: 'Sixteen', 17: 'Seventeen', 18: 'Eighteen', 19: 'Nineteen'
  };
  const tensMap = {
    2: 'Twenty', 3: 'Thirty', 4: 'Forty', 5: 'Fifty',
    6: 'Sixty', 7: 'Seventy', 8: 'Eighty', 9: 'Ninety'
  };

  const spellTwoDigit = (n) => {
    if (n < 20) return unitsMap[n];
    const t = Math.floor(n / 10);
    const u = n % 10;
    return u ? `${tensMap[t]} ${unitsMap[u]}` : tensMap[t];
  };

  const spellIndianInt = (n) => {
    if (n === 0) return 'Zero';
    const segments = [];
    const cr = Math.floor(n / 10000000);
    let rem = n % 10000000;
    if (cr) segments.push(`${cr >= 100 ? spellIndianInt(cr) : spellTwoDigit(cr)} Crore`);

    const lk = Math.floor(rem / 100000);
    rem %= 100000;
    if (lk) segments.push(`${spellTwoDigit(lk)} Lakh`);

    const th = Math.floor(rem / 1000);
    rem %= 1000;
    if (th) segments.push(`${spellTwoDigit(th)} Thousand`);

    const hd = Math.floor(rem / 100);
    rem %= 100;
    if (hd) segments.push(`${unitsMap[hd]} Hundred`);

    if (rem) segments.push(spellTwoDigit(rem));
    return segments.join(' ');
  };

  const prefix = isNeg ? 'Minus ' : '';
  if (rupeePart === 0 && paisePart === 0) return 'Rupees Zero Only';
  if (rupeePart === 0) return `${prefix}${spellTwoDigit(paisePart)} Paise Only`;
  const paiseSuffix = paisePart > 0 ? ` and ${spellTwoDigit(paisePart)} Paise` : '';
  return `${prefix}Rupees ${spellIndianInt(rupeePart)}${paiseSuffix} Only`;
}

