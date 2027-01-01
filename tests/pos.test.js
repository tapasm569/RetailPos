const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

function createPosSandbox() {
  const storage = new Map();
  const sessStorage = new Map();
  const elements = {};
  const toasts = [];

  const makeEl = (id) => ({
    id, value: '', checked: false, textContent: '', innerHTML: '', style: {},
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    addEventListener() {}, focus() {}, select() {}, remove() {}, appendChild() {},
    getBoundingClientRect() { return { left: 0, top: 0 }; }
  });

  const document = {
    body: { classList: { toggle() {}, add() {}, remove() {} } },
    getElementById(id) { return elements[id] || (elements[id] = makeEl(id)); },
    createElement(tag) { return makeEl(tag); },
    addEventListener() {},
    querySelectorAll() { return []; }
  };

  const localStorage = {
    getItem: (k) => (storage.has(k) ? storage.get(k) : null),
    setItem: (k, v) => { storage.set(String(k), String(v)); },
    removeItem: (k) => { storage.delete(String(k)); },
    key: (i) => Array.from(storage.keys())[i] ?? null,
    get length() { return storage.size; }
  };

  const sessionStorage = {
    getItem: (k) => (sessStorage.has(k) ? sessStorage.get(k) : null),
    setItem: (k, v) => { sessStorage.set(String(k), String(v)); },
    removeItem: (k) => { sessStorage.delete(String(k)); }
  };

  const ctx = {
    console, Math, Date, Number, String, Boolean, Array, Object, Set, Map, JSON, RegExp, Error,
    parseFloat, parseInt, isNaN, isFinite, encodeURIComponent, decodeURIComponent, URLSearchParams,
    setTimeout: () => 0,
    clearTimeout: () => {},
    confirm: () => true,
    navigator: { onLine: true },
    document, localStorage, sessionStorage,
    window: { location: { search: '' }, print() {}, addEventListener() {}, innerWidth: 1280 }
  };
  ctx.window.document = document;
  ctx.window.localStorage = localStorage;
  ctx.window.sessionStorage = sessionStorage;
  vm.createContext(ctx);

  for (const file of ['js/state.js', 'js/pos-counter.js', 'js/back-office.js', 'js/gst-ca-report.js']) {
    vm.runInContext(fs.readFileSync(file, 'utf8'), ctx, { filename: file });
  }

  // Intercept toast + render side effects cleanly while still saving state
  vm.runInContext(`
    window.__toasts = [];
    toast = function(msg, kind) { window.__toasts.push({ msg: String(msg), kind: kind || '' }); };
    render = function(hints) { save(hints || []); };
    var __realOpenReceiptModal = openReceiptModal; openReceiptModal = function() {};
    closeModal = function() { modalOpen = false; };
    focusScan = function() {};
    goPosSessions = function() {};
    currentUser = { uid: 'owner-test-uid', email: 'owner@test.com', displayName: 'Owner' };
    st = defaultState();
    st.store.setupDone = true;
    st.store.name = 'Test Hardware';
    st.store.state = 'West Bengal';
    st.store.loyaltyEarnPct = 1;
    st.sessions.push({
      id: 'SES-1', cashier: 'Owner', register: 'Main', status: 'Open',
      openedAt: todayStr(), closedAt: '-', prevClosure: 0, openingCounted: 1000,
      cashIn: 0, cashOut: 0, cashRefunds: 0, countedClosing: 0, denominations: {}, activities: []
    });
    st.customers.push({
      id: 'c1', name: 'Ramesh Traders', phone: '9999999999', email: '',
      gstin: '19ABCDE1234F1ZX', state: 'West Bengal', address: '',
      receivables: 0, credits: 100, loyalty: 50, type: 'Business', terms: 'Due On Receipt', comments: []
    });
    st.customers.push({
      id: 'c2', name: 'Mumbai Builders', phone: '8888888888', email: '',
      gstin: '27ABCDE1234F1Z0', state: 'Maharashtra', address: '',
      receivables: 0, credits: 0, loyalty: 0, type: 'Business', terms: 'Due On Receipt', comments: []
    });
    st.items.push(
      { id: 'i1', name: 'PVC Pipe 1in', sku: 'P1', barcode: '1001', hsn: '3917', unit: 'PCS', category: 'Pipes', brand: 'Supreme', purchaseRate: 80, sellingRate: 100, stock: 50, reorder: 5, taxRate: 18, status: 'Active' },
      { id: 'i2', name: 'GI Elbow', sku: 'E1', barcode: '1002', hsn: '7307', unit: 'PCS', category: 'Fittings', brand: 'Tata', purchaseRate: 100, sellingRate: 118, stock: 20, reorder: 5, taxRate: 18, status: 'Active' },
      { id: 'i3', name: 'Washer', sku: 'W1', barcode: '1003', hsn: '7318', unit: 'PCS', category: 'Fasteners', brand: 'Local', purchaseRate: 0.02, sellingRate: 0.06, stock: 100, reorder: 5, taxRate: 18, status: 'Active' }
    );
  `, ctx);

  return { ctx, storage, elements, getToasts: () => vm.runInContext('window.__toasts', ctx) };
}

test('1. GST 5%, 12%, 18%, 28% exclusive & inclusive + odd-paisa CGST/SGST rounding', () => {
  const { ctx } = createPosSandbox();
  for (const rateTax of [5, 12, 18, 28]) {
    const res = vm.runInContext(`
      calcCart({
        customerId: 'c1', billDiscPct: 0, taxInclusive: false, autoRound: false, useCredits: 0, redeemPoints: 0,
        items: [{ itemId: 'i1', name: 'X', qty: 1, rate: 100, discPct: 0, taxRate: ${rateTax} }]
      })
    `, ctx);
    assert.equal(res.subTotal, 100);
    assert.equal(res.taxSum, rateTax);
    assert.equal(+(res.cgst + res.sgst).toFixed(2), res.taxSum);
    assert.equal(res.igst, 0);
    assert.equal(res.total, 100 + rateTax);
  }

  // Odd-paisa GST (₹0.01): CGST + SGST must equal ₹0.01, never ₹0.02
  const odd = vm.runInContext(`
    calcCart({
      customerId: 'c1', billDiscPct: 0, taxInclusive: false, autoRound: false, useCredits: 0, redeemPoints: 0,
      items: [{ itemId: 'i3', name: 'Washer', qty: 1, rate: 0.06, discPct: 0, taxRate: 18 }]
    })
  `, ctx);
  assert.equal(odd.taxSum, 0.01);
  assert.equal(+(odd.cgst + odd.sgst).toFixed(2), 0.01);

  // Tax-inclusive ₹236 @ 18% GST -> ₹200 taxable + ₹36 GST
  const incl = vm.runInContext(`
    calcCart({
      customerId: 'c1', billDiscPct: 0, taxInclusive: true, autoRound: false, useCredits: 0, redeemPoints: 0,
      items: [{ itemId: 'i2', name: 'GI Elbow', qty: 2, rate: 118, discPct: 0, taxRate: 18 }]
    })
  `, ctx);
  assert.equal(incl.subTotal, 200);
  assert.equal(incl.taxSum, 36);
  assert.equal(incl.total, 236);
  assert.equal(incl.taxInclusive, true);
});

test('2. Inter-state IGST & 100% discount zero payable', () => {
  const { ctx } = createPosSandbox();
  const inter = vm.runInContext(`
    calcCart({
      customerId: 'c2', billDiscPct: 0, taxInclusive: false, autoRound: false, useCredits: 0, redeemPoints: 0,
      items: [{ itemId: 'i1', name: 'Pipe', qty: 2, rate: 100, discPct: 0, taxRate: 18 }]
    })
  `, ctx);
  assert.equal(inter.interState, true);
  assert.equal(inter.cgst, 0);
  assert.equal(inter.sgst, 0);
  assert.equal(inter.igst, 36);

  const free = vm.runInContext(`
    calcCart({
      customerId: 'c1', billDiscPct: 100, taxInclusive: false, autoRound: true, useCredits: 0, redeemPoints: 0,
      items: [{ itemId: 'i1', name: 'Pipe', qty: 2, rate: 100, discPct: 0, taxRate: 18 }]
    })
  `, ctx);
  assert.equal(free.total, 0);
  assert.equal(free.taxSum, 0);
});

test('3. Walk-in c0 blocked on credit & partial due; partial due deducts credits & loyalty', () => {
  const { ctx } = createPosSandbox();
  vm.runInContext(`
    var tab = activePosTab();
    tab.customerId = 'c0';
    tab.items = [{ itemId: 'i1', name: 'Pipe', hsn: '3917', unit: 'PCS', qty: 2, rate: 100, discPct: 0, taxRate: 18 }];
    document.getElementById('pd-paid').value = '100';
    document.getElementById('pd-mode').value = 'Cash';
    document.getElementById('pd-note').value = '';
    submitPartialDueSale(236);
    finalizeSale([{ mode: 'Credit Sale', amount: 236 }], 'Credit');
  `, ctx);
  assert.equal(vm.runInContext('st.invoices.length', ctx), 0);

  // Now with named customer c1 using ₹100 credit + 50 loyalty pts
  vm.runInContext(`
    var tab = activePosTab();
    tab.customerId = 'c1';
    tab.useCredits = 100;
    tab.redeemPoints = 50;
    // 236 - 100 - 50 = 86 payable; pay 36 cash, 50 due
    document.getElementById('pd-paid').value = '36';
    submitPartialDueSale(86);
  `, ctx);
  const res = vm.runInContext('({ inv: st.invoices[0], c1: getCust("c1"), delta: pendingStockDeltas["i1"] })', ctx);
  assert.equal(res.inv.paidAmount, 36);
  assert.equal(res.inv.balanceDue, 50);
  assert.equal(res.c1.credits, 0);
  assert.equal(res.c1.loyalty, 0);
  assert.equal(res.c1.receivables, 50);
  assert.equal(res.delta, -2);
  assert.ok(res.inv.billUid);
});

test('4. Tax-inclusive + bill-discount return math, due adjustment (no double refund) & void reversal', () => {
  const { ctx } = createPosSandbox();
  // Create a tax-inclusive bill: 2 x ₹118 = ₹236 with ₹100 paid Cash, ₹136 due
  vm.runInContext(`
    var tab = activePosTab();
    tab.customerId = 'c1';
    tab.taxInclusive = true;
    tab.items = [{ itemId: 'i2', name: 'GI Elbow', hsn: '7307', unit: 'PCS', qty: 2, rate: 118, discPct: 0, taxRate: 18 }];
    document.getElementById('pd-paid').value = '100';
    document.getElementById('pd-mode').value = 'Cash';
    document.getElementById('pd-note').value = '';
    submitPartialDueSale(236);
  `, ctx);

  // Return 1 unit -> must refund ₹118 (NOT ₹139.24), reduce due from ₹136 to ₹18, and pay ₹0 cash!
  vm.runInContext(`
    document.getElementById('ret-q-0').value = '1';
    document.getElementById('ret-mode').value = 'Cash';
    processSalesReturn(st.invoices[0].id);
  `, ctx);
  const afterRet = vm.runInContext('({ inv: st.invoices[0], ret: st.returns[0], ses: st.sessions[0], c1: getCust("c1") })', ctx);
  assert.equal(afterRet.ret.amount, 118);
  assert.equal(afterRet.ret.dueAdjusted, 118);
  assert.equal(afterRet.ret.payout, 0);
  assert.equal(afterRet.inv.balanceDue, 18);
  assert.equal(afterRet.c1.receivables, 18);
  assert.equal(afterRet.ses.cashRefunds, 0);

  // Return 2nd unit -> reduces remaining ₹18 due + refunds ₹100 cash
  vm.runInContext(`
    document.getElementById('ret-q-0').value = '1';
    document.getElementById('ret-mode').value = 'Cash';
    processSalesReturn(st.invoices[0].id);
  `, ctx);
  const afterRet2 = vm.runInContext('({ inv: st.invoices[0], ret: st.returns[0], ses: st.sessions[0], stats: sessionStats(st.sessions[0]) })', ctx);
  assert.equal(afterRet2.ret.dueAdjusted, 18);
  assert.equal(afterRet2.ret.payout, 100);
  assert.equal(afterRet2.ses.cashRefunds, 100);
  // Drawer cash: opening 1000 + 100 cash sale - 100 cash refund = 1000
  assert.equal(afterRet2.stats.exp, 1000);

  // Void invoice after cash refund -> drawer must STILL be 1000 (not 900!)
  vm.runInContext(`voidInvoice(st.invoices[0].id);`, ctx);
  const afterVoid = vm.runInContext('({ ses: st.sessions[0], stats: sessionStats(st.sessions[0]) })', ctx);
  assert.equal(afterVoid.ses.cashRefunds, 0);
  assert.equal(afterVoid.stats.exp, 1000);
});

test('5. FIFO customer due collection updates invoices & drawer cash once', () => {
  const { ctx } = createPosSandbox();
  vm.runInContext(`
    for (let k = 0; k < 2; k++) {
      var tab = activePosTab();
      tab.customerId = 'c1';
      tab.items = [{ itemId: 'i1', name: 'Pipe', hsn: '3917', unit: 'PCS', qty: 1, rate: 100, discPct: 0, taxRate: 0 }];
      finalizeSale([{ mode: 'Credit Sale', amount: 100 }], 'Credit');
    }
    document.getElementById('rd-v').value = '150';
    document.getElementById('rd-m').value = 'Cash';
    recordCustomerDuePayment('c1');
  `, ctx);
  const out = vm.runInContext('({ invs: st.invoices.map(i => ({ s: i.status, due: i.balanceDue })), rec: getCust("c1").receivables, exp: sessionStats(st.sessions[0]).exp })', ctx);
  assert.equal(out.rec, 50);
  // Oldest (index 1) Paid, newest (index 0) Partially Paid with 50 due
  assert.equal(out.invs[1].s, 'Paid');
  assert.equal(out.invs[1].due, 0);
  assert.equal(out.invs[0].s, 'Partially Paid');
  assert.equal(out.invs[0].due, 50);
  assert.equal(out.exp, 1150);
});

test('6. Stock adjustment validation & atomic delta queue', () => {
  const { ctx } = createPosSandbox();
  assert.equal(vm.runInContext('submitStockAdjustment("i1", 0, "Audit")', ctx), false);
  assert.equal(vm.runInContext('submitStockAdjustment("i1", 5, "")', ctx), false);
  assert.equal(vm.runInContext('submitStockAdjustment("i1", -100, "Shrinkage")', ctx), false);
  assert.equal(vm.runInContext('getItem("i1").stock', ctx), 50);

  assert.equal(vm.runInContext('submitStockAdjustment("i1", -10, "Damaged")', ctx), true);
  assert.equal(vm.runInContext('getItem("i1").stock', ctx), 40);
  assert.equal(vm.runInContext('pendingStockDeltas["i1"]', ctx), -10);
});

test('7. Corrupted backup restore is rejected & preserves original state', () => {
  const { ctx } = createPosSandbox();
  assert.throws(() => vm.runInContext('validateAndBuildRestoredState({ store: {}, items: [], invoices: [{ id: "1", items: "BAD" }] })', ctx));
  assert.throws(() => vm.runInContext('validateAndBuildRestoredState({ store: {}, items: [{ id: "i1", name: "" }] })', ctx));
  const ok = vm.runInContext('validateAndBuildRestoredState({ store: { name: "Restored" }, items: [{ id: "i1", name: "Bolt", stock: 5, sellingRate: 10 }], invoices: [] })', ctx);
  assert.equal(ok.report.items, 1);
  assert.equal(ok.state.store.name, 'Restored');
});

test('8. GSTIN checksum classification & Invalid GSTIN exception report', () => {
  const { ctx } = createPosSandbox();
  vm.runInContext(`
    st.invoices.push(
      { id: 'INV/2627/0001', dateISO: '2026-12-15', status: 'Paid', customerName: 'Valid B2B', customerGstin: '19ABCDE1234F1ZX', items: [], summary: { subTotal: 100, cgst: 9, sgst: 9, igst: 0, taxSum: 18, total: 118 } },
      { id: 'INV/2627/0002', dateISO: '2026-12-16', status: 'Paid', customerName: 'Bad GSTIN', customerGstin: '19ABCDE1234F1Z5', items: [], summary: { subTotal: 100, cgst: 9, sgst: 9, igst: 0, taxSum: 18, total: 118 } }
    );
    st.reportDateFrom = '2026-12-01';
    st.reportDateTo = '2026-12-31';
  `, ctx);
  const gst = vm.runInContext('computeGstCaData()', ctx);
  assert.equal(gst.summary.b2bCount, 1);
  assert.equal(gst.summary.b2cCount, 1);
  assert.equal(gst.summary.invalidGstinCount, 1);
  assert.equal(gst.tables.excRows[0][3], '19ABCDE1234F1Z5');
});

test('9. Counter codes (no C10/C11 collision), single-PC no-code & custom invoice validation', () => {
  const { ctx } = createPosSandbox();
  const sSingle = vm.runInContext('previewNextInvoiceNo({ useCounter: false, prefix: "MH", startNo: 251, includeFy: true })', ctx);
  const s10 = vm.runInContext('previewNextInvoiceNo({ useCounter: true, counterCode: "C10", prefix: "INV", startNo: 1, includeFy: true })', ctx);
  const s11 = vm.runInContext('previewNextInvoiceNo({ useCounter: true, counterCode: "C11", prefix: "INV", startNo: 1, includeFy: true })', ctx);
  assert.match(sSingle, /^MH\/\d{4}\/0251$/);
  assert.notEqual(s10, s11);
  assert.ok(s10.length <= 16 && s11.length <= 16);
  assert.equal(vm.runInContext('validateCustomInvoiceNo("ABCDEFGHIJKLMNOPQ").ok', ctx), false);
  assert.equal(vm.runInContext('validateCustomInvoiceNo("INV#1").ok', ctx), false);
  assert.equal(vm.runInContext('validateCustomInvoiceNo("MH/2627/0255").ok', ctx), true);
});

test('10. Salesperson restrictions & persistent offline queue recovery', () => {
  const { ctx } = createPosSandbox();
  vm.runInContext(`
    activeSalesperson = { id: 'sp1', name: 'Rahul', username: 'sales1' };
    markDirty('settings', 'main');
    markDirty('returns', 'SR-1');
    markDirty('invoices', 'INV/2627/0001');
    queueStockDelta('i1', -3);
    persistSyncQueue('owner-test-uid');
  `, ctx);
  assert.equal(vm.runInContext('dirtyRecords.has("settings:main")', ctx), false);
  assert.equal(vm.runInContext('dirtyRecords.has("returns:SR-1")', ctx), false);
  assert.equal(vm.runInContext('dirtyRecords.has("invoices:INV/2627/0001")', ctx), true);

  // Simulate app restart & reload queue
  vm.runInContext('loadSyncQueue("owner-test-uid");', ctx);
  assert.equal(vm.runInContext('dirtyRecords.has("invoices:INV/2627/0001")', ctx), true);
  assert.equal(vm.runInContext('pendingStockDeltas["i1"]', ctx), -3);

  // Block void & return in salesperson mode
  vm.runInContext(`
    st.invoices.push({ id: 'INVS1/2627/0001', status: 'Paid', items: [], summary: { total: 100 } });
    voidInvoice('INVS1/2627/0001');
  `, ctx);
  assert.equal(vm.runInContext('st.invoices[0].status', ctx), 'Paid');
});

function extractNamedFn(src, fnName) {
  const start = src.indexOf('function ' + fnName + '(');
  assert.ok(start !== -1, 'Could not find function ' + fnName);
  let pDepth = 0, paramEnd = -1;
  for (let i = src.indexOf('(', start); i < src.length; i++) {
    if (src[i] === '(') pDepth++;
    else if (src[i] === ')') {
      pDepth--;
      if (pDepth === 0) { paramEnd = i; break; }
    }
  }
  let brace = src.indexOf('{', paramEnd === -1 ? start : paramEnd);
  let depth = 0;
  for (let i = brace; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}') {
      depth--;
      if (depth === 0) return src.slice(start, i + 1);
    }
  }
  throw new Error('Unclosed function ' + fnName);
}

test('11. genDocId produces unique IDs with zero collisions across 2,000 rapid calls', () => {
  const { ctx } = createPosSandbox();
  const ids = vm.runInContext(`
    const out = new Set();
    for (let i = 0; i < 2000; i++) out.add(genDocId('ITM-'));
    out.size;
  `, ctx);
  assert.equal(ids, 2000);
});

test('12. Local save stamps _updatedAt immediately & mergeRemoteRecords protects unsynced bills/edits', () => {
  const { ctx } = createPosSandbox();
  const fbSrc = fs.readFileSync('js/firebase-sync.js', 'utf8');
  vm.runInContext(extractNamedFn(fbSrc, 'mergeRemoteRecords'), ctx);

  vm.runInContext(`
    st.invoices.push({
      id: 'INVC1/2627/0009', billUid: 'local_bill_1', status: 'Paid',
      items: [], summary: { total: 500 }, customerName: 'Local Buyer'
    });
    save([['invoices', 'INVC1/2627/0009'], ['items', 'i1'], ['settings', 'main']]);
  `, ctx);

  const localTs = vm.runInContext('st.invoices.find(x => x.id === "INVC1/2627/0009")._updatedAt', ctx);
  assert.ok(localTs > 0, '_updatedAt must be stamped immediately at local save');

  // Remote duplicate bill with newer timestamp & different billUid must NOT overwrite local unsynced bill
  vm.runInContext(`
    mergeRemoteRecords('invoices', [{
      id: 'INVC1/2627/0009', billUid: 'remote_bill_2', status: 'Paid',
      items: [], summary: { total: 999 }, customerName: 'Other PC',
      _clientId: 'other_pc', _updatedAt: Date.now() + 60000
    }]);
    mergeRemoteRecords('items', [{
      id: 'i1', deleted: true, _clientId: 'other_pc', _deletedAt: Date.now() + 60000
    }]);
    mergeRemoteRecords('settings', [{
      store: { name: 'Stale Remote Name' }, _clientId: 'other_pc', _updatedAt: Date.now() + 60000
    }]);
  `, ctx);

  const state = vm.runInContext(`({
    invName: st.invoices.find(x => x.id === 'INVC1/2627/0009').customerName,
    invConflicts: st.conflicts.filter(c => c.recordId === 'INVC1/2627/0009').length,
    itemStillHere: Boolean(getItem('i1')),
    storeName: st.store.name
  })`, ctx);

  assert.equal(state.invName, 'Local Buyer');
  assert.equal(state.invConflicts, 1);
  assert.equal(state.itemStillHere, true);
  assert.equal(state.storeName, 'Test Hardware');

  // Clean (non-dirty) item IS still deleted by remote tombstone
  vm.runInContext(`
    mergeRemoteRecords('items', [{
      id: 'i2', deleted: true, _clientId: 'other_pc', _deletedAt: Date.now() + 60000
    }]);
  `, ctx);
  assert.equal(vm.runInContext('Boolean(getItem("i2"))', ctx), false);
});

test('13. Backup restore tracks forceRestoreKeys persistently & syncRecords writes stock and deleted:false', () => {
  const { ctx } = createPosSandbox();
  vm.runInContext(`
    queueStockDelta('i1', -5);
    markDeleted('items', 'i1');
    forceRestoreKeys.add('items:i1');
    persistSyncQueue('owner-test-uid');
    loadSyncQueue('owner-test-uid');
  `, ctx);
  assert.equal(vm.runInContext('forceRestoreKeys.has("items:i1")', ctx), true);

  const fbSrc = fs.readFileSync('js/firebase-sync.js', 'utf8');
  assert.ok(fbSrc.includes('cleanRec.deleted = false;'), 'syncRecords must write deleted:false on restore');
  assert.ok(fbSrc.includes('snap.exists() && !isForceRestore'), 'syncRecords must keep stock on restore');
  const stSrc = fs.readFileSync('js/state.js', 'utf8');
  assert.ok(stSrc.includes('rec._deletedAt = 0;'), 'processRestoreBackup must reset _deletedAt');
  assert.ok(stSrc.includes('restoredKeySet.forEach(k => forceRestoreKeys.add(k));'), 'restore must queue forceRestoreKeys');
});

test('14. Zoho state resolver handles 2-letter GST codes, TIN prefixes & aliases accurately', () => {
  const { ctx } = createPosSandbox();
  const checks = [
    ['MH', 'Maharashtra'], ['WB', 'West Bengal'], ['IN-MH', 'Maharashtra'],
    ['UK', 'Uttarakhand'], ['OR', 'Odisha'], ['OD', 'Odisha'],
    ['AS', 'Assam'], ['KA', 'Karnataka'], ['HR', 'Haryana'],
    ['AP', 'Andhra Pradesh'], ['AR', 'Arunachal Pradesh'],
    ['TS', 'Telangana'], ['TG', 'Telangana'], ['CG', 'Chhattisgarh'],
    ['DL', 'Delhi'], ['19-West Bengal', 'West Bengal'], ['27', 'Maharashtra'],
    ['Maharashtra (27)', 'Maharashtra'], ['Chattisgarh', 'Chhattisgarh'],
    ['Pondicherry', 'Puducherry'], ['Orissa', 'Odisha'], ['Uttaranchal', 'Uttarakhand']
  ];
  for (const [input, expected] of checks) {
    const got = vm.runInContext(`resolveZohoState(${JSON.stringify(input)})`, ctx);
    assert.equal(got, expected, `Expected ${input} -> ${expected}, got ${got}`);
  }
  assert.equal(vm.runInContext('resolveZohoStateMatch("ZZ").matched', ctx), false);
});

test('15. RFC 4180 multi-line CSV parsing & binary Excel (.xlsx/.xls) rejection', () => {
  const { ctx } = createPosSandbox();
  ctx.__sampleCsv = '\uFEFFName,Address,Rate\r\n"Ramesh ""Pro"" Traders","12 MG Road\nNear Tower, Kolkata","Rs. 1,250.50"\n"Suresh","Line 1\r\nLine 2",500\r\n\r\n';
  const parsed = vm.runInContext('parseCsvText(__sampleCsv)', ctx);
  assert.equal(parsed.length, 3);
  assert.equal(parsed[1][0], 'Ramesh "Pro" Traders');
  assert.equal(parsed[1][1], '12 MG Road\nNear Tower, Kolkata');
  assert.equal(parsed[2][1], 'Line 1\r\nLine 2');

  // Binary checks
  const xlsxErr = vm.runInContext('detectBinaryOrExcelBuffer(new Uint8Array([0x50,0x4B,0x03,0x04]).buffer, "stock.csv")', ctx);
  const xlsErr = vm.runInContext('detectBinaryOrExcelBuffer(new Uint8Array([0xD0,0xCF,0x11,0xE0]).buffer, "stock.csv")', ctx);
  const extErr = vm.runInContext('detectBinaryOrExcelBuffer(new ArrayBuffer(0), "demo.xlsx")', ctx);
  const okErr = vm.runInContext('detectBinaryOrExcelBuffer(new Uint8Array([78,97,109,101,44,83,75,85]).buffer, "demo.csv")', ctx);
  assert.ok(xlsxErr.includes('.xlsx'));
  assert.ok(xlsErr.includes('.xls'));
  assert.ok(extErr.includes('Excel'));
  assert.equal(okErr, '');
});

test('16. parseZohoNum strips currency words/symbols cleanly before parsing', () => {
  const { ctx } = createPosSandbox();
  const cases = [
    ['Rs. 1,250', 1250],
    ['Rs.1,250.50', 1250.5],
    ['RS. 1,250/-', 1250],
    ['INR 2,500.75', 2500.75],
    ['₹1,250.00', 1250],
    ['-Rs. 125.50', -125.5],
    ['Rs. -125.50', -125.5],
    ['18% GST', 18],
    ['0.50', 0.5],
    ['', 0]
  ];
  for (const [raw, expected] of cases) {
    const got = vm.runInContext(`parseZohoNum(${JSON.stringify(raw)}, 0)`, ctx);
    assert.equal(got, expected, `Expected ${raw} -> ${expected}, got ${got}`);
  }
});

test('17. main.js enforces single-instance lock & rejects busy port 48120 cleanly', () => {
  const mainSrc = fs.readFileSync('main.js', 'utf8');
  assert.ok(mainSrc.includes('app.requestSingleInstanceLock()'), 'Missing requestSingleInstanceLock');
  assert.ok(mainSrc.includes("app.on('second-instance'"), 'Missing second-instance handler');
  assert.ok(mainSrc.includes('dialog.showErrorBox'), 'Missing error dialog');
  assert.ok(!mainSrc.includes('appServer.listen(0,'), 'Broken port 0 fallback must be removed');
});


test('18. Multi-item PO (openNewPOModal/saveNewPO), edit, partial receives with PO discount & no double-billing', () => {
  const { ctx } = createPosSandbox();
  const mockMain = { innerHTML: '' };
  ctx.__mockMain = mockMain;
  vm.runInContext('renderPurchaseOrdersPage(__mockMain);', ctx);
  assert.ok(mockMain.innerHTML.includes('onclick="openNewPOModal()"'), 'PO button must wire to openNewPOModal()');

  vm.runInContext(`
    st.vendors.push({ id: 'v1', name: 'Supreme Distributors', gstin: '19ABCDE1234F1ZX', state: 'West Bengal', status: 'Active' });
    st.items[1].stock = 2; // low stock (reorder=5)
    openNewPOModal();
    document.getElementById('po-v').value = 'v1';
    document.getElementById('ord-disc').value = '10';
    addItemToOrderDraft('i1', 10); // 10 * 80 = 800
    addItemToOrderDraft('i1', 5);  // merged -> qty 15 = 1200
    addAllLowStockToPoDraft();     // adds i2 qty 8 * 100 = 800
    saveNewPO('Issued');
  `, ctx);

  const po = vm.runInContext('st.purchaseOrders[0]', ctx);
  assert.equal(po.items.length, 2);
  assert.equal(po.items[0].qty, 15);
  assert.equal(po.items[1].qty, 8);
  assert.equal(po.discountPct, 10);
  assert.equal(po.subTotal, 1800);
  assert.equal(po.tax, 324);
  assert.equal(po.total, 2124);

  // Edit PO before receiving (keep 10% discount, set i1=10 @ 100, i2=10 @ 50 -> gross 1500, -10%=1350, +18%=1593)
  vm.runInContext(`
    openNewPOModal(null, st.purchaseOrders[0].id);
    updateOrderDraftLine(0, 'qty', '10');
    updateOrderDraftLine(0, 'rate', '100');
    updateOrderDraftLine(1, 'qty', '10');
    updateOrderDraftLine(1, 'rate', '50');
    saveNewPO('Issued');
  `, ctx);
  assert.equal(vm.runInContext('st.purchaseOrders[0].total', ctx), 1593);

  // Partial Receive #1: 4 of i1 + 5 of i2 -> convertReceiveToBill must apply 10% PO discount (=690.30) & set Partially Billed
  vm.runInContext(`
    var poId = st.purchaseOrders[0].id;
    openNewReceiveModal(poId);
    document.getElementById('prq-0').value = '4';
    document.getElementById('prq-1').value = '5';
    saveReceive(poId);
    convertReceiveToBill(st.purchaseReceives[0].id);
  `, ctx);
  const afterR1 = vm.runInContext('({ po: st.purchaseOrders[0], b1: st.bills[0] })', ctx);
  assert.equal(afterR1.po.receivedStatus, 'Partially Received');
  assert.equal(afterR1.po.billedStatus, 'Partially Billed');
  assert.equal(afterR1.b1.subTotal, 585);
  assert.equal(afterR1.b1.tax, 105.3);
  assert.equal(afterR1.b1.total, 690.3);

  // Partial Receive #2: remaining 6 of i1 + 5 of i2 -> convertReceiveToBill must bill remaining 902.70 & set Billed
  vm.runInContext(`
    var poId = st.purchaseOrders[0].id;
    openNewReceiveModal(poId);
    document.getElementById('prq-0').value = '6';
    document.getElementById('prq-1').value = '5';
    saveReceive(poId);
    convertReceiveToBill(st.purchaseReceives[0].id);
  `, ctx);
  const afterR2 = vm.runInContext('({ po: st.purchaseOrders[0], b2: st.bills[0] })', ctx);
  assert.equal(afterR2.po.receivedStatus, 'Received');
  assert.equal(afterR2.po.billedStatus, 'Billed');
  assert.equal(afterR2.b2.subTotal, 765);
  assert.equal(afterR2.b2.tax, 137.7);
  assert.equal(afterR2.b2.total, 902.7);
  assert.equal(+(afterR1.b1.total + afterR2.b2.total).toFixed(2), 1593);
});

test('19. Multi-item Sales Order (openNewSOModal/saveNewSO), edit, abandon & partial/full POS billing', () => {
  const { ctx } = createPosSandbox();
  const mockMain = { innerHTML: '' };
  ctx.__mockMain = mockMain;
  vm.runInContext('renderOrdersPage(__mockMain);', ctx);
  assert.ok(mockMain.innerHTML.includes('onclick="openNewSOModal()"'), 'SO button must wire to openNewSOModal()');

  vm.runInContext(`
    st.store.allowNegativeStock = false;
    openNewSOModal();
    document.getElementById('so-c').value = 'c1';
    document.getElementById('ord-disc').value = '0';
    addItemToOrderDraft('i1', 4);
    addItemToOrderDraft('i2', 2);
    updateOrderDraftLine(0, 'rate', '95'); // 4*95=380 + 2*118=236 -> sub=616, tax=110.88, tot=726.88
    saveNewSO();
  `, ctx);

  const so = vm.runInContext('st.salesOrders[0]', ctx);
  assert.equal(so.items.length, 2);
  assert.equal(so.subTotal, 616);
  assert.equal(so.tax, 110.88);
  assert.equal(so.total, 726.88);

  // Edit SO before invoicing & add 3rd item
  vm.runInContext(`
    openNewSOModal(st.salesOrders[0].id);
    addItemToOrderDraft('i3', 10);
    saveNewSO();
  `, ctx);
  assert.equal(vm.runInContext('st.salesOrders[0].items.length', ctx), 3);

  // 1) Loading SO into POS must NOT mark it Invoiced; clearing cart leaves it Confirmed
  vm.runInContext(`
    addCartItem('i1', 1);
    loadSOIntoPos(st.salesOrders[0].id);
  `, ctx);
  const loaded = vm.runInContext('({ tab: activePosTab(), tabCount: st.posTabs.length, status: st.salesOrders[0].status, soId: st.salesOrders[0].id })', ctx);
  assert.equal(loaded.status, 'Confirmed', 'SO must remain Confirmed until sale completes');
  assert.equal(loaded.tabCount, 2);
  assert.equal(loaded.tab.sourceSoId, loaded.soId);
  assert.equal(loaded.tab.customerId, 'c1');
  assert.equal(loaded.tab.items.length, 3);
  assert.equal(loaded.tab.items[0].rate, 95);
  assert.equal(loaded.tab.items[0].qty, 4);

  vm.runInContext('clearActiveCart();', ctx);
  assert.equal(vm.runInContext('st.salesOrders[0].status', ctx), 'Confirmed');
  assert.equal(vm.runInContext('activePosTab().sourceSoId', ctx), '');

  // 2) Partial stock load -> complete bill -> Partially Invoiced -> second load bills ONLY remaining item (no double-billing)
  const partialRes = vm.runInContext(`
    const origI3 = getItem('i3').stock;
    getItem('i3').stock = 0;
    loadSOIntoPos(st.salesOrders[0].id);
    const firstItems = activePosTab().items.map(l => ({ id: l.itemId, qty: l.qty }));
    const tot1 = calcCart(activePosTab()).total;
    finalizeSale([{ mode: 'Cash', amount: tot1, tendered: tot1, change: 0, ref: 'Cash' }], 'Paid');
    const midStatus = st.salesOrders[0].status;
    const midInvCount = (st.salesOrders[0].invoiceIds || []).length;

    getItem('i3').stock = origI3;
    loadSOIntoPos(st.salesOrders[0].id);
    const secondItems = activePosTab().items.map(l => ({ id: l.itemId, qty: l.qty }));
    const tot2 = calcCart(activePosTab()).total;
    finalizeSale([{ mode: 'Cash', amount: tot2, tendered: tot2, change: 0, ref: 'Cash' }], 'Paid');
    ({
      firstItems,
      midStatus,
      midInvCount,
      secondItems,
      finalStatus: st.salesOrders[0].status,
      finalInvCount: (st.salesOrders[0].invoiceIds || []).length
    });
  `, ctx);
  assert.equal(partialRes.firstItems.length, 2, 'First partial load should skip out-of-stock i3');
  assert.equal(partialRes.midStatus, 'Partially Invoiced');
  assert.equal(partialRes.midInvCount, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(partialRes.secondItems)), [{ id: 'i3', qty: 10 }], 'Second load must include ONLY unbilled i3 (no double billing)');
  assert.equal(partialRes.finalStatus, 'Invoiced');
  assert.equal(partialRes.finalInvCount, 2);
});

test('20. Multi-item Direct Vendor Bill (openNewBillModal/saveManualBill) updates stock & atomic deltas', () => {
  const { ctx } = createPosSandbox();
  vm.runInContext(`
    st.vendors.push({ id: 'v1', name: 'Supreme Distributors', gstin: '19ABCDE1234F1ZX', state: 'West Bengal', status: 'Active' });
    openNewBillModal('v1');
    document.getElementById('bl-v').value = 'v1';
    document.getElementById('ord-disc').value = '5';
    addItemToOrderDraft('i1', 10); // 10 * 80 = 800
    addItemToOrderDraft('i2', 5);  // 5 * 100 = 500 -> gross 1300, -5% = 1235, 18% GST = 222.30, total = 1457.30
    saveManualBill();
  `, ctx);

  const res = vm.runInContext('({ bill: st.bills[0], s1: getItem("i1").stock, s2: getItem("i2").stock, d1: pendingStockDeltas["i1"], d2: pendingStockDeltas["i2"] })', ctx);
  assert.equal(res.bill.items.length, 2);
  assert.equal(res.bill.discountPct, 5);
  assert.equal(res.bill.subTotal, 1235);
  assert.equal(res.bill.tax, 222.3);
  assert.equal(res.bill.total, 1457.3);
  assert.equal(res.bill.balance, 1457.3);
  assert.equal(res.s1, 60);
  assert.equal(res.s2, 25);
  assert.equal(res.d1, 10);
  assert.equal(res.d2, 5);
});


test('21. Modern A4 invoice, Indian amount-in-words, custom/auto shop logo & per-invoice format toggle', () => {
  const { ctx } = createPosSandbox();
  assert.equal(vm.runInContext('amountInWordsINR(980)', ctx), 'Rupees Nine Hundred Eighty Only');
  assert.equal(vm.runInContext('amountInWordsINR(12540.75)', ctx), 'Rupees Twelve Thousand Five Hundred Forty and Seventy Five Paise Only');
  assert.equal(vm.runInContext('amountInWordsINR(100000)', ctx), 'Rupees One Lakh Only');

  const logoRes = vm.runInContext(`
    st.store.name = 'MONDAL HARDWARE';
    st.store.logoDataUrl = '';
    const autoSvg = getShopLogoMarkup(st.store, 56);
    st.store.logoDataUrl = 'data:image/png;base64,iVBORw0KGgo=';
    const customImg = getShopLogoMarkup(st.store, 56);
    resetShopLogo();
    ({ autoSvg, customImg, afterReset: st.store.logoDataUrl });
  `, ctx);
  assert.ok(logoRes.autoSvg.includes('<svg') && logoRes.autoSvg.includes('>MH<'), 'Auto monogram SVG should show MH');
  assert.ok(logoRes.customImg.includes('<img src="data:image/png;base64,'), 'Custom logo should render <img>');
  assert.equal(logoRes.afterReset, '');

  const modals = vm.runInContext(`
    const inv = {
      id: 'INV/2627/9999',
      date: '01 Jan 2027',
      customerId: 'c1',
      customerName: 'Walk-in Customer',
      customerState: 'West Bengal',
      status: 'Paid',
      paidAmount: 980,
      balanceDue: 0,
      items: [{ itemId: 'i1', name: 'Garden Spade', hsn: '8201', unit: 'PCS', qty: 1, rate: 875, discPct: 0, taxRate: 12 }],
      summary: { subTotal: 875, itemDiscSum: 0, billDisc: 0, interState: false, cgst: 52.5, sgst: 52.5, igst: 0, total: 980, taxInclusive: false }
    };
    st.invoices.unshift(inv);
    const out = {};
    const _origOpen = openModal;
    openModal = (title, body, foot, wide) => { out.last = { title, body, foot, wide }; };
    __realOpenReceiptModal(inv.id, 'a4');
    out.a4 = out.last;
    __realOpenReceiptModal(inv.id, '80mm');
    out.t80 = out.last;
    openModal = _origOpen;
    out;
  `, ctx);
  assert.equal(modals.a4.wide, true);
  assert.ok(modals.a4.body.includes('a4-modern'), 'A4 mode must render modern A4 invoice');
  assert.ok(modals.a4.body.includes('Amount in Words'), 'A4 mode must include Amount in Words');
  assert.ok(modals.a4.body.includes('Print Format:'), 'Modal must include per-invoice format switcher');
  assert.equal(modals.t80.wide, false);
  assert.ok(!modals.t80.body.includes('a4-modern') && modals.t80.body.includes('r-hr'), 'Thermal 80mm mode must preserve original thermal layout');
});

test('22. GSTIN per-provider API keys persist independently, cache works & missing paid key does not hijack to CAPTCHA', async () => {
  const { ctx } = createPosSandbox();
  const res = vm.runInContext(`
    // Save keys for two different paid providers
    setLocalGstApiKey('KEY-APPY-111', 'appyflow');
    setLocalGstApiKey('KEY-CHK-222', 'gstincheck');
    // Switching to gstportal or offline must NOT erase paid keys
    st.store.gstApiProvider = 'gstportal';
    setLocalGstApiKey('', 'gstportal');
    ({
      appy: getLocalGstApiKey('appyflow'),
      chk: getLocalGstApiKey('gstincheck'),
      portal: getLocalGstApiKey('gstportal'),
      summary: getSavedGstProvidersSummary()
    });
  `, ctx);
  assert.equal(res.appy, 'KEY-APPY-111');
  assert.equal(res.chk, 'KEY-CHK-222');
  assert.equal(res.portal, '');
  assert.ok(res.summary.includes('AppyFlow') && res.summary.includes('GSTINCheck'));

  // Missing key on a paid provider must NOT call gstPortalCaptcha; it should set canonical state and report error
  const missingKeyRes = await vm.runInContext(`(async () => {
    let captchaCalled = false;
    window.posAPI = {
      gstPortalCaptcha: async () => { captchaCalled = true; return { ok: true, image: 'data:image/png;base64,AA==' }; },
      lookupGstin: async () => ({ ok: true, data: { tradeName: 'Test Co', state: 'WRONG STATE', status: 'Active' } })
    };
    st.store.gstApiProvider = 'gstinapi';
    setLocalGstApiKey('', 'gstinapi');
    document.getElementById('cm-g').value = '19ABCDE1234F1ZX';
    document.getElementById('cm-st').value = 'Assam';
    document.getElementById('gst-fetch-status').innerHTML = '';
    await fetchGstinDetails('cm-g', 'cm');
    return {
      captchaCalled,
      stateSet: document.getElementById('cm-st').value,
      statusHtml: document.getElementById('gst-fetch-status').innerHTML
    };
  })()`, ctx);
  assert.equal(missingKeyRes.captchaCalled, false, 'Missing paid API key must not silently trigger GST Portal CAPTCHA');
  assert.equal(missingKeyRes.stateSet, 'West Bengal', 'Canonical state must be derived from GSTIN prefix 19');
  assert.ok(missingKeyRes.statusHtml.includes('No API key saved'), 'Should show clear missing key message');

  // Live lookup caches result; second lookup uses cache without calling lookupGstin again
  const cacheRes = await vm.runInContext(`(async () => {
    let calls = 0;
    window.posAPI.lookupGstin = async () => {
      calls++;
      return { ok: true, data: { tradeName: 'Mondal Traders', legalName: 'Mondal Traders LLP', state: 'WEST BENGAL', address: 'Kolkata 700001', status: 'Active' } };
    };
    setLocalGstApiKey('KEY-GSTAPI-333', 'gstinapi');
    await fetchGstinDetails('cm-g', 'cm');
    const name1 = document.getElementById('cm-n').value;
    const state1 = document.getElementById('cm-st').value;
    document.getElementById('cm-n').value = '';
    await fetchGstinDetails('cm-g', 'cm');
    return { calls, name1, state1, name2: document.getElementById('cm-n').value };
  })()`, ctx);
  assert.equal(cacheRes.calls, 1, 'Second lookup for same GSTIN should hit 30-day local cache');
  assert.equal(cacheRes.name1, 'Mondal Traders');
  assert.equal(cacheRes.name2, 'Mondal Traders');
  assert.equal(cacheRes.state1, 'West Bengal');
});
