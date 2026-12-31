const fs = require('fs');

function replaceExact(content, target, replacement, label) {
  if (!content.includes(target)) {
    throw new Error(`Anchor not found for: ${label}`);
  }
  return content.replace(target, replacement);
}

function replaceBlock(content, startMarker, endMarker, replacement, label) {
  const s = content.indexOf(startMarker);
  if (s === -1) throw new Error(`Start marker not found for: ${label}`);
  const e = content.indexOf(endMarker, s);
  if (e === -1) throw new Error(`End marker not found for: ${label}`);
  return content.slice(0, s) + replacement + content.slice(e + endMarker.length);
}

/* ==================== 1. main.js (Local backup date) ==================== */
let mainJs = fs.readFileSync('main.js', 'utf8');
mainJs = replaceExact(
  mainJs,
  `const day = new Date().toISOString().slice(0, 10);`,
  `const _now = new Date();
    const day = \`\${_now.getFullYear()}-\${String(_now.getMonth() + 1).padStart(2, '0')}-\${String(_now.getDate()).padStart(2, '0')}\`;`,
  'main.js local date'
);
fs.writeFileSync('main.js', mainJs, 'utf8');

/* ==================== 2. js/state.js ==================== */
let stateJs = fs.readFileSync('js/state.js', 'utf8');

stateJs = replaceExact(
  stateJs,
  `const LOCAL_API_KEY = 'retail_pos_gst_apikey_local';`,
  `const LOCAL_API_KEY = 'retail_pos_gst_apikey_local';
const SYNC_QUEUE_PREFIX = 'retail_pos_sync_queue_v1_';`,
  'state.js SYNC_QUEUE_PREFIX'
);

stateJs = replaceExact(
  stateJs,
  `function normState(s) {
  return String(s || '').trim().toLowerCase().replace(/[^a-z]/g, '');
}`,
  `function normState(s) {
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
  return code ? \`\${s} (\${code})\` : s;
}

function getFinancialYearCode(d = new Date()) {
  const y = d.getFullYear();
  const startY = d.getMonth() >= 3 ? y : y - 1;
  const endY = startY + 1;
  return \`\${String(startY % 100).padStart(2, '0')}\${String(endY % 100).padStart(2, '0')}\`;
}

// GST Rule 46(b): Consecutive serial number <= 16 chars per FY + counter
function genInvoiceNo() {
  const fy = getFinancialYearCode(new Date());
  const pfx = (st?.store?.prefix || 'INV').replace(/[^A-Z0-9]/gi, '').toUpperCase().slice(0, 3) || 'INV';
  const cc = (st?.store?.counterCode || 'C1').replace(/[^A-Z0-9]/gi, '').toUpperCase().slice(0, 2) || 'C1';
  const seriesPrefix = \`\${pfx}\${cc}/\${fy}/\`;
  const seqKey = \`\${fy}:\${cc}\`;
  st.store.invSeqMap = st.store.invSeqMap || {};
  let maxSeq = Number(st.store.invSeqMap[seqKey] || 0);
  (st.invoices || []).forEach(inv => {
    const id = String(inv?.id || '');
    if (id.startsWith(seriesPrefix)) {
      const tail = parseInt(id.slice(seriesPrefix.length), 10);
      if (Number.isFinite(tail) && tail > maxSeq) maxSeq = tail;
    }
  });
  const nextSeq = maxSeq + 1;
  st.store.invSeqMap[seqKey] = nextSeq;
  const seqStr = String(nextSeq).padStart(4, '0');
  const full = \`\${seriesPrefix}\${seqStr}\`;
  return full.length <= 16 ? full : \`\${pfx.slice(0, 2)}\${cc}/\${fy}/\${seqStr}\`.slice(0, 16);
}`,
  'state.js GST state code + genInvoiceNo'
);

stateJs = replaceExact(
  stateJs,
  `allowNegativeStock: false, loyaltyEarnPct: 1,`,
  `allowNegativeStock: false, loyaltyEarnPct: 1, invSeqMap: {},`,
  'state.js invSeqMap default'
);

stateJs = replaceExact(
  stateJs,
  `      return merged;
    }
  } catch (e) {}
  return defaultState();
}`,
  `      loadSyncQueue(uid);
      return merged;
    }
  } catch (e) {}
  loadSyncQueue(uid);
  return defaultState();
}`,
  'state.js loadSyncQueue in loadLocal'
);

stateJs = replaceBlock(
  stateJs,
  `const dirtyRecords = new Set();`,
  `    syncState = 'err';
    refreshSyncBadge();
  }
}`,
  `const dirtyRecords = new Set();
const deletedRecords = [];
const pendingStockDeltas = {};
let syncInFlight = false;
let syncQueuedAgain = false;

function syncQueueKey(uid) {
  return SYNC_QUEUE_PREFIX + (uid || currentUser?.uid || 'guest');
}

function hasPendingSync() {
  return dirtyRecords.size > 0 || deletedRecords.length > 0 || Object.keys(pendingStockDeltas).length > 0;
}

function persistSyncQueue(uid = currentUser?.uid) {
  if (!uid) return;
  try {
    localStorage.setItem(syncQueueKey(uid), JSON.stringify({
      dirty: Array.from(dirtyRecords),
      deleted: deletedRecords,
      stockDeltas: pendingStockDeltas
    }));
  } catch (_) {}
}

function loadSyncQueue(uid) {
  dirtyRecords.clear();
  deletedRecords.length = 0;
  Object.keys(pendingStockDeltas).forEach(k => delete pendingStockDeltas[k]);
  if (!uid) return;
  try {
    const raw = localStorage.getItem(syncQueueKey(uid));
    if (!raw) return;
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed.dirty)) parsed.dirty.forEach(k => { if (k) dirtyRecords.add(String(k)); });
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

function markDirty(collectionName, id) {
  if (id) dirtyRecords.add(\`\${collectionName}:\${id}\`);
}

function markDeleted(collectionName, id) {
  if (!collectionName || !id) return;
  const sid = String(id);
  dirtyRecords.delete(\`\${collectionName}:\${sid}\`);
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
      window.posAPI.saveBackup(serialized).catch(() => {});
    }
    toast('CRITICAL: Local storage is full! Emergency disk backup saved — export & archive old data immediately.', 'err');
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
    markDirty('settings', 'main');
    const cols = ['items','customers','salesOrders','invoices','customerPayments','returns','creditNotes','adjustments','vendors','purchaseOrders','purchaseReceives','bills','paymentsMade','vendorCredits','sessions','packages'];
    cols.forEach(c => (st[c] || []).forEach(r => { if (r && r.id && !(c === 'customers' && r.id === 'c0')) markDirty(c, r.id); }));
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
      const res = await window.fbBridge.syncRecords(currentUser.uid, st, dirtySnap, deletedSnap, CLIENT_ID);
      if (res && Array.isArray(res.succeededDirty)) {
        res.succeededDirty.forEach(k => dirtyRecords.delete(k));
      }
      if (res && Array.isArray(res.succeededDeletes)) {
        const doneDel = new Set(res.succeededDeletes.map(d => \`\${d.colName}:\${d.id}\`));
        for (let i = deletedRecords.length - 1; i >= 0; i--) {
          if (doneDel.has(\`\${deletedRecords[i].colName}:\${deletedRecords[i].id}\`)) {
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
        chip.innerHTML = \`<span class="dot"></span><span>\${esc(syncLabel)}</span>\`;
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
      chip.innerHTML = \`<span class="dot"></span><span>\${esc(syncLabel)}</span>\`;
    }
  } finally {
    syncInFlight = false;
    if (syncQueuedAgain) {
      syncQueuedAgain = false;
      setTimeout(() => flushDirtyToCloud(), 400);
    }
  }
}`,
  'state.js persistent queue & safe save/flush'
);

stateJs = replaceExact(
  stateJs,
  `function todayISO() { return new Date().toISOString().slice(0, 10); }`,
  `function localISO(d = new Date()) {
  return \`\${d.getFullYear()}-\${String(d.getMonth() + 1).padStart(2, '0')}-\${String(d.getDate()).padStart(2, '0')}\`;
}
function todayISO() { return localISO(new Date()); }`,
  'state.js localISO/todayISO'
);

fs.writeFileSync('js/state.js', stateJs, 'utf8');

/* ==================== 3. js/pos-counter.js ==================== */
let posJs = fs.readFileSync('js/pos-counter.js', 'utf8');

// 3a. calcCart saves taxInclusive & billDiscPct
posJs = replaceExact(
  posJs,
  `    itemCount: tab.items.length, qtySum: +qtySum.toFixed(2),
    subTotal: finalSub, itemDiscSum: +itemDiscSum.toFixed(2), billDisc,
    taxSum: finalTax, cgst, sgst, igst, interState,
    creditUsed: +creditUsed.toFixed(2), loyaltyUsed: +loyaltyUsed.toFixed(2),
    roundOff, total, lines`,
  `    itemCount: tab.items.length, qtySum: +qtySum.toFixed(2),
    subTotal: finalSub, itemDiscSum: +itemDiscSum.toFixed(2), billDisc, billDiscPct,
    taxInclusive: Boolean(tab.taxInclusive),
    taxSum: finalTax, cgst, sgst, igst, interState,
    creditUsed: +creditUsed.toFixed(2), loyaltyUsed: +loyaltyUsed.toFixed(2),
    roundOff, total, lines`,
  'pos-counter.js calcCart taxInclusive & billDiscPct'
);

// 3b. submitPartialDueSale: sequential GST inv no, deduct credits/loyalty, queue stock delta, record loyaltyEarned
posJs = replaceBlock(
  posJs,
  `function submitPartialDueSale(total) {`,
  `  toast(\`Saved \${id}: Paid \${fmt(actualPaid)}, Due \${fmt(dueAmt)}\`, 'warn');
  openReceiptModal(id);
}`,
  `function submitPartialDueSale(total) {
  const paidNow = parseFloat(document.getElementById('pd-paid')?.value);
  if (!Number.isFinite(paidNow) || paidNow < 0 || paidNow > total + 0.005) {
    return toast(\`Paid Now must be between ₹0.00 and \${fmt(total)}\`, 'err');
  }
  const actualPaid = +Math.min(total, paidNow).toFixed(2);
  const dueAmt = +(total - actualPaid).toFixed(2);
  const mode = document.getElementById('pd-mode').value;
  const note = document.getElementById('pd-note').value.trim();

  if (dueAmt <= 0.005) {
    finalizeSale([{ mode, amount: total, tendered: total, change: 0, ref: note || mode }], 'Paid');
    return;
  }

  const tab = activePosTab(), cust = getCust(tab.customerId), c = calcCart(tab);
  const id = genInvoiceNo();
  const dirtyHints = [['settings', 'main']];

  tab.items.forEach(l => {
    const it = getItem(l.itemId);
    if (it) {
      it.stock = +(it.stock - l.qty).toFixed(2);
      if (!st.store.allowNegativeStock && it.stock < 0) it.stock = 0;
      queueStockDelta(it.id, -Number(l.qty));
    }
  });

  let loyaltyEarned = 0;
  if (cust.id !== 'c0') {
    if (c.creditUsed > 0) cust.credits = Math.max(0, +(Number(cust.credits || 0) - c.creditUsed).toFixed(2));
    if (c.loyaltyUsed > 0) cust.loyalty = Math.max(0, +(Number(cust.loyalty || 0) - c.loyaltyUsed).toFixed(2));
    cust.receivables = +(Number(cust.receivables || 0) + dueAmt).toFixed(2);
    if (st.store.loyaltyEarnPct > 0 && actualPaid > 0) {
      loyaltyEarned = Math.floor(actualPaid * (st.store.loyaltyEarnPct / 100));
      cust.loyalty = (cust.loyalty || 0) + loyaltyEarned;
    }
    dirtyHints.push(['customers', cust.id]);
  }

  const payments = [];
  if (actualPaid > 0) payments.push({ mode, amount: actualPaid, tendered: actualPaid, change: 0, ref: note || 'Partial Paid' });
  payments.push({ mode: 'Due Balance', amount: dueAmt, ref: note || 'Pay Later' });

  st.invoices.unshift({
    id, sessionId: openSession().id, date: todayStr(), dateISO: todayISO(),
    customerId: cust.id, customerName: cust.name, customerGstin: cust.gstin || '',
    customerState: cust.state || st.store.state,
    salesperson: tab.salesperson || st.store.cashier,
    status: actualPaid > 0 ? 'Partially Paid' : 'Credit',
    paidAmount: actualPaid,
    balanceDue: dueAmt,
    loyaltyEarned,
    dueNote: note,
    items: JSON.parse(JSON.stringify(tab.items)),
    summary: c,
    payments
  });
  dirtyHints.push(['invoices', id]);

  tab.items = []; tab.billDiscPct = 0; tab.redeemPoints = 0; tab.useCredits = 0; tab.customerId = 'c0';
  closeModal();
  render(dirtyHints);
  toast(\`Saved \${id}: Paid \${fmt(actualPaid)}, Due \${fmt(dueAmt)}\`, 'warn');
  openReceiptModal(id);
}`,
  'pos-counter.js submitPartialDueSale'
);

// 3c. finalizeSale: sequential GST inv no, queue stock delta, record loyaltyEarned
posJs = replaceBlock(
  posJs,
  `function finalizeSale(payments, status) {`,
  `  render(dirtyHints);
  openReceiptModal(id);
}`,
  `function finalizeSale(payments, status) {
  const tab = activePosTab(), cust = getCust(tab.customerId), c = calcCart(tab);
  const id = genInvoiceNo();
  const dirtyHints = [['settings', 'main']];

  tab.items.forEach(l => {
    const it = getItem(l.itemId);
    if (it) {
      it.stock = +(it.stock - l.qty).toFixed(2);
      if (!st.store.allowNegativeStock && it.stock < 0) it.stock = 0;
      queueStockDelta(it.id, -Number(l.qty));
    }
  });

  let loyaltyEarned = 0;
  if (cust.id !== 'c0') {
    if (c.creditUsed > 0) cust.credits = Math.max(0, +(Number(cust.credits || 0) - c.creditUsed).toFixed(2));
    if (c.loyaltyUsed > 0) cust.loyalty = Math.max(0, +(Number(cust.loyalty || 0) - c.loyaltyUsed).toFixed(2));
    if (status === 'Credit') {
      cust.receivables = +(Number(cust.receivables || 0) + c.total).toFixed(2);
    } else if (st.store.loyaltyEarnPct > 0) {
      loyaltyEarned = Math.floor(c.total * (st.store.loyaltyEarnPct / 100));
      cust.loyalty = (cust.loyalty || 0) + loyaltyEarned;
    }
    dirtyHints.push(['customers', cust.id]);
  }

  const paidAmt = status === 'Credit' ? 0 : c.total;
  const balanceDue = status === 'Credit' ? c.total : 0;

  st.invoices.unshift({
    id, sessionId: openSession().id, date: todayStr(), dateISO: todayISO(),
    customerId: cust.id, customerName: cust.name, customerGstin: cust.gstin || '',
    customerState: cust.state || st.store.state,
    salesperson: tab.salesperson || st.store.cashier,
    status, paidAmount: paidAmt, balanceDue, loyaltyEarned,
    items: JSON.parse(JSON.stringify(tab.items)),
    summary: c, payments
  });
  dirtyHints.push(['invoices', id]);

  tab.items = []; tab.billDiscPct = 0; tab.redeemPoints = 0; tab.useCredits = 0; tab.customerId = 'c0';
  closeModal();
  render(dirtyHints);
  openReceiptModal(id);
}`,
  'pos-counter.js finalizeSale'
);

// 3d. processSalesReturn: fix tax-inclusive + bill discount + due bill double-refund + offline stock delta
posJs = replaceBlock(
  posJs,
  `function processSalesReturn(invId) {`,
  `  toast(\`Return \${srId} processed (\${fmt(refundAmt)})\`, 'ok');
}`,
  `function processSalesReturn(invId) {
  const inv = st.invoices.find(i => i.id === invId);
  if (!inv) return;
  const dirtyHints = [['invoices', inv.id]];
  const s = inv.summary || {};
  const taxIncl = Boolean(s.taxInclusive);
  const interState = Boolean(s.interState);
  let billDiscPct = Number(s.billDiscPct);
  if (!Number.isFinite(billDiscPct)) {
    const bd = Number(s.billDisc || 0), sub = Number(s.subTotal || 0);
    billDiscPct = (bd > 0 && (sub + bd) > 0) ? (bd / (sub + bd)) * 100 : 0;
  }
  const billDiscFactor = 1 - Math.min(100, Math.max(0, billDiscPct)) / 100;

  const retLines = [];
  let retTaxable = 0, retTax = 0, refundAmt = 0;

  inv.items.forEach((l, idx) => {
    const prevRet = Number(l.returnedQty || 0);
    const maxRem = Math.max(0, +(l.qty - prevRet).toFixed(3));
    const rq = Math.min(maxRem, Math.max(0, parseFloat(document.getElementById(\`ret-q-\${idx}\`)?.value) || 0));
    if (rq > 0) {
      l.returnedQty = +(prevRet + rq).toFixed(3);
      const it = getItem(l.itemId);
      if (it) {
        it.stock = +(it.stock + rq).toFixed(2);
        queueStockDelta(it.id, Number(rq));
      }
      const rateTax = Math.max(0, Number(l.taxRate || 0));
      const discPct = Math.min(100, Math.max(0, Number(l.discPct || 0)));
      const lineNet = rq * Number(l.rate || 0) * (1 - discPct / 100) * billDiscFactor;
      let lTaxable, lTax, lTotal;
      if (taxIncl) {
        lTaxable = lineNet / (1 + rateTax / 100);
        lTax = lineNet - lTaxable;
        lTotal = lineNet;
      } else {
        lTaxable = lineNet;
        lTax = lTaxable * (rateTax / 100);
        lTotal = lTaxable + lTax;
      }
      retTaxable += lTaxable;
      retTax += lTax;
      refundAmt += lTotal;
      retLines.push({
        itemId: l.itemId, name: l.name, qty: rq,
        taxable: +lTaxable.toFixed(2), tax: +lTax.toFixed(2), amount: +lTotal.toFixed(2)
      });
    }
  });

  if (!retLines.length) return toast('Enter return quantity greater than 0', 'err');

  const prevReturnedTotal = st.returns
    .filter(r => r.invId === inv.id)
    .reduce((sum, r) => sum + Number(r.amount || 0), 0);
  const maxRemainingInvVal = Math.max(0, +(Number(s.total || 0) - prevReturnedTotal).toFixed(2));
  const allReturned = inv.items.every(l => (l.returnedQty || 0) >= l.qty - 0.001);
  refundAmt = allReturned
    ? maxRemainingInvVal
    : Math.min(maxRemainingInvVal, +refundAmt.toFixed(2));

  retTaxable = +retTaxable.toFixed(2);
  retTax = +retTax.toFixed(2);
  const retCgst = interState ? 0 : +(retTax / 2).toFixed(2);
  const retSgst = interState ? 0 : +(retTax - retCgst).toFixed(2);
  const retIgst = interState ? retTax : 0;

  const mode = document.getElementById('ret-mode').value;
  inv.status = allReturned ? 'Returned' : 'Partially Returned';

  // Reduce pending due FIRST so due bills are NEVER double-refunded
  const cust = getCust(inv.customerId);
  let dueReduce = 0;
  if (Number(inv.balanceDue || 0) > 0) {
    dueReduce = Math.min(Number(inv.balanceDue), refundAmt);
    dueReduce = +dueReduce.toFixed(2);
    inv.balanceDue = Math.max(0, +(Number(inv.balanceDue) - dueReduce).toFixed(2));
    if (allReturned && inv.balanceDue > 0 && inv.balanceDue <= 1) {
      dueReduce = +(dueReduce + inv.balanceDue).toFixed(2);
      inv.balanceDue = 0;
    }
    if (cust.id !== 'c0' && dueReduce > 0) {
      cust.receivables = Math.max(0, +(Number(cust.receivables || 0) - dueReduce).toFixed(2));
      dirtyHints.push(['customers', cust.id]);
    }
  }

  // Only refund/credit the amount ABOVE what was waived from balanceDue
  const netPayout = Math.max(0, +(refundAmt - dueReduce).toFixed(2));
  if (netPayout > 0) {
    inv.paidAmount = Math.max(0, +(Number(inv.paidAmount || 0) - netPayout).toFixed(2));
    if (mode === 'Credit Note') {
      const cnId = genDocId('CN-');
      st.creditNotes.unshift({
        id: cnId, date: todayStr(), dateISO: todayISO(),
        customerId: cust.id, customer: cust.name, invoice: inv.id,
        amount: netPayout, balance: netPayout, status: 'Open'
      });
      if (cust.id !== 'c0') {
        cust.credits = +(Number(cust.credits || 0) + netPayout).toFixed(2);
        dirtyHints.push(['customers', cust.id]);
      }
      dirtyHints.push(['creditNotes', cnId]);
    } else if (openSession()) {
      const ses = openSession();
      ses.cashRefunds = +(Number(ses.cashRefunds || 0) + netPayout).toFixed(2);
      ses.activities.unshift({
        time: new Date().toLocaleTimeString(),
        type: 'Cash Refund',
        reason: \`Return for \${inv.id}\`,
        amount: netPayout
      });
      dirtyHints.push(['sessions', ses.id]);
    }
  }

  const settlementLabel = netPayout <= 0
    ? 'Due Adjusted'
    : (dueReduce > 0 ? \`Due Adjusted (\${fmt(dueReduce)}) + \${mode} (\${fmt(netPayout)})\` : mode);

  const srId = genDocId('SR-');
  st.returns.unshift({
    id: srId, invId: inv.id, date: todayStr(), dateISO: todayISO(),
    customer: inv.customerName, mode: settlementLabel,
    amount: refundAmt, dueAdjusted: dueReduce, payout: netPayout,
    taxable: retTaxable, cgst: retCgst, sgst: retSgst, igst: retIgst, taxSum: retTax,
    items: retLines
  });
  dirtyHints.push(['returns', srId]);

  closeModal();
  render(dirtyHints);
  toast(\`Return \${srId}: Total \${fmt(refundAmt)}\${dueReduce > 0 ? \` (Due -\${fmt(dueReduce)}, Refund \${fmt(netPayout)})\` : ''}\`, 'ok');
}`,
  'pos-counter.js processSalesReturn'
);

// 3e. voidInvoice: block salesperson + reverse credits, loyaltyUsed, and loyaltyEarned
posJs = replaceBlock(
  posJs,
  `function voidInvoice(invId) {`,
  `  toast(\`Invoice \${inv.id} voided\`, 'warn');
}`,
  `function voidInvoice(invId) {
  if (typeof isSalespersonMode === 'function' && isSalespersonMode()) {
    return toast('Sales-only mode: only the Store Owner can void invoices', 'err');
  }
  const inv = st.invoices.find(i => i.id === invId);
  if (!inv || inv.status === 'Void') return;
  if (!confirm(\`Void invoice \${inv.id}? This restores stock and reverses dues, credits, and loyalty points.\`)) return;
  const dirtyHints = [['invoices', inv.id]];
  const s = inv.summary || {};

  inv.items.forEach(l => {
    const unreturned = Math.max(0, Number(l.qty || 0) - Number(l.returnedQty || 0));
    const it = getItem(l.itemId);
    if (it && unreturned > 0) {
      it.stock = +(it.stock + unreturned).toFixed(2);
      dirtyHints.push(['items', it.id]);
    }
  });

  const cust = getCust(inv.customerId);
  if (cust && cust.id !== 'c0') {
    if (Number(inv.balanceDue || 0) > 0) {
      cust.receivables = Math.max(0, +(Number(cust.receivables || 0) - Number(inv.balanceDue)).toFixed(2));
    }
    if (Number(s.creditUsed || 0) > 0) {
      cust.credits = +(Number(cust.credits || 0) + Number(s.creditUsed)).toFixed(2);
    }
    const loyUsed = Number(s.loyaltyUsed || 0);
    const loyEarned = inv.loyaltyEarned !== undefined
      ? Number(inv.loyaltyEarned || 0)
      : (st.store.loyaltyEarnPct > 0 && Number(inv.paidAmount || 0) > 0
          ? Math.floor(Number(inv.paidAmount) * (st.store.loyaltyEarnPct / 100))
          : 0);
    if (loyUsed > 0 || loyEarned > 0) {
      cust.loyalty = Math.max(0, +(Number(cust.loyalty || 0) + loyUsed - loyEarned).toFixed(2));
    }
    dirtyHints.push(['customers', cust.id]);
  }
  inv.balanceDue = 0;
  inv.paidAmount = 0;
  inv.status = 'Void';
  closeModal();
  render(dirtyHints);
  toast(\`Invoice \${inv.id} voided\`, 'warn');
}`,
  'pos-counter.js voidInvoice'
);

// 3f. openReceiptModal: add Place of Supply + HSN/SAC + hide Void button for Salesperson
posJs = replaceExact(
  posJs,
  `      <div class="r-row"><span>Customer: \${esc(inv.customerName)}</span><span>Status: \${inv.status}</span></div>
      \${inv.customerGstin?\`<div>Cust GSTIN: \${esc(inv.customerGstin)}</div>\`:''}
      <div class="r-hr"></div>
      \${inv.items.map(l => {
        const net = l.qty * l.rate * (1 - (l.discPct || 0) / 100);
        return \`<div style="margin-bottom:3px"><div class="r-row"><span>\${esc(l.name)}</span><span>\${fmt(net)}</span></div><div style="font-size:10.5px;color:#444">\${l.qty} \${esc(l.unit||'PCS')} x \${fmt(l.rate)}\${l.discPct>0?\` (-\${l.discPct}%)\`:''} • GST \${l.taxRate}%</div></div>\`;
      }).join('')}`,
  `      <div class="r-row"><span>Customer: \${esc(inv.customerName)}</span><span>Status: \${inv.status}</span></div>
      <div class="r-row"><span>Place of Supply: \${esc(formatPlaceOfSupply(inv.customerState || st.store.state))}</span><span>\${s.taxInclusive ? 'Tax Incl.' : 'Tax Excl.'}</span></div>
      \${inv.customerGstin?\`<div>Cust GSTIN: \${esc(inv.customerGstin)}</div>\`:''}
      <div class="r-hr"></div>
      \${inv.items.map(l => {
        const net = l.qty * l.rate * (1 - (l.discPct || 0) / 100);
        const hsn = l.hsn || getItem(l.itemId)?.hsn || '';
        return \`<div style="margin-bottom:3px"><div class="r-row"><span>\${esc(l.name)}</span><span>\${fmt(net)}</span></div><div style="font-size:10.5px;color:#444">\${hsn?\`HSN: \${esc(hsn)} • \`:''}\${l.qty} \${esc(l.unit||'PCS')} x \${fmt(l.rate)}\${l.discPct>0?\` (-\${l.discPct}%)\`:''} • GST \${l.taxRate}%</div></div>\`;
      }).join('')}`,
  'pos-counter.js receipt HSN & Place of Supply'
);

posJs = replaceExact(
  posJs,
  `\`<button class="btn-blue" onclick="printReceiptArea()">Print Invoice</button>\${inv.status!=='Void'?\`<button class="btn-red" onclick="voidInvoice('\${inv.id}')">Void Invoice</button>\`:''}<button class="btn-line" onclick="closeModal()">Done</button>\``,
  `\`<button class="btn-blue" onclick="printReceiptArea()">Print Invoice</button>\${inv.status!=='Void' && !isSalespersonMode() ? \`<button class="btn-red" onclick="voidInvoice('\${inv.id}')">Void Invoice</button>\` : ''}<button class="btn-line" onclick="closeModal()">Done</button>\``,
  'pos-counter.js hide Void for salesperson'
);

fs.writeFileSync('js/pos-counter.js', posJs, 'utf8');

/* ==================== 4. js/back-office.js ==================== */
let boJs = fs.readFileSync('js/back-office.js', 'utf8');

// 4a. submitCollectInvoiceDue: tag isDueCollection: true & add dateISO
boJs = replaceExact(
  boJs,
  `  inv.payments.push({ mode, amount: applied, ref: \`Due Collected (\${todayStr()})\` });`,
  `  inv.payments.push({ mode, amount: applied, ref: \`Due Collected (\${todayStr()})\`, isDueCollection: true, dateISO: todayISO() });`,
  'back-office.js submitCollectInvoiceDue tag'
);
boJs = replaceExact(
  boJs,
  `st.customerPayments.unshift({ id: payId, date: todayStr(), customerId: custId, customerName: inv.customerName, invId: inv.id, mode, amount: applied });`,
  `st.customerPayments.unshift({ id: payId, date: todayStr(), dateISO: todayISO(), customerId: custId, customerName: inv.customerName, invId: inv.id, mode, amount: applied });`,
  'back-office.js customerPayments dateISO'
);

// 4b. Dashboard: localISO instead of UTC toISOString + net tax after partial returns
boJs = replaceExact(
  boJs,
  `const sevenAgo = new Date(now.getTime() - 6 * 86400000).toISOString().slice(0, 10);`,
  `const sevenAgo = localISO(new Date(now.getTime() - 6 * 86400000));`,
  'back-office.js dashboard sevenAgo localISO'
);
boJs = replaceExact(
  boJs,
  `const totalTax = validInvs.reduce((s, i) => s + Number(i.summary?.taxSum || 0), 0);`,
  `const partialRetTax = periodReturns.filter(r => {
    const inv = st.invoices.find(x => x.id === r.invId);
    return inv && inv.status === 'Partially Returned';
  }).reduce((s, r) => s + Number(r.taxSum || 0), 0);
  const totalTax = Math.max(0, +(validInvs.reduce((s, i) => s + Number(i.summary?.taxSum || 0), 0) - partialRetTax).toFixed(2));`,
  'back-office.js dashboard partial return tax'
);
boJs = replaceExact(
  boJs,
  `const iso = dt.toISOString().slice(0, 10);`,
  `const iso = localISO(dt);`,
  'back-office.js dashboard 10-day localISO'
);

// 4c. sessionStats: fix double-subtraction on Returned bills & double-counting on Due Collected
boJs = replaceBlock(
  boJs,
  `function sessionStats(ses) {`,
  `  return { total: netSales, cash: +cash.toFixed(2), upi: +upi.toFixed(2), card: +card.toFixed(2), credit: +credit.toFixed(2), exp };
}`,
  `function sessionStats(ses) {
  const nonVoid = st.invoices.filter(i => i.sessionId === ses.id && i.status !== 'Void');
  let cash = 0, upi = 0, card = 0, credit = 0, grossSales = 0;
  nonVoid.forEach(i => {
    if (i.status !== 'Returned') {
      grossSales += Number(i.summary?.total || 0);
      if (i.status === 'Credit' || i.status === 'Partially Paid' || i.status === 'Partially Returned') {
        credit += Number(i.balanceDue || 0);
      }
    }
    // Include Returned invoices' original cash taken (refunds are subtracted via ses.cashRefunds)
    // Skip due collections (already counted in ses.cashIn)
    (i.payments || []).forEach(p => {
      if (p.mode === 'Credit Sale' || p.mode === 'Due Balance') return;
      if (p.isDueCollection || String(p.ref || '').startsWith('Due Collected')) return;
      if (p.mode === 'Cash') cash += Number(p.amount || 0);
      else if (String(p.mode || '').includes('UPI') || String(p.mode || '').includes('Paytm')) upi += Number(p.amount || 0);
      else card += Number(p.amount || 0);
    });
  });
  const partialRetInSes = st.returns
    .filter(r => {
      const inv = nonVoid.find(x => x.id === r.invId);
      return inv && inv.status === 'Partially Returned';
    })
    .reduce((sum, r) => sum + Number(r.amount || 0), 0);
  const netSales = Math.max(0, +(grossSales - partialRetInSes).toFixed(2));
  const exp = +(Number(ses.openingCounted || 0) + cash + Number(ses.cashIn || 0) - Number(ses.cashOut || 0) - Number(ses.cashRefunds || 0)).toFixed(2);
  return { total: netSales, cash: +cash.toFixed(2), upi: +upi.toFixed(2), card: +card.toFixed(2), credit: +credit.toFixed(2), exp };
}`,
  'back-office.js sessionStats'
);

// 4d. deleteItem: call markDeleted('items', id)
boJs = replaceExact(
  boJs,
  `function deleteItem(id) { if (!confirm('Delete this item permanently?')) return; st.items = st.items.filter(x => x.id !== id); render(); toast('Item deleted', 'warn'); }`,
  `function deleteItem(id) { if (!confirm('Delete this item permanently?')) return; st.items = st.items.filter(x => x.id !== id); markDeleted('items', id); render(); toast('Item deleted', 'warn'); }`,
  'back-office.js deleteItem markDeleted'
);

// 4e. previewItemImg: compress via canvas so localStorage doesn't overflow
boJs = replaceBlock(
  boJs,
  `function previewItemImg(input) {`,
  `  r.readAsDataURL(f);
}`,
  `function previewItemImg(input) {
  const f = input.files?.[0]; if (!f) return;
  const r = new FileReader();
  r.onload = () => {
    const img = new Image();
    img.onload = () => {
      const maxDim = 200;
      const scale = Math.min(1, maxDim / Math.max(img.width || 1, img.height || 1));
      const w = Math.max(1, Math.round(img.width * scale));
      const h = Math.max(1, Math.round(img.height * scale));
      const canvas = document.createElement('canvas');
      canvas.width = w; canvas.height = h;
      canvas.getContext('2d').drawImage(img, 0, 0, w, h);
      document.getElementById('im-img-data').value = canvas.toDataURL('image/jpeg', 0.72);
      toast('Image optimized & attached', 'ok');
    };
    img.onerror = () => {
      document.getElementById('im-img-data').value = r.result;
      toast('Image attached', 'ok');
    };
    img.src = r.result;
  };
  r.readAsDataURL(f);
}`,
  'back-office.js previewItemImg compress'
);

// 4f. openReceiveDueModal & recordCustomerDuePayment: settle invoices FIFO so dues can never be collected twice
boJs = replaceBlock(
  boJs,
  `function openReceiveDueModal(cid) {`,
  `  closeModal(); render(hints); toast(\`Recorded \${fmt(amt)} payment\`, 'ok');
}`,
  `function openReceiveDueModal(cid) {
  const c = getCust(cid);
  const unpaidInvs = st.invoices.filter(i => i.customerId === cid && Number(i.balanceDue || 0) > 0 && i.status !== 'Void');
  if (unpaidInvs.length === 1 && Math.abs(Number(c.receivables || 0) - Number(unpaidInvs[0].balanceDue || 0)) < 0.02) {
    openCollectInvoiceDueModal(unpaidInvs[0].id);
    return;
  }
  const invDueSum = unpaidInvs.reduce((s, i) => s + Number(i.balanceDue || 0), 0);
  const totalDue = Math.max(Number(c.receivables || 0), invDueSum);
  openModal(\`Receive Payment — \${c.name}\`, \`
    <div class="s-row"><span>Total Due Balance (\${unpaidInvs.length} open bill\${unpaidInvs.length === 1 ? '' : 's'})</span><b style="color:var(--red)">\${fmt(totalDue)}</b></div>
    <div class="fg-2">
      <div class="fg"><label>Amount Received (₹)</label><input id="rd-v" type="number" min="0.01" max="\${totalDue}" step="0.01" value="\${totalDue}"></div>
      <div class="fg"><label>Payment Mode</label><select id="rd-m"><option>Cash</option><option>UPI</option><option>Card</option><option>Bank Transfer</option></select></div>
    </div>
    <div style="font-size:11.5px;color:var(--muted)">Automatically settles the customer's oldest unpaid invoices first.</div>
  \`, \`<button class="btn-line" onclick="closeModal()">Cancel</button><button class="btn-green" onclick="recordCustomerDuePayment('\${cid}')">Record Payment</button>\`);
}

function recordCustomerDuePayment(cid) {
  const c = getCust(cid);
  const amt = Math.max(0, parseFloat(document.getElementById('rd-v').value) || 0);
  if (amt <= 0) return toast('Enter a positive amount', 'err');
  const mode = document.getElementById('rd-m').value;
  const hints = [['customers', cid]];

  // FIFO allocation across oldest unpaid invoices first
  const unpaid = st.invoices
    .filter(i => i.customerId === cid && Number(i.balanceDue || 0) > 0 && i.status !== 'Void')
    .slice()
    .reverse();

  let remaining = +amt.toFixed(2);
  const settledIds = [];
  unpaid.forEach(inv => {
    if (remaining <= 0.005) return;
    const applied = +Math.min(Number(inv.balanceDue || 0), remaining).toFixed(2);
    inv.paidAmount = +(Number(inv.paidAmount || 0) + applied).toFixed(2);
    inv.balanceDue = Math.max(0, +(Number(inv.balanceDue || 0) - applied).toFixed(2));
    inv.status = inv.balanceDue <= 0.01 ? 'Paid' : 'Partially Paid';
    inv.payments = inv.payments || [];
    inv.payments.push({ mode, amount: applied, ref: \`Due Collected (\${todayStr()})\`, isDueCollection: true, dateISO: todayISO() });
    hints.push(['invoices', inv.id]);
    settledIds.push(inv.id);
    remaining = +(remaining - applied).toFixed(2);
  });

  c.receivables = Math.max(0, +(Number(c.receivables || 0) - amt).toFixed(2));
  const payId = genDocId('CPAY-');
  st.customerPayments.unshift({
    id: payId, date: todayStr(), dateISO: todayISO(),
    customerId: cid, customerName: c.name,
    invId: settledIds.length ? settledIds.join(', ') : 'Account Due',
    mode, amount: amt
  });
  hints.push(['customerPayments', payId]);

  if (mode === 'Cash' && openSession()) {
    const ses = openSession();
    ses.cashIn = +(Number(ses.cashIn || 0) + amt).toFixed(2);
    ses.activities.unshift({ time: new Date().toLocaleTimeString(), type: 'Due Received', reason: \`\${c.name}\${settledIds.length ? ' (' + settledIds.join(', ') + ')' : ''}\`, amount: amt });
    hints.push(['sessions', ses.id]);
  }
  closeModal(); render(hints); toast(\`Recorded \${fmt(amt)} payment\`, 'ok');
}`,
  'back-office.js FIFO due collection'
);

// 4g. renderPaymentsPage: skip isDueCollection on inv.payments so due collections aren't listed twice
boJs = replaceExact(
  boJs,
  `    (i.payments || []).forEach((p, idx) => {
      if (p.mode === 'Credit Sale' || p.mode === 'Due Balance') return;`,
  `    (i.payments || []).forEach((p, idx) => {
      if (p.mode === 'Credit Sale' || p.mode === 'Due Balance') return;
      if (p.isDueCollection || String(p.ref || '').startsWith('Due Collected')) return;`,
  'back-office.js renderPaymentsPage dedup'
);

fs.writeFileSync('js/back-office.js', boJs, 'utf8');

/* ==================== 5. js/gst-ca-report.js ==================== */
let gstJs = fs.readFileSync('js/gst-ca-report.js', 'utf8');

gstJs = replaceBlock(
  gstJs,
  `  const salesRows = periodInvs.map(inv => {`,
  `      hsnMap[key].total += taxable + lineTax;
    });
  });`,
  `  function getInvBillDiscFactor(s) {
    let pct = Number(s.billDiscPct);
    if (!Number.isFinite(pct)) {
      const bd = Number(s.billDisc || 0), sub = Number(s.subTotal || 0);
      pct = (bd > 0 && (sub + bd) > 0) ? (bd / (sub + bd)) * 100 : 0;
    }
    return 1 - Math.min(100, Math.max(0, pct)) / 100;
  }

  function calcNetInvoiceForGst(inv) {
    const s = inv.summary || {};
    const isVoid = inv.status === 'Void';
    const isRet = inv.status === 'Returned';
    if (isVoid || isRet) {
      return { taxable: 0, cgst: 0, sgst: 0, igst: 0, taxSum: 0, roundOff: 0, total: 0 };
    }
    const hasPartialRet = (inv.items || []).some(l => Number(l.returnedQty || 0) > 0);
    if (!hasPartialRet) {
      return {
        taxable: Number(s.subTotal || 0),
        cgst: Number(s.cgst || 0),
        sgst: Number(s.sgst || 0),
        igst: Number(s.igst || 0),
        taxSum: Number(s.taxSum || 0),
        roundOff: Number(s.roundOff || 0),
        total: Number(s.total || 0)
      };
    }
    // Recompute net taxable, GST, and total from remaining unreturned quantities
    const interState = Boolean(s.interState);
    const taxIncl = Boolean(s.taxInclusive);
    const billDiscFactor = getInvBillDiscFactor(s);
    let netTaxable = 0, netTax = 0;
    (inv.items || []).forEach(l => {
      const netQty = Math.max(0, Number(l.qty || 0) - Number(l.returnedQty || 0));
      if (netQty <= 0) return;
      const rateTax = Math.max(0, Number(l.taxRate || 0));
      const discPct = Math.min(100, Math.max(0, Number(l.discPct || 0)));
      const lineNet = netQty * Number(l.rate || 0) * (1 - discPct / 100) * billDiscFactor;
      if (taxIncl) {
        const tx = lineNet / (1 + rateTax / 100);
        netTaxable += tx;
        netTax += (lineNet - tx);
      } else {
        netTaxable += lineNet;
        netTax += lineNet * (rateTax / 100);
      }
    });
    const taxable = +netTaxable.toFixed(2);
    const taxSum = +netTax.toFixed(2);
    const cgst = interState ? 0 : +(taxSum / 2).toFixed(2);
    const sgst = interState ? 0 : +(taxSum - cgst).toFixed(2);
    const igst = interState ? taxSum : 0;
    const total = +(taxable + taxSum).toFixed(2);
    return { taxable, cgst, sgst, igst, taxSum, roundOff: 0, total };
  }

  const salesRows = periodInvs.map(inv => {
    const gstin = String(inv.customerGstin || '').trim().toUpperCase();
    const isB2B = gstin.length >= 15;
    const net = calcNetInvoiceForGst(inv);

    if (inv.status !== 'Void' && inv.status !== 'Returned') {
      outTaxable += net.taxable;
      outCgst += net.cgst;
      outSgst += net.sgst;
      outIgst += net.igst;
      outTotal += net.total;
      if (isB2B) { b2bCount++; b2bTotal += net.total; }
      else { b2cCount++; b2cTotal += net.total; }
    }

    return [
      inv.id, parseAnyDateISO(inv.dateISO, inv.date) || inv.date,
      isB2B ? 'B2B' : 'B2C', inv.status, inv.customerName || 'Walk-in Customer',
      gstin, inv.customerState || st.store.state || '',
      net.taxable.toFixed(2), net.cgst.toFixed(2), net.sgst.toFixed(2), net.igst.toFixed(2),
      net.taxSum.toFixed(2), net.roundOff.toFixed(2), net.total.toFixed(2)
    ];
  });

  // 2. HSN-Wise Sales Summary (GSTR-1 Table 12)
  const hsnMap = {};
  validInvs.forEach(inv => {
    const s = inv.summary || {};
    const interState = Boolean(s.interState);
    const taxIncl = Boolean(s.taxInclusive);
    const billDiscFactor = getInvBillDiscFactor(s);

    (inv.items || []).forEach(l => {
      const netQty = Math.max(0, Number(l.qty || 0) - Number(l.returnedQty || 0));
      if (netQty <= 0) return;
      const itemObj = getItem(l.itemId);
      const hsn = String(l.hsn || itemObj?.hsn || 'NA').trim() || 'NA';
      const unit = String(l.unit || itemObj?.unit || 'PCS').trim() || 'PCS';
      const rateTax = Math.max(0, Number(l.taxRate || 0));
      const discPct = Math.min(100, Math.max(0, Number(l.discPct || 0)));
      const lineNet = netQty * Number(l.rate || 0) * (1 - discPct / 100) * billDiscFactor;

      let taxable, lineTax;
      if (taxIncl) {
        taxable = lineNet / (1 + rateTax / 100);
        lineTax = lineNet - taxable;
      } else {
        taxable = lineNet;
        lineTax = taxable * (rateTax / 100);
      }
      const cgst = interState ? 0 : lineTax / 2;
      const sgst = interState ? 0 : lineTax / 2;
      const igst = interState ? lineTax : 0;

      const key = \`\${hsn}|\${unit}|\${rateTax}\`;
      if (!hsnMap[key]) {
        hsnMap[key] = { hsn, desc: l.name, unit, taxRate: rateTax, qty: 0, taxable: 0, cgst: 0, sgst: 0, igst: 0, total: 0 };
      }
      hsnMap[key].qty += netQty;
      hsnMap[key].taxable += taxable;
      hsnMap[key].cgst += cgst;
      hsnMap[key].sgst += sgst;
      hsnMap[key].igst += igst;
      hsnMap[key].total += taxable + lineTax;
    });
  });`,
  'gst-ca-report.js partial returns & billDiscFactor'
);

fs.writeFileSync('js/gst-ca-report.js', gstJs, 'utf8');

/* ==================== 6. js/firebase-sync.js ==================== */
let fbJs = fs.readFileSync('js/firebase-sync.js', 'utf8');

// 6a. adjustStockAtomic: throw on failure so persistent queue keeps and retries it
fbJs = replaceBlock(
  fbJs,
  `  async adjustStockAtomic(uid, itemId, deltaQty) {`,
  `      console.warn('Atomic stock update fallback:', err?.message || err);
    }
  },`,
  `  async adjustStockAtomic(uid, itemId, deltaQty) {
    if (!uid || !itemId || !deltaQty || String(uid).startsWith('google_')) return;
    if (!navigator.onLine) throw new Error('Offline — stock update queued');
    const ref = doc(db, "stores", uid, "items", String(itemId));
    const cid = typeof CLIENT_ID !== 'undefined' ? CLIENT_ID : 'pos';
    try {
      await updateDoc(ref, {
        stock: increment(Number(deltaQty)),
        _updatedAt: Date.now(),
        _clientId: cid
      });
    } catch (err) {
      const localItem = typeof getItem === 'function' ? getItem(itemId) : null;
      if (localItem && (err?.code === 'not-found' || String(err?.message || '').includes('No document'))) {
        const clean = JSON.parse(JSON.stringify(localItem));
        if (typeof clean.img === 'string' && clean.img.length > 250000) delete clean.img;
        clean._updatedAt = Date.now();
        clean._clientId = cid;
        await setDoc(ref, clean, { merge: true });
        return;
      }
      throw err;
    }
  },`,
  'firebase-sync.js adjustStockAtomic throw on failure'
);

// 6b. syncRecords: fix { colName, id } deletes + report real successes vs failures
fbJs = replaceBlock(
  fbJs,
  `  async syncRecords(uid, stateObj, dirtySet, deletedList = [], clientId = 'pos') {`,
  `    if (writes.length) await Promise.allSettled(writes);
  },`,
  `  async syncRecords(uid, stateObj, dirtySet, deletedList = [], clientId = 'pos') {
    const tasks = [];
    const pushAll = dirtySet.size === 0 && (!deletedList || deletedList.length === 0);
    const spOnly = typeof isSalespersonMode === 'function' && isSalespersonMode();
    const succeededDirty = [];
    const failedDirty = [];
    const succeededDeletes = [];
    const failedDeletes = [];

    if (!spOnly && (pushAll || dirtySet.has('settings:main'))) {
      const safeStore = Object.assign({}, stateObj.store);
      delete safeStore.gstApiKey;
      tasks.push({
        type: 'dirty',
        key: 'settings:main',
        promise: setDoc(doc(db, "stores", uid, "meta", "settings"), {
          store: safeStore,
          priceLists: stateObj.priceLists,
          compositeItems: stateObj.compositeItems,
          _clientId: clientId,
          _updatedAt: Date.now()
        }, { merge: true })
      });
    }

    const allowedCols = spOnly ? STAFF_WRITE_COLLECTIONS : SYNCED_COLLECTIONS;
    const seenKeys = new Set(['settings:main']);
    allowedCols.forEach(colName => {
      const arr = stateObj[colName] || [];
      arr.forEach(rec => {
        if (!rec || !rec.id || (colName === 'customers' && rec.id === 'c0')) return;
        const key = \`\${colName}:\${rec.id}\`;
        if (pushAll || dirtySet.has(key)) {
          seenKeys.add(key);
          rec._updatedAt = Date.now();
          rec._clientId = clientId;
          const cleanRec = JSON.parse(JSON.stringify(rec));
          if (typeof cleanRec.img === 'string' && cleanRec.img.length > 250000) delete cleanRec.img;
          tasks.push({
            type: 'dirty',
            key,
            promise: setDoc(doc(db, "stores", uid, colName, String(rec.id)), cleanRec, { merge: true })
          });
        }
      });
    });

    // Clear stale dirty keys whose records no longer exist locally (not blocked by staff permissions)
    dirtySet.forEach(key => {
      if (seenKeys.has(key)) return;
      const colName = String(key).split(':')[0];
      if (!spOnly || STAFF_WRITE_COLLECTIONS.includes(colName)) {
        succeededDirty.push(key);
      }
    });

    if (!spOnly && Array.isArray(deletedList) && deletedList.length) {
      deletedList.forEach(entry => {
        const colName = Array.isArray(entry) ? entry[0] : entry?.colName;
        const recId = Array.isArray(entry) ? entry[1] : entry?.id;
        if (colName && recId && SYNCED_COLLECTIONS.includes(colName)) {
          tasks.push({
            type: 'delete',
            colName,
            id: String(recId),
            promise: deleteDoc(doc(db, "stores", uid, colName, String(recId)))
          });
        }
      });
    }

    if (tasks.length) {
      const settled = await Promise.allSettled(tasks.map(t => t.promise));
      settled.forEach((res, idx) => {
        const t = tasks[idx];
        if (res.status === 'fulfilled') {
          if (t.type === 'dirty') succeededDirty.push(t.key);
          else succeededDeletes.push({ colName: t.colName, id: t.id });
        } else {
          console.warn(\`Sync failed (\${t.type} \${t.key || (t.colName + '/' + t.id)}):\`, res.reason?.message || res.reason);
          if (t.type === 'dirty') failedDirty.push(t.key);
          else failedDeletes.push({ colName: t.colName, id: t.id });
        }
      });
    }

    return { succeededDirty, failedDirty, succeededDeletes, failedDeletes };
  },`,
  'firebase-sync.js syncRecords real error tracking & object deletes'
);

// 6c. mergeRemoteRecords: ignore records queued in deletedRecords + use safeWriteLocal
fbJs = replaceExact(
  fbJs,
  `try { localStorage.setItem(localKey(uid), JSON.stringify(st)); } catch (_) {}`,
  `if (typeof safeWriteLocal === 'function') safeWriteLocal(uid, st);
      else { try { localStorage.setItem(localKey(uid), JSON.stringify(st)); } catch (_) {} }`,
  'firebase-sync.js safeWriteLocal in subscribeStoreForUid'
);

fbJs = replaceExact(
  fbJs,
  `  remoteDocs.forEach(rDoc => {
    if (!rDoc || !rDoc.id || rDoc._clientId === CLIENT_ID) return;`,
  `  remoteDocs.forEach(rDoc => {
    if (!rDoc || !rDoc.id || rDoc._clientId === CLIENT_ID) return;
    if (Array.isArray(deletedRecords) && deletedRecords.some(d => d.colName === colName && d.id === String(rDoc.id))) return;`,
  'firebase-sync.js skip deletedRecords in mergeRemoteRecords'
);

fbJs = fbJs.replaceAll(
  `if (dirtyRecords.size > 0) flushDirtyToCloud();`,
  `if (typeof hasPendingSync === 'function' ? hasPendingSync() : dirtyRecords.size > 0) flushDirtyToCloud();`
);

fs.writeFileSync('js/firebase-sync.js', fbJs, 'utf8');

/* ==================== 7. owner-mobile.html ==================== */
let mob = fs.readFileSync('owner-mobile.html', 'utf8');

mob = replaceExact(
  mob,
  `const invTotal = (inv) => {
  const s = invSummary(inv);
  if (s.total !== undefined && s.total !== null) return num(s.total);
  if (inv?.total !== undefined && inv?.total !== null) return num(inv.total);
  if (inv?.grandTotal !== undefined && inv?.grandTotal !== null) return num(inv.grandTotal);
  return Math.max(0, num(inv?.paidAmount) + num(inv?.balanceDue));
};`,
  `const GST_STATE_CODES = {
  'jammukashmir':'01','himachalpradesh':'02','punjab':'03','chandigarh':'04','uttarakhand':'05','haryana':'06',
  'delhi':'07','rajasthan':'08','uttarpradesh':'09','bihar':'10','sikkim':'11','arunachalpradesh':'12',
  'nagaland':'13','manipur':'14','mizoram':'15','tripura':'16','meghalaya':'17','assam':'18','westbengal':'19',
  'jharkhand':'20','odisha':'21','chhattisgarh':'22','madhyapradesh':'23','gujarat':'24','maharashtra':'27',
  'karnataka':'29','goa':'30','lakshadweep':'31','kerala':'32','tamilnadu':'33','puducherry':'34',
  'andamannicobar':'35','telangana':'36','andhrapradesh':'37','ladakh':'38'
};
const fmtPos = (stName) => {
  const s = String(stName || data.store?.state || '').trim();
  if (!s) return '-';
  const code = GST_STATE_CODES[s.toLowerCase().replace(/[^a-z]/g, '')] || '';
  return code ? \`\${s} (\${code})\` : s;
};
const invNetCalc = (inv) => {
  const s = invSummary(inv);
  const items = Array.isArray(inv?.items) ? inv.items : [];
  const hasPartial = items.some(l => num(l.returnedQty) > 0);
  if (!hasPartial) {
    const total = s.total !== undefined && s.total !== null ? num(s.total)
      : inv?.total !== undefined && inv?.total !== null ? num(inv.total)
      : inv?.grandTotal !== undefined && inv?.grandTotal !== null ? num(inv.grandTotal)
      : Math.max(0, num(inv?.paidAmount) + num(inv?.balanceDue));
    const tax = s.taxSum !== undefined && s.taxSum !== null ? num(s.taxSum)
      : (s.cgst !== undefined || s.sgst !== undefined || s.igst !== undefined) ? num(s.cgst) + num(s.sgst) + num(s.igst)
      : num(inv?.tax ?? inv?.taxSum ?? 0);
    const sub = s.subTotal !== undefined && s.subTotal !== null ? num(s.subTotal) : Math.max(0, total - tax);
    const cgst = s.cgst !== undefined ? num(s.cgst) : (s.interState ? 0 : tax / 2);
    const sgst = s.sgst !== undefined ? num(s.sgst) : (s.interState ? 0 : tax / 2);
    const igst = s.igst !== undefined ? num(s.igst) : (s.interState ? tax : 0);
    return { total, tax, sub, cgst, sgst, igst };
  }
  const taxIncl = Boolean(s.taxInclusive), inter = Boolean(s.interState);
  let bdPct = Number(s.billDiscPct);
  if (!Number.isFinite(bdPct)) {
    const bd = num(s.billDisc), sb = num(s.subTotal);
    bdPct = (bd > 0 && (sb + bd) > 0) ? (bd / (sb + bd)) * 100 : 0;
  }
  const f = 1 - Math.min(100, Math.max(0, bdPct)) / 100;
  let sub = 0, tax = 0;
  items.forEach(l => {
    const nq = Math.max(0, num(l.qty) - num(l.returnedQty));
    if (nq <= 0) return;
    const tr = Math.max(0, num(l.taxRate)), dp = Math.min(100, Math.max(0, num(l.discPct)));
    const ln = nq * num(l.rate) * (1 - dp / 100) * f;
    if (taxIncl) { const tx = ln / (1 + tr / 100); sub += tx; tax += (ln - tx); }
    else { sub += ln; tax += ln * (tr / 100); }
  });
  sub = +sub.toFixed(2); tax = +tax.toFixed(2);
  const cgst = inter ? 0 : +(tax / 2).toFixed(2);
  const sgst = inter ? 0 : +(tax - cgst).toFixed(2);
  const igst = inter ? tax : 0;
  return { total: +(sub + tax).toFixed(2), tax, sub, cgst, sgst, igst };
};
const invTotal = (inv) => invNetCalc(inv).total;`,
  'owner-mobile.html invNetCalc & Place of Supply'
);

mob = replaceExact(
  mob,
  `const invTax = (inv) => {
  const s = invSummary(inv);
  if (s.taxSum !== undefined && s.taxSum !== null) return num(s.taxSum);
  if (s.cgst !== undefined || s.sgst !== undefined || s.igst !== undefined) return num(s.cgst) + num(s.sgst) + num(s.igst);
  return num(inv?.tax ?? inv?.taxSum ?? 0);
};
const invSubTotal = (inv) => {
  const s = invSummary(inv);
  if (s.subTotal !== undefined && s.subTotal !== null) return num(s.subTotal);
  if (inv?.subTotal !== undefined && inv?.subTotal !== null) return num(inv.subTotal);
  return Math.max(0, invTotal(inv) - invTax(inv));
};`,
  `const invTax = (inv) => invNetCalc(inv).tax;
const invSubTotal = (inv) => invNetCalc(inv).sub;`,
  'owner-mobile.html invTax/invSubTotal'
);

mob = replaceExact(
  mob,
  `      inv.payments.forEach(p => {
        const bucket = classifyPayment(p.mode || p.method);`,
  `      inv.payments.forEach(p => {
        if (p.isDueCollection || String(p.ref || '').startsWith('Due Collected')) return;
        const bucket = classifyPayment(p.mode || p.method);`,
  'owner-mobile.html skip isDueCollection'
);

mob = replaceExact(
  mob,
  `    <div><b>Customer:</b> \${esc(cn)} \${cp ? '(' + esc(cp) + ')' : ''}\${inv.customerGstin ? ' · GSTIN: ' + esc(inv.customerGstin) : ''}</div>
    <table><thead><tr><th>Item</th><th class="r">Qty</th><th class="r">Rate</th><th class="r">GST %</th><th class="r">Amount</th></tr></thead>
    <tbody>\${items.map(l => \`<tr><td>\${esc(l.name)}</td><td class="r">\${num(l.qty)}</td><td class="r">\${num(l.rate).toFixed(2)}</td><td class="r">\${num(l.taxRate)}%</td><td class="r">\${calcLineGross(l, taxIncl).toFixed(2)}</td></tr>\`).join('')}</tbody></table>`,
  `    <div><b>Customer:</b> \${esc(cn)} \${cp ? '(' + esc(cp) + ')' : ''}\${inv.customerGstin ? ' · GSTIN: ' + esc(inv.customerGstin) : ''}</div>
    <div><b>Place of Supply:</b> \${esc(fmtPos(inv.customerState || data.store?.state))}</div>
    <table><thead><tr><th>Item</th><th>HSN</th><th class="r">Qty</th><th class="r">Rate</th><th class="r">GST %</th><th class="r">Amount</th></tr></thead>
    <tbody>\${items.map(l => \`<tr><td>\${esc(l.name)}</td><td>\${esc(l.hsn || '-')}</td><td class="r">\${num(l.qty)}</td><td class="r">\${num(l.rate).toFixed(2)}</td><td class="r">\${num(l.taxRate)}%</td><td class="r">\${calcLineGross(l, taxIncl).toFixed(2)}</td></tr>\`).join('')}</tbody></table>`,
  'owner-mobile.html print HSN & Place of Supply'
);

mob = replaceExact(
  mob,
  `  mInv.forEach(i => {
    const s = invSummary(i);
    const tax = invTax(i);
    salesTaxable += invSubTotal(i);
    salesGross += invTotal(i);
    if (s.cgst !== undefined || s.sgst !== undefined || s.igst !== undefined) {
      outCgst += num(s.cgst); outSgst += num(s.sgst); outIgst += num(s.igst);
    } else if (s.interState) {
      outIgst += tax;
    } else {
      outCgst += tax / 2; outSgst += tax / 2;
    }
    if (String(i.customerGstin || '').trim().length >= 15) b2bCount++; else b2cCount++;
  });`,
  `  mInv.forEach(i => {
    const n = invNetCalc(i);
    salesTaxable += n.sub;
    salesGross += n.total;
    outCgst += n.cgst;
    outSgst += n.sgst;
    outIgst += n.igst;
    if (String(i.customerGstin || '').trim().length >= 15) b2bCount++; else b2cCount++;
  });`,
  'owner-mobile.html reports net GST'
);

mob = mob.replace(/<span>v1\.0\.\d+<\/span>/, '<span>v1.0.5</span>');
fs.writeFileSync('owner-mobile.html', mob, 'utf8');

/* ==================== 8. package.json -> 1.0.5 ==================== */
const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'));
pkg.version = '1.0.5';
fs.writeFileSync('package.json', JSON.stringify(pkg, null, 2) + '\n', 'utf8');

console.log('✓ All 16 fixes applied across 8 files cleanly.');
