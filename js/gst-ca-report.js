/* ==================== ONE-CLICK GST REPORT FOR CA ==================== */

function parseAnyDateISO(isoVal, displayVal) {
  if (isoVal && /^\d{4}-\d{2}-\d{2}$/.test(String(isoVal))) return String(isoVal);
  if (displayVal) {
    const d = new Date(displayVal);
    if (!Number.isNaN(d.getTime())) {
      const y = d.getFullYear();
      const m = String(d.getMonth() + 1).padStart(2, '0');
      const day = String(d.getDate()).padStart(2, '0');
      return `${y}-${m}-${day}`;
    }
  }
  return '';
}

function setGstMonth(ym) {
  if (!ym || !/^\d{4}-\d{2}$/.test(ym)) {
    st.gstMonth = '';
    st.reportDateFrom = '';
    st.reportDateTo = '';
  } else {
    const [y, m] = ym.split('-').map(Number);
    const lastDay = new Date(y, m, 0).getDate();
    st.gstMonth = ym;
    st.reportDateFrom = `${ym}-01`;
    st.reportDateTo = `${ym}-${String(lastDay).padStart(2, '0')}`;
  }
  render();
}

function csvEscapeCell(v) {
  const s = v === null || v === undefined ? '' : String(v);
  return `"${s.replace(/"/g, '""')}"`;
}

function buildCsvText(headers, rows) {
  return [headers, ...rows].map(r => r.map(csvEscapeCell).join(',')).join('\r\n');
}

function isValidGstinForReport(g) {
  const s = String(g || '').trim().toUpperCase();
  if (!s) return false;
  if (typeof validateGstinChecksum === 'function') return validateGstinChecksum(s);
  return /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/.test(s);
}

function computeGstCaData() {
  const from = st.reportDateFrom || '';
  const to = st.reportDateTo || '';
  const matchRange = (iso) => {
    if (!from && !to) return true;
    if (!iso) return false;
    if (from && iso < from) return false;
    if (to && iso > to) return false;
    return true;
  };

  const periodInvs = (st.invoices || []).filter(i => matchRange(parseAnyDateISO(i.dateISO, i.date)));
  // Under GST rules, keep ALL non-Void original sales in their invoice month; report returns as Credit Notes in the return month
  const validInvs = periodInvs.filter(i => i.status !== 'Void');
  const voidInvs = periodInvs.filter(i => i.status === 'Void');

  function getInvBillDiscFactor(s) {
    let pct = Number(s.billDiscPct);
    if (!Number.isFinite(pct)) {
      const bd = Number(s.billDisc || 0), sub = Number(s.subTotal || 0);
      pct = (bd > 0 && (sub + bd) > 0) ? (bd / (sub + bd)) * 100 : 0;
    }
    return 1 - Math.min(100, Math.max(0, pct)) / 100;
  }

  // 1. GSTR-1 Outward Sales Register (B2B + B2C) — original invoice values preserved in invoice month
  let grossTaxable = 0, grossCgst = 0, grossSgst = 0, grossIgst = 0, grossTotal = 0;
  let b2bCount = 0, b2bTotal = 0, b2cCount = 0, b2cTotal = 0;

  const salesHeaders = [
    'Invoice No', 'Invoice Date', 'Type (B2B/B2C)', 'Status', 'Customer Name',
    'Customer GSTIN', 'Place of Supply', 'Taxable Value', 'CGST', 'SGST', 'IGST',
    'Total GST', 'Round Off', 'Invoice Total'
  ];
  const salesRows = periodInvs.map(inv => {
    const s = inv.summary || {};
    const gstin = String(inv.customerGstin || '').trim().toUpperCase();
    const isB2B = isValidGstinForReport(gstin);
    const isVoid = inv.status === 'Void';
    const taxable = isVoid ? 0 : Number(s.subTotal || 0);
    const cgst = isVoid ? 0 : Number(s.cgst || 0);
    const sgst = isVoid ? 0 : Number(s.sgst || 0);
    const igst = isVoid ? 0 : Number(s.igst || 0);
    const taxSum = isVoid ? 0 : Number(s.taxSum || 0);
    const roundOff = isVoid ? 0 : Number(s.roundOff || 0);
    const total = isVoid ? 0 : Number(s.total || 0);

    if (!isVoid) {
      grossTaxable += taxable;
      grossCgst += cgst;
      grossSgst += sgst;
      grossIgst += igst;
      grossTotal += total;
      if (isB2B) { b2bCount++; b2bTotal += total; }
      else { b2cCount++; b2cTotal += total; }
    }

    return [
      inv.id, parseAnyDateISO(inv.dateISO, inv.date) || inv.date,
      isB2B ? 'B2B' : 'B2C', inv.status, inv.customerName || 'Walk-in Customer',
      gstin, inv.customerState || st.store.state || '',
      taxable.toFixed(2), cgst.toFixed(2), sgst.toFixed(2), igst.toFixed(2),
      taxSum.toFixed(2), roundOff.toFixed(2), total.toFixed(2)
    ];
  });

  // 3. Returns & Credit Notes in THIS filing period (GSTR-1 Table 9B CDNR / B2CS adjustment)
  const periodReturns = (st.returns || []).filter(r => !r.voided && matchRange(parseAnyDateISO(r.dateISO, r.date)));
  let retTaxableSum = 0, retCgstSum = 0, retSgstSum = 0, retIgstSum = 0, totalReturns = 0;

  function calcReturnTaxSplit(r) {
    const orig = (st.invoices || []).find(i => i.id === r.invId);
    const os = orig?.summary || {};
    const interState = r.interState !== undefined ? Boolean(r.interState) : Boolean(os.interState);
    if (r.taxable !== undefined && r.taxSum !== undefined) {
      const taxSum = Number(r.taxSum || 0);
      const cgst = r.cgst !== undefined ? Number(r.cgst) : (interState ? 0 : +(taxSum / 2).toFixed(2));
      const sgst = r.sgst !== undefined ? Number(r.sgst) : (interState ? 0 : +(taxSum - cgst).toFixed(2));
      const igst = r.igst !== undefined ? Number(r.igst) : (interState ? taxSum : 0);
      return { taxable: Number(r.taxable || 0), cgst, sgst, igst, taxSum, total: Number(r.amount || 0), interState };
    }
    // Fallback for legacy returns without saved tax breakdown
    const amt = Number(r.amount || 0);
    const origTot = Number(os.total || 0);
    const ratio = origTot > 0 ? Math.min(1, amt / origTot) : 0;
    const taxSum = +(Number(os.taxSum || 0) * ratio).toFixed(2);
    const taxable = +(amt - taxSum).toFixed(2);
    const cgst = interState ? 0 : +(taxSum / 2).toFixed(2);
    const sgst = interState ? 0 : +(taxSum - cgst).toFixed(2);
    const igst = interState ? taxSum : 0;
    return { taxable, cgst, sgst, igst, taxSum, total: amt, interState };
  }

  const retHeaders = [
    'Credit Note / Return No', 'Return Date', 'Type (CDNR/B2CS)', 'Original Invoice No',
    'Customer Name', 'Customer GSTIN', 'Settlement Mode',
    'Taxable Value', 'CGST', 'SGST', 'IGST', 'Total GST', 'Credit Note Total'
  ];
  const retRows = periodReturns.map(r => {
    const orig = (st.invoices || []).find(i => i.id === r.invId);
    const gstin = String(r.customerGstin || orig?.customerGstin || '').trim().toUpperCase();
    const cnType = isValidGstinForReport(gstin) ? 'CDNR (B2B)' : 'B2CS Adj';
    const sp = calcReturnTaxSplit(r);

    retTaxableSum += sp.taxable;
    retCgstSum += sp.cgst;
    retSgstSum += sp.sgst;
    retIgstSum += sp.igst;
    totalReturns += sp.total;

    return [
      r.id, parseAnyDateISO(r.dateISO, r.date) || r.date, cnType, r.invId || '',
      r.customer || orig?.customerName || '', gstin, r.mode || '',
      sp.taxable.toFixed(2), sp.cgst.toFixed(2), sp.sgst.toFixed(2), sp.igst.toFixed(2),
      sp.taxSum.toFixed(2), sp.total.toFixed(2)
    ];
  });

  // Net outward supply for THIS filing period = Period Invoices - Period Credit Notes
  const outTaxable = +(grossTaxable - retTaxableSum).toFixed(2);
  const outCgst = +(grossCgst - retCgstSum).toFixed(2);
  const outSgst = +(grossSgst - retSgstSum).toFixed(2);
  const outIgst = +(grossIgst - retIgstSum).toFixed(2);
  const outTotal = +(grossTotal - totalReturns).toFixed(2);

  // 2. HSN-Wise Sales Summary (GSTR-1 Table 12): Period Sales minus Period Returns
  const hsnMap = {};
  validInvs.forEach(inv => {
    const s = inv.summary || {};
    const interState = Boolean(s.interState);
    const taxIncl = Boolean(s.taxInclusive);
    const billDiscFactor = getInvBillDiscFactor(s);

    (inv.items || []).forEach(l => {
      const qty = Math.max(0, Number(l.qty || 0));
      if (qty <= 0) return;
      const itemObj = getItem(l.itemId);
      const hsn = String(l.hsn || itemObj?.hsn || 'NA').trim() || 'NA';
      const unit = String(l.unit || itemObj?.unit || 'PCS').trim() || 'PCS';
      const rateTax = Math.max(0, Number(l.taxRate || 0));
      const discPct = Math.min(100, Math.max(0, Number(l.discPct || 0)));
      const lineNet = qty * Number(l.rate || 0) * (1 - discPct / 100) * billDiscFactor;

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

      const key = `${hsn}|${unit}|${rateTax}`;
      if (!hsnMap[key]) {
        hsnMap[key] = { hsn, desc: l.name, unit, taxRate: rateTax, qty: 0, taxable: 0, cgst: 0, sgst: 0, igst: 0, total: 0 };
      }
      hsnMap[key].qty += qty;
      hsnMap[key].taxable += taxable;
      hsnMap[key].cgst += cgst;
      hsnMap[key].sgst += sgst;
      hsnMap[key].igst += igst;
      hsnMap[key].total += taxable + lineTax;
    });
  });

  // Subtract returns that occurred IN THIS FILING PERIOD from HSN Table 12
  periodReturns.forEach(r => {
    const orig = (st.invoices || []).find(i => i.id === r.invId);
    const interState = r.interState !== undefined ? Boolean(r.interState) : Boolean(orig?.summary?.interState);
    (r.items || []).forEach(rl => {
      const rq = Math.max(0, Number(rl.qty || 0));
      if (rq <= 0) return;
      const itemObj = getItem(rl.itemId);
      const origLine = (orig?.items || []).find(x => x.itemId === rl.itemId);
      const hsn = String(rl.hsn || origLine?.hsn || itemObj?.hsn || 'NA').trim() || 'NA';
      const unit = String(rl.unit || origLine?.unit || itemObj?.unit || 'PCS').trim() || 'PCS';
      const rateTax = Math.max(0, Number(rl.taxRate ?? origLine?.taxRate ?? itemObj?.taxRate ?? 0));
      const amt = Number(rl.amount || 0);
      const taxable = rl.taxable !== undefined ? Number(rl.taxable) : (amt / (1 + rateTax / 100));
      const lineTax = rl.tax !== undefined ? Number(rl.tax) : (amt - taxable);
      const cgst = interState ? 0 : lineTax / 2;
      const sgst = interState ? 0 : lineTax / 2;
      const igst = interState ? lineTax : 0;

      const key = `${hsn}|${unit}|${rateTax}`;
      if (!hsnMap[key]) {
        hsnMap[key] = { hsn, desc: rl.name || 'Returned Item', unit, taxRate: rateTax, qty: 0, taxable: 0, cgst: 0, sgst: 0, igst: 0, total: 0 };
      }
      hsnMap[key].qty -= rq;
      hsnMap[key].taxable -= taxable;
      hsnMap[key].cgst -= cgst;
      hsnMap[key].sgst -= sgst;
      hsnMap[key].igst -= igst;
      hsnMap[key].total -= (taxable + lineTax);
    });
  });

  const hsnHeaders = ['HSN/SAC', 'Sample Description', 'Unit', 'GST Rate %', 'Net Qty', 'Taxable Value', 'CGST', 'SGST', 'IGST', 'Total Value'];
  const hsnRows = Object.values(hsnMap)
    .filter(h => Math.abs(h.qty) > 0.0001 || Math.abs(h.total) > 0.005)
    .sort((a, b) => a.hsn.localeCompare(b.hsn))
    .map(h => {
      const taxableOut = +h.taxable.toFixed(2);
      const igstOut = +h.igst.toFixed(2);
      const totalTaxOut = +(h.cgst + h.sgst + h.igst).toFixed(2);
      const cgstOut = Math.abs(igstOut) > 0.001 ? 0 : +(totalTaxOut / 2).toFixed(2);
      const sgstOut = Math.abs(igstOut) > 0.001 ? 0 : +(totalTaxOut - cgstOut).toFixed(2);
      const totalOut = +(taxableOut + cgstOut + sgstOut + igstOut).toFixed(2);
      return [
        h.hsn, h.desc, h.unit, h.taxRate.toFixed(1), h.qty.toFixed(2),
        taxableOut.toFixed(2), cgstOut.toFixed(2), sgstOut.toFixed(2), igstOut.toFixed(2), totalOut.toFixed(2)
      ];
    });

  // 4. Document Summary (GSTR-1 Table 13)
  const invIdsChrono = [...periodInvs].reverse().map(i => i.id);
  const retIdsChrono = [...periodReturns].reverse().map(r => r.id);
  const docHeaders = ['Document Type', 'Period', 'Sr. No. From', 'Sr. No. To', 'Total Issued', 'Cancelled / Void', 'Net Valid Issued', 'Cancelled Numbers'];
  const docRows = [
    [
      'Invoices for Outward Supply',
      (from || to) ? `${from || 'Start'} to ${to || 'End'}` : 'All Time',
      invIdsChrono[0] || '-',
      invIdsChrono[invIdsChrono.length - 1] || '-',
      String(periodInvs.length),
      String(voidInvs.length),
      String(periodInvs.length - voidInvs.length),
      voidInvs.map(v => v.id).join('; ') || 'None'
    ],
    [
      'Credit Notes (Sales Returns)',
      (from || to) ? `${from || 'Start'} to ${to || 'End'}` : 'All Time',
      retIdsChrono[0] || '-',
      retIdsChrono[retIdsChrono.length - 1] || '-',
      String(periodReturns.length),
      '0',
      String(periodReturns.length),
      'None'
    ]
  ];

  // 5. Purchase Register (ITC / GSTR-2B Matching)
  const periodBills = (st.bills || []).filter(b => b.status !== 'Void' && b.status !== 'Draft' && matchRange(parseAnyDateISO(b.dateISO, b.date)));
  let inTaxable = 0, inCgst = 0, inSgst = 0, inIgst = 0, inTotal = 0;
  const storeStNorm = normState(st.store.state);

  const purHeaders = [
    'Bill No', 'Bill Date', 'PO Ref', 'Vendor Name', 'Vendor GSTIN', 'Source State',
    'Status', 'Taxable Value', 'CGST (ITC)', 'SGST (ITC)', 'IGST (ITC)', 'Total ITC', 'Bill Total', 'Paid', 'Balance'
  ];
  const purRows = periodBills.map(b => {
    const v = getVendor(b.vendorId) || {};
    const vStNorm = normState(v.state);
    const interState = Boolean(vStNorm && storeStNorm && vStNorm !== storeStNorm);
    const taxable = Number(b.subTotal || 0);
    const tax = Number(b.tax || 0);
    const cgst = interState ? 0 : +(tax / 2).toFixed(2);
    const sgst = interState ? 0 : +(tax - cgst).toFixed(2);
    const igst = interState ? tax : 0;
    const total = Number(b.total || 0);

    inTaxable += taxable;
    inCgst += cgst;
    inSgst += sgst;
    inIgst += igst;
    inTotal += total;

    return [
      b.id, parseAnyDateISO(b.dateISO, b.date) || b.date, b.poId || '',
      v.name || 'Vendor', String(v.gstin || '').toUpperCase(), v.state || st.store.state || '',
      b.status || 'Open', taxable.toFixed(2), cgst.toFixed(2), sgst.toFixed(2),
      igst.toFixed(2), tax.toFixed(2), total.toFixed(2),
      Number(b.paidAmount || 0).toFixed(2), Number(b.balance || 0).toFixed(2)
    ];
  });

  const outTotalGst = +(outCgst + outSgst + outIgst).toFixed(2);
  const inTotalGst = +(inCgst + inSgst + inIgst).toFixed(2);
  const netGstPayable = +(outTotalGst - inTotalGst).toFixed(2);

  // 6. Invalid GSTIN Exception Report (for CA review before filing)
  const excHeaders = ['Source', 'Record ID', 'Party Name', 'Entered GSTIN', 'Issue'];
  const excRows = [];
  const seenExc = new Set();
  const pushExc = (src, id, name, g) => {
    const clean = String(g || '').trim().toUpperCase();
    if (!clean || isValidGstinForReport(clean)) return;
    const k = `${src}|${id}|${clean}`;
    if (seenExc.has(k)) return;
    seenExc.add(k);
    const reason = clean.length !== 15
      ? `Wrong length (${clean.length} chars, must be 15)`
      : 'Failed GSTIN format or check-digit validation (classified as B2C)';
    excRows.push([src, id, name || '-', clean, reason]);
  };
  periodInvs.forEach(i => pushExc('Invoice', i.id, i.customerName, i.customerGstin));
  (st.customers || []).forEach(c => { if (c.id !== 'c0') pushExc('Customer', c.id, c.name, c.gstin); });
  (st.vendors || []).forEach(v => pushExc('Vendor', v.id, v.name, v.gstin));

  return {
    periodLabel: st.gstMonth || ((from || to) ? `${from || 'start'}_to_${to || 'end'}` : `all_${todayISO()}`),
    summary: {
      outTaxable: +outTaxable.toFixed(2),
      outCgst: +outCgst.toFixed(2),
      outSgst: +outSgst.toFixed(2),
      outIgst: +outIgst.toFixed(2),
      outTotalGst,
      outTotal: +outTotal.toFixed(2),
      b2bCount, b2bTotal: +b2bTotal.toFixed(2),
      b2cCount, b2cTotal: +b2cTotal.toFixed(2),
      voidCount: voidInvs.length,
      returnCount: periodReturns.length,
      totalReturns: +totalReturns.toFixed(2),
      billCount: periodBills.length,
      inTaxable: +inTaxable.toFixed(2),
      inCgst: +inCgst.toFixed(2),
      inSgst: +inSgst.toFixed(2),
      inIgst: +inIgst.toFixed(2),
      inTotalGst,
      inTotal: +inTotal.toFixed(2),
      netGstPayable,
      invalidGstinCount: excRows.length
    },
    files: [
      { name: '1-GSTR1-Sales-Register.csv', content: buildCsvText(salesHeaders, salesRows) },
      { name: '2-GSTR1-HSN-Summary.csv', content: buildCsvText(hsnHeaders, hsnRows) },
      { name: '3-Returns-Credit-Notes.csv', content: buildCsvText(retHeaders, retRows) },
      { name: '4-Document-Summary.csv', content: buildCsvText(docHeaders, docRows) },
      { name: '5-Purchase-ITC-Register.csv', content: buildCsvText(purHeaders, purRows) },
      { name: '6-Invalid-GSTIN-Exceptions.csv', content: buildCsvText(excHeaders, excRows) }
    ],
    tables: { salesHeaders, salesRows, hsnHeaders, hsnRows, retHeaders, retRows, docHeaders, docRows, purHeaders, purRows, excHeaders, excRows }
  };
}

function downloadSingleCsvFile(filename, content) {
  const blob = new Blob(['\uFEFF' + content], { type: 'text/csv;charset=utf-8;' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
}

async function exportGstCaPack() {
  const data = computeGstCaData();
  const folderName = `GST-CA-Report-${data.periodLabel}`;
  if (window.posAPI?.exportGstCaBundle) {
    try {
      const res = await window.posAPI.exportGstCaBundle({ folderName, files: data.files });
      if (res?.ok) {
        toast(`Saved all ${res.count} CA GST files to Downloads/${folderName}`, 'ok');
        return;
      }
      throw new Error(res?.error || 'Export failed');
    } catch (err) {
      toast('Export error: ' + err.message, 'err');
      return;
    }
  }
  // Browser fallback
  data.files.forEach((f, idx) => {
    setTimeout(() => downloadSingleCsvFile(`${data.periodLabel}-${f.name}`, f.content), idx * 200);
  });
  toast('Downloaded all 5 CA GST CSV files', 'ok');
}

function exportSingleGstSheet(index) {
  const data = computeGstCaData();
  const f = data.files[index];
  if (!f) return;
  downloadSingleCsvFile(`${data.periodLabel}-${f.name}`, f.content);
  toast(`Downloaded ${f.name}`, 'ok');
}

function renderGstCaReportPage(main) {
  if (st.gstMonth === undefined) {
    const curYm = todayISO().slice(0, 7);
    const [y, m] = curYm.split('-').map(Number);
    const lastDay = new Date(y, m, 0).getDate();
    st.gstMonth = curYm;
    st.reportDateFrom = `${curYm}-01`;
    st.reportDateTo = `${curYm}-${String(lastDay).padStart(2, '0')}`;
  }

  const data = computeGstCaData();
  const sm = data.summary;
  const activeTab = st.gstCaTab || 'sales';

  const tabMap = {
    sales: { title: 'GSTR-1 Sales Register (B2B & B2C)', headers: data.tables.salesHeaders, rows: data.tables.salesRows, idx: 0 },
    hsn: { title: 'GSTR-1 HSN-Wise Summary', headers: data.tables.hsnHeaders, rows: data.tables.hsnRows, idx: 1 },
    returns: { title: 'Sales Returns & Credit Notes', headers: data.tables.retHeaders, rows: data.tables.retRows, idx: 2 },
    docs: { title: 'Document Summary (Issued & Void)', headers: data.tables.docHeaders, rows: data.tables.docRows, idx: 3 },
    purchases: { title: 'Purchase Register (ITC / GSTR-2B)', headers: data.tables.purHeaders, rows: data.tables.purRows, idx: 4 },
    exceptions: { title: 'Invalid GSTIN Exceptions', headers: data.tables.excHeaders, rows: data.tables.excRows, idx: 5 }
  };
  const curTab = tabMap[activeTab] || tabMap.sales;

  main.innerHTML = `
    <div class="o-hdr">
      <div class="o-title">GST Report for CA (GSTR-1 &amp; GSTR-3B)</div>
      <div style="display:flex;gap:8px;flex-wrap:wrap">
        <button type="button" class="btn-line" onclick="window.print()">Print Summary</button>
        <button type="button" class="btn-green" onclick="exportGstCaPack()">One-Click Export All 5 CSVs for CA</button>
      </div>
    </div>

    <div class="filter-bar" style="flex-wrap:wrap;gap:10px">
      <label style="font-size:12px;color:var(--muted)">Filing Month:
        <input type="month" value="${esc(st.gstMonth || '')}" onchange="setGstMonth(this.value)">
      </label>
      <label style="font-size:12px;color:var(--muted)">From:
        <input type="date" value="${esc(st.reportDateFrom || '')}" onchange="st.gstMonth='';st.reportDateFrom=this.value;render()">
      </label>
      <label style="font-size:12px;color:var(--muted)">To:
        <input type="date" value="${esc(st.reportDateTo || '')}" onchange="st.gstMonth='';st.reportDateTo=this.value;render()">
      </label>
      <button type="button" class="btn-line" style="padding:4px 9px;font-size:11.5px" onclick="setGstMonth('')">All Dates</button>
    </div>

    <div class="o-scroll" style="padding:16px" id="print-area">
      <div class="kpi-4" style="margin-bottom:14px">
        <div class="kpi-c">
          <div class="kpi-l">Output GST (Sales)</div>
          <div class="kpi-v" style="color:var(--blue)">${fmt(sm.outTotalGst)}</div>
          <div style="font-size:11px;color:var(--muted);margin-top:3px">CGST ${fmt(sm.outCgst)} • SGST ${fmt(sm.outSgst)} • IGST ${fmt(sm.outIgst)}</div>
        </div>
        <div class="kpi-c">
          <div class="kpi-l">Input Tax Credit (Purchases)</div>
          <div class="kpi-v" style="color:var(--green)">${fmt(sm.inTotalGst)}</div>
          <div style="font-size:11px;color:var(--muted);margin-top:3px">${sm.billCount} vendor bills • Taxable ${fmt(sm.inTaxable)}</div>
        </div>
        <div class="kpi-c">
          <div class="kpi-l">Est. Net GST Payable (3B)</div>
          <div class="kpi-v" style="color:${sm.netGstPayable>=0?'var(--red)':'var(--green)'}">${fmt(sm.netGstPayable)}</div>
          <div style="font-size:11px;color:var(--muted);margin-top:3px">${sm.netGstPayable < 0 ? 'Excess ITC Carry Forward' : 'Output GST minus Purchase ITC'}</div>
        </div>
        <div class="kpi-c">
          <div class="kpi-l">B2B / B2C &amp; Void</div>
          <div class="kpi-v" style="font-size:16px">${sm.b2bCount} B2B • ${sm.b2cCount} B2C</div>
          <div style="font-size:11px;color:var(--muted);margin-top:3px">Returns: ${fmt(sm.totalReturns)} • Void: ${sm.voidCount}</div>
        </div>
      </div>

      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:10px">
        <div style="display:flex;gap:6px;flex-wrap:wrap">
          <button type="button" class="${activeTab==='sales'?'btn-blue':'btn-line'}" style="padding:5px 10px;font-size:12px" onclick="st.gstCaTab='sales';render()">1. Sales Register (${data.tables.salesRows.length})</button>
          <button type="button" class="${activeTab==='hsn'?'btn-blue':'btn-line'}" style="padding:5px 10px;font-size:12px" onclick="st.gstCaTab='hsn';render()">2. HSN Summary (${data.tables.hsnRows.length})</button>
          <button type="button" class="${activeTab==='returns'?'btn-blue':'btn-line'}" style="padding:5px 10px;font-size:12px" onclick="st.gstCaTab='returns';render()">3. Returns (${data.tables.retRows.length})</button>
          <button type="button" class="${activeTab==='docs'?'btn-blue':'btn-line'}" style="padding:5px 10px;font-size:12px" onclick="st.gstCaTab='docs';render()">4. Doc Summary</button>
          <button type="button" class="${activeTab==='purchases'?'btn-blue':'btn-line'}" style="padding:5px 10px;font-size:12px" onclick="st.gstCaTab='purchases';render()">5. Purchases ITC (${data.tables.purRows.length})</button>
          <button type="button" class="${activeTab==='exceptions'?'btn-blue':(sm.invalidGstinCount>0?'btn-red':'btn-line')}" style="padding:5px 10px;font-size:12px" onclick="st.gstCaTab='exceptions';render()">6. Exceptions (${sm.invalidGstinCount})</button>
        </div>
        <button type="button" class="btn-line" style="padding:5px 10px;font-size:12px" onclick="exportSingleGstSheet(${curTab.idx})">Download This CSV</button>
      </div>

      <table class="o-tbl" style="border:1px solid var(--border)">
        <thead><tr>${curTab.headers.map(h => `<th>${esc(h)}</th>`).join('')}</tr></thead>
        <tbody>
          ${curTab.rows.map(r => `<tr>${r.map(c => `<td>${esc(c)}</td>`).join('')}</tr>`).join('') || `<tr><td colspan="${curTab.headers.length}" class="empty-box">No records found for this filing period.</td></tr>`}
        </tbody>
      </table>
    </div>
  `;
}
