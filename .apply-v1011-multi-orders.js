const fs = require('fs');

function findJsFunctionSpan(src, fnName) {
  const marker = `function ${fnName}(`;
  const start = src.indexOf(marker);
  if (start === -1) return null;
  let i = src.indexOf('(', start);
  let pDepth = 0;
  while (i < src.length) {
    const ch = src[i];
    if (ch === "'" || ch === '"' || ch === '`') {
      const q = ch;
      i++;
      while (i < src.length) {
        if (src[i] === '\\') { i += 2; continue; }
        if (src[i] === q) break;
        i++;
      }
    } else if (ch === '(') pDepth++;
    else if (ch === ')') {
      pDepth--;
      if (pDepth === 0) break;
    }
    i++;
  }
  const braceStart = src.indexOf('{', i);
  if (braceStart === -1) return null;
  let depth = 0;
  let j = braceStart;
  while (j < src.length) {
    const ch = src[j];
    if (ch === "'" || ch === '"' || ch === '`') {
      const q = ch;
      j++;
      while (j < src.length) {
        if (src[j] === '\\') { j += 2; continue; }
        if (src[j] === q) break;
        j++;
      }
    } else if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return [start, j + 1];
    }
    j++;
  }
  return null;
}

function replaceOrAppendFunction(src, fnName, newFnCode) {
  const span = findJsFunctionSpan(src, fnName);
  if (span) {
    return src.slice(0, span[0]) + newFnCode + src.slice(span[1]);
  }
  return src + '\n\n' + newFnCode + '\n';
}

/* ==================== 1. js/back-office.js (Multi-Item Purchase Orders & Sales Orders) ==================== */
let boJs = fs.readFileSync('js/back-office.js', 'utf8');

const multiOrderEngine = `
let _orderDraft = null;

function widenOrderModal(wide) {
  const box = document.querySelector('#modal-bg .modal');
  if (!box) return;
  if (wide) {
    box.style.maxWidth = '820px';
    box.style.width = '95vw';
  } else {
    box.style.maxWidth = '';
    box.style.width = '';
  }
}

function calcOrderDraftTotals(lines) {
  let subTotal = 0, taxSum = 0, totalQty = 0;
  const clean = [];
  (lines || []).forEach(l => {
    const qty = Math.max(0, +(parseFloat(l.qty) || 0).toFixed(3));
    const rate = Math.max(0, +(parseFloat(l.rate) || 0).toFixed(2));
    const taxRate = Math.min(100, Math.max(0, +(parseFloat(l.taxRate) || 0).toFixed(2)));
    const lineSub = +(qty * rate).toFixed(2);
    const lineTax = +(lineSub * (taxRate / 100)).toFixed(2);
    const lineTotal = +(lineSub + lineTax).toFixed(2);
    subTotal += lineSub;
    taxSum += lineTax;
    totalQty += qty;
    clean.push({
      itemId: l.itemId,
      name: l.name,
      hsn: l.hsn || '',
      unit: l.unit || 'PCS',
      qty,
      rate,
      taxRate,
      lineSub,
      lineTax,
      lineTotal
    });
  });
  subTotal = +subTotal.toFixed(2);
  taxSum = +taxSum.toFixed(2);
  const total = +(subTotal + taxSum).toFixed(2);
  return { items: clean, subTotal, tax: taxSum, total, totalQty: +totalQty.toFixed(3) };
}

function renderOrderPickerOptions() {
  if (!_orderDraft) return;
  const sel = document.getElementById('ord-item-pick');
  if (!sel) return;
  const q = (document.getElementById('ord-item-search')?.value || '').trim().toLowerCase();
  const isPo = _orderDraft.kind === 'po';
  const active = (st.items || []).filter(i => i && !i.deleted && i.status !== 'Inactive');
  const filtered = q
    ? active.filter(i =>
        String(i.name || '').toLowerCase().includes(q) ||
        String(i.sku || '').toLowerCase().includes(q) ||
        String(i.barcode || '').toLowerCase().includes(q)
      )
    : active;
  if (!filtered.length) {
    sel.innerHTML = '<option value="">No matching items</option>';
    return;
  }
  sel.innerHTML = filtered.slice(0, 200).map(i => {
    const rate = isPo ? Number(i.purchaseRate || 0) : Number(i.sellingRate || 0);
    const skuTag = i.sku ? \` [\${esc(i.sku)}]\` : '';
    return \`<option value="\${esc(i.id)}">\${esc(i.name)}\${skuTag} — Stock: \${i.stock} \${esc(i.unit || 'PCS')} — \${isPo ? 'Buy' : 'Sell'} \${fmt(rate)}</option>\`;
  }).join('');
}

function handleOrderSearchKey(ev) {
  if (ev.key === 'Enter') {
    ev.preventDefault();
    addSelectedItemToOrderDraft();
  }
}

function addItemToOrderDraft(itemId, customQty = 1) {
  if (!_orderDraft) return false;
  const it = getItem(itemId);
  if (!it) return false;
  const isPo = _orderDraft.kind === 'po';
  const addQty = Math.max(0.01, +(parseFloat(customQty) || 1).toFixed(3));
  const existing = _orderDraft.lines.find(l => l.itemId === it.id);
  if (existing) {
    existing.qty = +(Number(existing.qty || 0) + addQty).toFixed(3);
  } else {
    _orderDraft.lines.push({
      itemId: it.id,
      name: it.name,
      hsn: it.hsn || '',
      unit: it.unit || 'PCS',
      qty: addQty,
      rate: isPo ? Number(it.purchaseRate || 0) : Number(it.sellingRate || 0),
      taxRate: Number(it.taxRate || 0)
    });
  }
  renderOrderDraftLines();
  return true;
}

function addSelectedItemToOrderDraft() {
  const itemId = document.getElementById('ord-item-pick')?.value;
  if (!itemId) return toast('Select an item first', 'err');
  if (addItemToOrderDraft(itemId, 1)) {
    const searchEl = document.getElementById('ord-item-search');
    if (searchEl && searchEl.value) {
      searchEl.value = '';
      renderOrderPickerOptions();
    }
  }
}

function addAllLowStockToPoDraft() {
  if (!_orderDraft || _orderDraft.kind !== 'po') return;
  const lowItems = (st.items || []).filter(i => i && !i.deleted && i.status !== 'Inactive' && Number(i.stock || 0) <= Number(i.reorder || 0));
  if (!lowItems.length) return toast('No low-stock items found right now', 'warn');
  let addedCount = 0;
  lowItems.forEach(it => {
    if (_orderDraft.lines.some(l => l.itemId === it.id)) return;
    const target = Math.max(1, Number(it.reorder || 5) * 2);
    const need = Math.max(1, +(target - Math.max(0, Number(it.stock || 0))).toFixed(2));
    _orderDraft.lines.push({
      itemId: it.id,
      name: it.name,
      hsn: it.hsn || '',
      unit: it.unit || 'PCS',
      qty: need,
      rate: Number(it.purchaseRate || 0),
      taxRate: Number(it.taxRate || 0)
    });
    addedCount++;
  });
  renderOrderDraftLines();
  toast(addedCount ? \`Added \${addedCount} low-stock item(s) to Purchase Order\` : 'All low-stock items are already in the list', 'ok');
}

function updateOrderDraftLine(idx, field, val) {
  if (!_orderDraft || !_orderDraft.lines[idx]) return;
  const line = _orderDraft.lines[idx];
  const num = parseFloat(val);
  if (field === 'qty') line.qty = Number.isFinite(num) ? Math.max(0, num) : 0;
  else if (field === 'rate') line.rate = Number.isFinite(num) ? Math.max(0, num) : 0;
  else if (field === 'taxRate') line.taxRate = Number.isFinite(num) ? Math.min(100, Math.max(0, num)) : 0;

  const calc = calcOrderDraftTotals(_orderDraft.lines);
  const rowTotEl = document.getElementById(\`ord-ltot-\${idx}\`);
  if (rowTotEl && calc.items[idx]) rowTotEl.textContent = fmt(calc.items[idx].lineTotal);
  updateOrderDraftSummary(calc);
}

function removeOrderDraftLine(idx) {
  if (!_orderDraft) return;
  _orderDraft.lines.splice(idx, 1);
  renderOrderDraftLines();
}

function updateOrderDraftSummary(calc = null) {
  const sumEl = document.getElementById('ord-draft-summary');
  if (!sumEl || !_orderDraft) return;
  const c = calc || calcOrderDraftTotals(_orderDraft.lines);
  sumEl.innerHTML = \`
    <span>Items: <b>\${_orderDraft.lines.length}</b></span>
    <span>Total Qty: <b>\${c.totalQty}</b></span>
    <span>Taxable: <b>\${fmt(c.subTotal)}</b></span>
    <span>GST: <b>\${fmt(c.tax)}</b></span>
    <span style="color:var(--blue);font-size:13.5px">Grand Total: <b>\${fmt(c.total)}</b></span>
  \`;
}

function renderOrderDraftLines() {
  const tbody = document.getElementById('ord-lines-body');
  if (!tbody || !_orderDraft) return;
  const isPo = _orderDraft.kind === 'po';
  if (!_orderDraft.lines.length) {
    tbody.innerHTML = \`<tr><td colspan="7" style="text-align:center;color:var(--muted);padding:16px">No items added yet. Search or pick an item above and click <b>+ Add Item</b>.</td></tr>\`;
    updateOrderDraftSummary();
    return;
  }
  const calc = calcOrderDraftTotals(_orderDraft.lines);
  tbody.innerHTML = _orderDraft.lines.map((l, idx) => {
    const it = getItem(l.itemId);
    const stkInfo = it ? \`Stock: \${it.stock} \${esc(it.unit || 'PCS')}\` : '';
    const hsnInfo = l.hsn ? \`HSN \${esc(l.hsn)}\` : '';
    const meta = [hsnInfo, stkInfo].filter(Boolean).join(' · ');
    const lineTot = calc.items[idx]?.lineTotal || 0;
    return \`
      <tr>
        <td style="color:var(--muted);font-size:11.5px">\${idx + 1}</td>
        <td>
          <div style="font-weight:600;font-size:12.5px">\${esc(l.name)}</div>
          \${meta ? \`<div style="font-size:11px;color:var(--muted)">\${meta}</div>\` : ''}
        </td>
        <td><input type="number" min="0.01" step="any" value="\${l.qty}" style="width:68px;padding:4px 6px" oninput="updateOrderDraftLine(\${idx},'qty',this.value)"></td>
        <td><input type="number" min="0" step="any" value="\${l.rate}" style="width:82px;padding:4px 6px" title="\${isPo ? 'Purchase Rate' : 'Selling Rate'}" oninput="updateOrderDraftLine(\${idx},'rate',this.value)"></td>
        <td><input type="number" min="0" max="100" step="any" value="\${l.taxRate}" style="width:58px;padding:4px 6px" oninput="updateOrderDraftLine(\${idx},'taxRate',this.value)"></td>
        <td id="ord-ltot-\${idx}" style="font-weight:600;white-space:nowrap">\${fmt(lineTot)}</td>
        <td><button type="button" class="btn-red" style="padding:2px 7px;font-size:12px" title="Remove line" onclick="removeOrderDraftLine(\${idx})">&times;</button></td>
      </tr>
    \`;
  }).join('');
  updateOrderDraftSummary(calc);
}

function buildMultiOrderModalBody(kind, partyLabel, partySelectId, partyOptionsHtml, dateId, dateVal, noteVal) {
  const isPo = kind === 'po';
  return \`
    <div class="fg-2">
      <div class="fg"><label>\${partyLabel}</label><select id="\${partySelectId}">\${partyOptionsHtml}</select></div>
      <div class="fg"><label>\${isPo ? 'Expected Delivery Date' : 'Delivery Date'}</label><input id="\${dateId}" type="date" value="\${esc(dateVal)}"></div>
    </div>
    <div class="fg" style="margin-top:6px">
      <label>Add Items (Search by Name, SKU, or Barcode)</label>
      <div style="display:flex;gap:6px;flex-wrap:wrap">
        <input id="ord-item-search" placeholder="Type item name / SKU..." style="width:185px;flex:0 1 185px" oninput="renderOrderPickerOptions()" onkeydown="handleOrderSearchKey(event)">
        <select id="ord-item-pick" style="flex:1;min-width:200px"></select>
        <button type="button" class="btn-blue" style="padding:6px 12px;white-space:nowrap" onclick="addSelectedItemToOrderDraft()">+ Add Item</button>
        \${isPo ? \`<button type="button" class="btn-line" style="padding:6px 10px;white-space:nowrap" title="Add all items at or below reorder level" onclick="addAllLowStockToPoDraft()">&#9889; Add Low Stock</button>\` : ''}
      </div>
    </div>
    <div style="max-height:250px;overflow-y:auto;border:1px solid var(--border);border-radius:6px;margin-top:8px">
      <table class="tbl" style="margin:0">
        <thead>
          <tr>
            <th style="width:28px">#</th>
            <th>Item</th>
            <th style="width:76px">Qty</th>
            <th style="width:90px">\${isPo ? 'Buy Rate' : 'Sell Rate'}</th>
            <th style="width:66px">GST %</th>
            <th style="width:92px">Amount</th>
            <th style="width:36px"></th>
          </tr>
        </thead>
        <tbody id="ord-lines-body"></tbody>
      </table>
    </div>
    <div id="ord-draft-summary" style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;background:var(--bg-sub);border:1px solid var(--border);border-radius:6px;padding:8px 12px;margin-top:8px;font-size:12.5px"></div>
    <div class="fg" style="margin-top:8px">
      <label>Order Notes (Optional)</label>
      <input id="ord-note" value="\${esc(noteVal || '')}" placeholder="\${isPo ? 'e.g. Urgent morning delivery, transport details' : 'e.g. Site delivery address, plumber ref'}">
    </div>
  \`;
}
`;

// Inject multiOrderEngine right before renderSalesOrders or openNewSalesOrderModal
const anchorSo = boJs.indexOf('function renderSalesOrders(') !== -1
  ? 'function renderSalesOrders('
  : 'function openNewSalesOrderModal(';
if (!boJs.includes(anchorSo)) throw new Error('Anchor not found in back-office.js for orders');
boJs = boJs.replace(anchorSo, multiOrderEngine + '\n' + anchorSo);

// Replace openNewSalesOrderModal + add saveSalesOrder
const newSalesOrderFns = `function openNewSalesOrderModal(editSoId = null) {
  if (!st.items.length) return toast('Add items first', 'err');
  const existing = editSoId ? (st.salesOrders || []).find(x => x.id === editSoId) : null;
  const custList = (st.customers || []).filter(c => !c.deleted);
  const custOpts = custList.map(c => \`<option value="\${esc(c.id)}" \${existing && existing.customerId === c.id ? 'selected' : ''}>\${esc(c.name)}\${c.phone ? ' (' + esc(c.phone) + ')' : ''}</option>\`).join('');
  const defaultDate = existing?.deliveryDate || new Date(Date.now() + 86400000).toISOString().slice(0, 10);

  _orderDraft = {
    kind: 'so',
    editId: existing ? existing.id : null,
    lines: existing && Array.isArray(existing.items)
      ? existing.items.map(l => ({
          itemId: l.itemId, name: l.name, hsn: l.hsn || '', unit: l.unit || 'PCS',
          qty: Number(l.qty || 1), rate: Number(l.rate || 0), taxRate: Number(l.taxRate || 0)
        }))
      : []
  };

  openModal(
    existing ? \`Edit Sales Order (\${existing.id})\` : 'New Sales Order (Multi-Item)',
    buildMultiOrderModalBody('so', 'Customer', 'so-c', custOpts, 'so-d', defaultDate, existing?.notes || ''),
    \`<button type="button" class="btn-line" onclick="widenOrderModal(false);closeModal()">Cancel</button><button type="button" class="btn-blue" onclick="saveSalesOrder()">\${existing ? 'Update Sales Order' : 'Save Sales Order'}</button>\`
  );
  widenOrderModal(true);
  renderOrderPickerOptions();
  renderOrderDraftLines();
}

function saveSalesOrder() {
  if (!_orderDraft || _orderDraft.kind !== 'so') return;
  const customerId = document.getElementById('so-c')?.value;
  const cust = getCust(customerId);
  if (!cust) return toast('Select a customer', 'err');
  if (!_orderDraft.lines.length) return toast('Add at least one item to the Sales Order', 'err');

  for (const l of _orderDraft.lines) {
    if (!(parseFloat(l.qty) > 0)) return toast(\`Enter valid quantity greater than 0 for "\${l.name}"\`, 'err');
    if (parseFloat(l.rate) < 0) return toast(\`Rate cannot be negative for "\${l.name}"\`, 'err');
  }

  const calc = calcOrderDraftTotals(_orderDraft.lines);
  const deliveryDate = document.getElementById('so-d')?.value || todayISO();
  const notes = (document.getElementById('ord-note')?.value || '').trim();
  const itemsPayload = calc.items.map(l => ({
    itemId: l.itemId, name: l.name, hsn: l.hsn, unit: l.unit,
    qty: l.qty, rate: l.rate, taxRate: l.taxRate
  }));

  let id = _orderDraft.editId;
  if (id) {
    const so = (st.salesOrders || []).find(x => x.id === id);
    if (!so) return toast('Sales Order not found', 'err');
    so.customerId = customerId;
    so.customer = cust.name;
    so.deliveryDate = deliveryDate;
    so.notes = notes;
    so.items = itemsPayload;
    so.subTotal = calc.subTotal;
    so.tax = calc.tax;
    so.total = calc.total;
  } else {
    id = genDocId('SO-');
    st.salesOrders.unshift({
      id, date: todayStr(), dateISO: todayISO(),
      customerId, customer: cust.name, deliveryDate, notes,
      status: 'Confirmed', items: itemsPayload,
      subTotal: calc.subTotal, tax: calc.tax, total: calc.total
    });
  }

  _orderDraft = null;
  widenOrderModal(false);
  closeModal();
  render([['salesOrders', id]]);
  toast(\`Sales Order \${id} saved (\${itemsPayload.length} item\${itemsPayload.length === 1 ? '' : 's'}, \${fmt(calc.total)})\`, 'ok');
}`;

boJs = replaceOrAppendFunction(boJs, 'openNewSalesOrderModal', newSalesOrderFns);

// Replace openNewPurchaseOrderModal + add savePurchaseOrder
const newPurchaseOrderFns = `function openNewPurchaseOrderModal(editPoId = null) {
  if (!st.vendors.length) return toast('Add a vendor first', 'err');
  if (!st.items.length) return toast('Add items first', 'err');
  const existing = editPoId ? (st.purchaseOrders || []).find(x => x.id === editPoId) : null;
  const vendorList = (st.vendors || []).filter(v => !v.deleted);
  const vendorOpts = vendorList.map(v => \`<option value="\${esc(v.id)}" \${existing && existing.vendorId === v.id ? 'selected' : ''}>\${esc(v.name)}\${v.gstin ? ' (' + esc(v.gstin) + ')' : ''}</option>\`).join('');
  const defaultDate = existing?.expectedDate || new Date(Date.now() + 3 * 86400000).toISOString().slice(0, 10);

  _orderDraft = {
    kind: 'po',
    editId: existing ? existing.id : null,
    lines: existing && Array.isArray(existing.items)
      ? existing.items.map(l => ({
          itemId: l.itemId, name: l.name, hsn: l.hsn || '', unit: l.unit || 'PCS',
          qty: Number(l.qty || 1), rate: Number(l.rate || 0), taxRate: Number(l.taxRate || 0)
        }))
      : []
  };

  openModal(
    existing ? \`Edit Purchase Order (\${existing.id})\` : 'New Purchase Order (Multi-Item)',
    buildMultiOrderModalBody('po', 'Vendor', 'po-v', vendorOpts, 'po-d', defaultDate, existing?.notes || ''),
    \`<button type="button" class="btn-line" onclick="widenOrderModal(false);closeModal()">Cancel</button><button type="button" class="btn-blue" onclick="savePurchaseOrder()">\${existing ? 'Update Purchase Order' : 'Save & Issue PO'}</button>\`
  );
  widenOrderModal(true);
  renderOrderPickerOptions();
  renderOrderDraftLines();
}

function savePurchaseOrder() {
  if (!_orderDraft || _orderDraft.kind !== 'po') return;
  const vendorId = document.getElementById('po-v')?.value;
  const v = getVendor(vendorId);
  if (!v) return toast('Select a vendor', 'err');
  if (!_orderDraft.lines.length) return toast('Add at least one item to the Purchase Order', 'err');

  for (const l of _orderDraft.lines) {
    if (!(parseFloat(l.qty) > 0)) return toast(\`Enter valid quantity greater than 0 for "\${l.name}"\`, 'err');
    if (parseFloat(l.rate) < 0) return toast(\`Purchase rate cannot be negative for "\${l.name}"\`, 'err');
  }

  const calc = calcOrderDraftTotals(_orderDraft.lines);
  const expectedDate = document.getElementById('po-d')?.value || todayISO();
  const notes = (document.getElementById('ord-note')?.value || '').trim();
  const itemsPayload = calc.items.map(l => ({
    itemId: l.itemId, name: l.name, hsn: l.hsn, unit: l.unit,
    qty: l.qty, rate: l.rate, taxRate: l.taxRate
  }));

  let id = _orderDraft.editId;
  if (id) {
    const po = (st.purchaseOrders || []).find(x => x.id === id);
    if (!po) return toast('Purchase Order not found', 'err');
    po.vendorId = vendorId;
    po.vendor = v.name;
    po.expectedDate = expectedDate;
    po.notes = notes;
    po.items = itemsPayload;
    po.subTotal = calc.subTotal;
    po.tax = calc.tax;
    po.total = calc.total;
  } else {
    id = genDocId('PO-');
    st.purchaseOrders.unshift({
      id, date: todayStr(), dateISO: todayISO(),
      vendorId, vendor: v.name, expectedDate, notes,
      status: 'Issued', items: itemsPayload,
      subTotal: calc.subTotal, tax: calc.tax, total: calc.total
    });
  }

  _orderDraft = null;
  widenOrderModal(false);
  closeModal();
  render([['purchaseOrders', id]]);
  toast(\`Purchase Order \${id} saved (\${itemsPayload.length} item\${itemsPayload.length === 1 ? '' : 's'}, \${fmt(calc.total)})\`, 'ok');
}`;

boJs = replaceOrAppendFunction(boJs, 'openNewPurchaseOrderModal', newPurchaseOrderFns);

// Add Edit buttons on Confirmed Sales Orders & Issued Purchase Orders in list tables
if (boJs.includes(`onclick="convertSalesOrderToInvoice('\${o.id}')"`)) {
  boJs = boJs.replace(
    `onclick="convertSalesOrderToInvoice('\${o.id}')"`,
    `onclick="convertSalesOrderToInvoice('\${o.id}')" >Invoice</button> <button class="btn-line" style="padding:3px 8px;font-size:11.5px" onclick="openNewSalesOrderModal('\${o.id}')">Edit</button><span style="display:none"`
  );
  boJs = boJs.replace(`>Invoice</button><span style="display:none" >Invoice</button>`, `>Invoice</button>`);
}

if (boJs.includes(`onclick="openReceiveModal('\${p.id}')"`)) {
  boJs = boJs.replace(
    `onclick="openReceiveModal('\${p.id}')"`,
    `onclick="openReceiveModal('\${p.id}')" >Receive</button> \${p.status==='Issued'?\`<button class="btn-line" style="padding:3px 8px;font-size:11.5px" onclick="openNewPurchaseOrderModal('\${p.id}')">Edit</button> \`:''}<span style="display:none"`
  );
  boJs = boJs.replace(`>Receive</button><span style="display:none" >Receive</button>`, `>Receive</button>`);
}

fs.writeFileSync('js/back-office.js', boJs, 'utf8');

/* ==================== 2. Ensure closeModal resets wide modal width ==================== */
let posJs = fs.readFileSync('js/pos-counter.js', 'utf8');
if (posJs.includes('function closeModal()') && !posJs.includes('widenOrderModal(false)')) {
  posJs = posJs.replace(
    'function closeModal() {',
    'function closeModal() { if (typeof widenOrderModal === "function") widenOrderModal(false);'
  );
  fs.writeFileSync('js/pos-counter.js', posJs, 'utf8');
}

/* ==================== 3. Bump version to 1.0.11 ==================== */
let mob = fs.readFileSync('owner-mobile.html', 'utf8');
mob = mob.replace(
  /const APP_VERSION = String\(window\.AndroidBridge\?\.getAppVersion\?\.\(\) \|\| '1\.0\.\d+'\)\.replace\(\/\^v\/i, ''\);/,
  "const APP_VERSION = String(window.AndroidBridge?.getAppVersion?.() || '1.0.11').replace(/^v/i, '');"
);
fs.writeFileSync('owner-mobile.html', mob, 'utf8');

const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'));
pkg.version = '1.0.11';
fs.writeFileSync('package.json', JSON.stringify(pkg, null, 2) + '\n', 'utf8');

/* ==================== 4. Fix Tests 12 & 15 (if needed) + Add Tests 18 & 19 ==================== */
let testsJs = fs.readFileSync('tests/pos.test.js', 'utf8');

if (testsJs.includes("  let brace = src.indexOf('{', start);")) {
  testsJs = testsJs.replace(
    "  let brace = src.indexOf('{', start);",
    `  let pDepth = 0, paramEnd = -1;
  for (let i = src.indexOf('(', start); i < src.length; i++) {
    if (src[i] === '(') pDepth++;
    else if (src[i] === ')') {
      pDepth--;
      if (pDepth === 0) { paramEnd = i; break; }
    }
  }
  let brace = src.indexOf('{', paramEnd === -1 ? start : paramEnd);`
  );
}

if (testsJs.includes("parseCsvText('\\uFEFFName,Address,Rate")) {
  const s = testsJs.indexOf('const parsed = vm.runInContext(');
  const e = testsJs.indexOf('assert.equal(parsed.length, 3);', s);
  if (s !== -1 && e !== -1) {
    testsJs = testsJs.slice(0, s)
      + 'ctx.__sampleCsv = \'\\uFEFFName,Address,Rate\\r\\n"Ramesh ""Pro"" Traders","12 MG Road\\nNear Tower, Kolkata","Rs. 1,250.50"\\n"Suresh","Line 1\\r\\nLine 2",500\\r\\n\\r\\n\';\n'
      + "  const parsed = vm.runInContext('parseCsvText(__sampleCsv)', ctx);\n  "
      + testsJs.slice(e);
  }
}

if (!testsJs.includes('18. Multi-item Purchase Order creation')) {
  testsJs += `
test('18. Multi-item Purchase Order creation, low-stock auto-fill & editing', () => {
  const { ctx } = createPosSandbox();
  vm.runInContext(\`
    st.vendors.push({ id: 'v1', name: 'Supreme Distributors', gstin: '19ABCDE1234F1ZX', state: 'West Bengal', payables: 0 });
    st.items[1].stock = 2; // low stock (reorder=5)
    openNewPurchaseOrderModal();
    document.getElementById('po-v').value = 'v1';
    document.getElementById('po-d').value = '2027-01-10';
    addItemToOrderDraft('i1', 10); // 10 * 80 @ 18% = 800 + 144 = 944
    addItemToOrderDraft('i1', 5);  // increments qty to 15 -> 15 * 80 @ 18% = 1200 + 216 = 1416
    addAllLowStockToPoDraft();     // adds i2 (target 10 - 2 = 8 * 100 @ 18% = 800 + 144 = 944)
    savePurchaseOrder();
  \`, ctx);

  const po = vm.runInContext('st.purchaseOrders[0]', ctx);
  assert.equal(po.items.length, 2);
  assert.equal(po.items[0].qty, 15);
  assert.equal(po.items[1].qty, 8);
  assert.equal(po.subTotal, 2000);
  assert.equal(po.tax, 360);
  assert.equal(po.total, 2360);

  // Edit PO and add 3rd item
  vm.runInContext(\`
    openNewPurchaseOrderModal(st.purchaseOrders[0].id);
    addItemToOrderDraft('i3', 100); // 100 * 0.02 @ 18% = 2 + 0.36 = 2.36
    savePurchaseOrder();
  \`, ctx);
  const editedPo = vm.runInContext('st.purchaseOrders[0]', ctx);
  assert.equal(editedPo.items.length, 3);
  assert.equal(editedPo.total, 2362.36);
});

test('19. Multi-item Sales Order creation, editing & conversion to POS invoice tab', () => {
  const { ctx } = createPosSandbox();
  vm.runInContext(\`
    openNewSalesOrderModal();
    document.getElementById('so-c').value = 'c1';
    document.getElementById('so-d').value = '2027-01-08';
    addItemToOrderDraft('i1', 4); // 4 * 100 @ 18% = 400 + 72 = 472
    addItemToOrderDraft('i2', 2); // 2 * 118 @ 18% = 236 + 42.48 = 278.48
    saveSalesOrder();
  \`, ctx);

  const so = vm.runInContext('st.salesOrders[0]', ctx);
  assert.equal(so.items.length, 2);
  assert.equal(so.subTotal, 636);
  assert.equal(so.tax, 114.48);
  assert.equal(so.total, 750.48);

  // Convert multi-item Sales Order into POS tab
  vm.runInContext(\`convertSalesOrderToInvoice(st.salesOrders[0].id);\`, ctx);
  const tab = vm.runInContext('activePosTab()', ctx);
  assert.equal(tab.customerId, 'c1');
  assert.equal(tab.items.length, 2);
  assert.equal(tab.items[0].qty, 4);
  assert.equal(tab.items[1].qty, 2);
  assert.equal(vm.runInContext('st.salesOrders[0].status', ctx), 'Invoiced');
});
`;
}

fs.writeFileSync('tests/pos.test.js', testsJs, 'utf8');
console.log('✓ Multi-item Purchase Orders & Sales Orders applied cleanly (v1.0.11)');
