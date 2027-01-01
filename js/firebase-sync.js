import { firebaseConfig } from "./firebase-config.js";
import { initializeApp, getApps } from "https://www.gstatic.com/firebasejs/13.4.0/firebase-app.js";
import {
  getAuth, GoogleAuthProvider, signInWithPopup, signInWithCredential,
  createUserWithEmailAndPassword, signInWithEmailAndPassword,
  setPersistence, browserLocalPersistence, onAuthStateChanged, signOut
} from "https://www.gstatic.com/firebasejs/13.4.0/firebase-auth.js";
import {
  initializeFirestore, persistentLocalCache, persistentMultipleTabManager,
  doc, getDoc, setDoc, updateDoc, deleteDoc, collection, onSnapshot, increment, runTransaction
} from "https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js";

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
setPersistence(auth, browserLocalPersistence).catch(() => {});

// Secondary app instance so Owner can create Staff Firebase Auth accounts without signing out
const staffCreatorApp = getApps().find(a => a.name === 'staff-creator') || initializeApp(firebaseConfig, 'staff-creator');
const staffCreatorAuth = getAuth(staffCreatorApp);

const db = initializeFirestore(app, {
  localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() })
});

const SYNCED_COLLECTIONS = [
  'items', 'customers', 'salesOrders', 'invoices', 'customerPayments',
  'returns', 'creditNotes', 'adjustments', 'vendors', 'purchaseOrders',
  'purchaseReceives', 'bills', 'paymentsMade', 'vendorCredits', 'sessions', 'packages'
];
const STAFF_READ_COLLECTIONS = ['items', 'customers', 'invoices'];
const STAFF_WRITE_COLLECTIONS = ['invoices', 'customers'];

let unsubscribers = [];

function cloudDocId(id) {
  return String(id || '').replace(/\//g, '_');
}

function staffLoginEmail(storeUid, username) {
  const cleanUser = String(username || '').trim().toLowerCase().replace(/[^a-z0-9._-]/g, '');
  const cleanStore = String(storeUid || '').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '');
  return `${cleanUser}.${cleanStore}@staff.retailpos.local`;
}

function setAuthMsg(text, isErr = false) {
  const el = document.getElementById('auth-status-msg');
  if (el) {
    el.textContent = text;
    el.style.color = isErr ? 'var(--red)' : 'var(--muted)';
  }
}

function clearListeners() {
  unsubscribers.forEach(u => { try { u(); } catch (_) {} });
  unsubscribers = [];
}

function parseJwtPayload(token) {
  try {
    const part = token.split('.')[1];
    if (!part) return null;
    const norm = part.replace(/-/g, '+').replace(/_/g, '/');
    return JSON.parse(atob(norm));
  } catch (_) {
    return null;
  }
}

window.fbBridge = {
  staffLoginEmail,

  async signInGoogle() {
    if (window.posAPI?.googleSignIn) {
      const { idToken } = await window.posAPI.googleSignIn();
      const cred = GoogleAuthProvider.credential(idToken);
      try {
        return await signInWithCredential(auth, cred);
      } catch (fbErr) {
        const claim = parseJwtPayload(idToken);
        if (claim && claim.sub) {
          return {
            user: {
              uid: 'google_' + claim.sub,
              email: claim.email || '',
              displayName: claim.name || claim.email || 'Store Owner',
              photoURL: claim.picture || ''
            },
            localTokenOnly: true,
            fbError: fbErr.message
          };
        }
        throw fbErr;
      }
    }
    await setPersistence(auth, browserLocalPersistence);
    const provider = new GoogleAuthProvider();
    provider.setCustomParameters({ prompt: "select_account" });
    return signInWithPopup(auth, provider);
  },

  async createStaffAccount(ownerUid, { name, username, password }) {
    if (!ownerUid || String(ownerUid).startsWith('google_')) {
      throw new Error('Cloud sync must be active to create a secured staff account.');
    }
    const email = staffLoginEmail(ownerUid, username);
    const cred = await createUserWithEmailAndPassword(staffCreatorAuth, email, password);
    const staffUid = cred.user.uid;
    try { await signOut(staffCreatorAuth); } catch (_) {}

    const staffRec = {
      id: staffUid,
      staffUid,
      name: String(name).trim(),
      username: String(username).trim(),
      email,
      role: 'salesperson',
      active: true,
      createdAt: Date.now(),
      _updatedAt: Date.now()
    };
    await setDoc(doc(db, "stores", ownerUid, "staff", staffUid), staffRec, { merge: true });
    return staffRec;
  },

  async setStaffActive(ownerUid, staffUid, active) {
    if (!ownerUid || !staffUid) return;
    await updateDoc(doc(db, "stores", ownerUid, "staff", staffUid), {
      active: Boolean(active),
      _updatedAt: Date.now()
    });
  },

  async deleteStaffAccount(ownerUid, staffUid) {
    if (!ownerUid || !staffUid) return;
    await deleteDoc(doc(db, "stores", ownerUid, "staff", staffUid));
  },

  async signInSalesperson(storeUid, username, password) {
    const email = staffLoginEmail(storeUid, username);
    await setPersistence(auth, browserLocalPersistence);
    const cred = await signInWithEmailAndPassword(auth, email, password);
    const staffSnap = await getDoc(doc(db, "stores", storeUid, "staff", cred.user.uid));
    if (!staffSnap.exists() || staffSnap.data().active === false) {
      await signOut(auth);
      throw new Error('This salesperson account is disabled or removed by the store owner.');
    }
    return { user: cred.user, staff: staffSnap.data() };
  },

  async adjustStockAtomic(uid, itemId, deltaQty) {
    if (!uid || !itemId || !deltaQty || String(uid).startsWith('google_')) return;
    if (!navigator.onLine) throw new Error('Offline — stock update queued');
    const ref = doc(db, "stores", uid, "items", cloudDocId(itemId));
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
  },

  async signOutUser() {
    clearListeners();
    try { return await signOut(auth); } catch (_) {}
  },

  async syncRecords(uid, stateObj, dirtySet, deletedList = [], clientId = 'pos', forceRestoreSet = new Set()) {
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
      delete safeStore.counterCode;
      delete safeStore.invSeqMap;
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
        const key = `${colName}:${rec.id}`;
        if (pushAll || dirtySet.has(key)) {
          seenKeys.add(key);
          if (!rec._updatedAt) rec._updatedAt = Date.now();
          rec._clientId = clientId;
          const cleanRec = JSON.parse(JSON.stringify(rec));
          if (typeof cleanRec.img === 'string' && cleanRec.img.length > 250000) delete cleanRec.img;
          const docRef = doc(db, "stores", uid, colName, cloudDocId(rec.id));
          const isForceRestore = forceRestoreSet instanceof Set && forceRestoreSet.has(key);
          if (isForceRestore) {
            cleanRec.deleted = false;
            cleanRec._deletedAt = 0;
          }
          let writePromise;
          if (colName === 'items') {
            // Bug 3: Never overwrite existing cloud stock during ordinary item metadata syncs
            // (Backup restore explicitly writes stock & deleted:false)
            writePromise = runTransaction(db, async (tx) => {
              const snap = await tx.get(docRef);
              if (snap.exists() && !isForceRestore) {
                const metaOnly = Object.assign({}, cleanRec);
                delete metaOnly.stock;
                tx.set(docRef, metaOnly, { merge: true });
              } else {
                tx.set(docRef, cleanRec, { merge: true });
              }
            });
          } else if (colName === 'invoices') {
            // Bug 2: Prevent silent overwrite if two PCs generated the same invoice number
            writePromise = runTransaction(db, async (tx) => {
              const snap = await tx.get(docRef);
              if (snap.exists() && !isForceRestore) {
                const remote = snap.data() || {};
                if (remote.deleted !== true && remote.billUid && cleanRec.billUid && remote.billUid !== cleanRec.billUid) {
                  throw new Error('DUPLICATE_INVOICE_COLLISION:' + rec.id);
                }
              }
              tx.set(docRef, cleanRec, { merge: true });
            });
          } else {
            writePromise = setDoc(docRef, cleanRec, { merge: true });
          }
          tasks.push({ type: 'dirty', key, promise: writePromise });
        }
      });
    });

    // Clear stale dirty keys and any keys a salesperson is never allowed to upload (prevents stuck "Syncing...")
    dirtySet.forEach(key => {
      if (seenKeys.has(key)) {
        if (spOnly && key === 'settings:main') succeededDirty.push(key);
        return;
      }
      succeededDirty.push(key);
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
            promise: setDoc(doc(db, "stores", uid, colName, cloudDocId(recId)), {
              id: String(recId),
              deleted: true,
              _deletedAt: Date.now(),
              _updatedAt: Date.now(),
              _clientId: clientId
            }, { merge: true })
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
          const msg = String(res.reason?.message || res.reason || '');
          console.warn(`Sync failed (${t.type} ${t.key || (t.colName + '/' + t.id)}):`, msg);
          if (msg.startsWith('DUPLICATE_INVOICE_COLLISION:')) {
            const dupId = msg.slice('DUPLICATE_INVOICE_COLLISION:'.length);
            if (typeof st !== 'undefined' && Array.isArray(st.conflicts) && !st.conflicts.some(c => c.recordId === dupId && c.collection === 'invoices')) {
              st.conflicts.unshift({
                id: typeof genDocId === 'function' ? genDocId('CNF-') : ('CNF-' + Date.now()),
                time: new Date().toLocaleTimeString(),
                collection: 'invoices',
                recordId: dupId,
                detail: 'Duplicate invoice number collision blocked — another PC already uploaded this bill number. Change Counter Code on this PC.'
              });
            }
            if (typeof toast === 'function') {
              toast(`BLOCKED: Invoice ${dupId} already exists from another PC! Check Sync Conflicts & change Counter Code.`, 'err');
            }
          }
          if (t.type === 'dirty') failedDirty.push(t.key);
          else failedDeletes.push({ colName: t.colName, id: t.id });
        }
      });
    }

    return { succeededDirty, failedDirty, succeededDeletes, failedDeletes };
  },

  subscribeStore(uid, onUpdate, staffMode = false) {
    clearListeners();

    const unsubMeta = onSnapshot(doc(db, "stores", uid, "meta", "settings"), { includeMetadataChanges: true }, (snap) => {
      if (snap.exists()) {
        onUpdate('settings', [snap.data()], {
          hasPendingWrites: snap.metadata.hasPendingWrites,
          fromCache: snap.metadata.fromCache
        });
      }
    }, (err) => {
      if (err.code === 'permission-denied') {
        cloudAuthVerified = false;
        refreshSyncBadge();
      }
    });
    unsubscribers.push(unsubMeta);

    const colsToWatch = staffMode ? STAFF_READ_COLLECTIONS : [...SYNCED_COLLECTIONS, 'staff'];
    colsToWatch.forEach(colName => {
      const u = onSnapshot(collection(db, "stores", uid, colName), { includeMetadataChanges: true }, (snap) => {
        const docs = snap.docs.map(d => { const raw = d.data(); return { ...raw, id: raw.id || d.id }; });
        onUpdate(colName, docs, {
          hasPendingWrites: snap.metadata.hasPendingWrites,
          fromCache: snap.metadata.fromCache
        });
      }, () => {});
      unsubscribers.push(u);
    });
  }
};

const _autoSeededRemoteCols = new Set();
window.subscribeStoreForUid = function(uid, staffMode = true) {
  if (!uid || String(uid).startsWith('google_')) return;
  window.fbBridge.subscribeStore(uid, (colName, docs, meta) => {
    cloudHasPending = meta.hasPendingWrites;
    refreshSyncBadge();
    isApplyingRemote = true;
    if (!staffMode && !meta.fromCache && docs.length === 0 && ['items','vendors','bills'].includes(colName) && Array.isArray(st[colName]) && st[colName].length > 0 && !_autoSeededRemoteCols.has(uid + ':' + colName)) {
      _autoSeededRemoteCols.add(uid + ':' + colName);
      // Only seed records that were NEVER uploaded to cloud before (prevents resurrecting deleted items)
      const unsynced = st[colName].filter(r => r && r.id && !r._clientId);
      if (unsynced.length > 0) {
        const seedDirty = new Set(unsynced.map(r => `${colName}:${r.id}`));
        window.fbBridge.syncRecords(uid, st, seedDirty, [], typeof CLIENT_ID !== 'undefined' ? CLIENT_ID : 'pos').catch(() => {});
      }
    }
    const changed = mergeRemoteRecords(colName, docs, meta);
    if (changed) {
      if (typeof safeWriteLocal === 'function') safeWriteLocal(uid, st);
      else { try { localStorage.setItem(localKey(uid), JSON.stringify(st)); } catch (_) {} }
      if (st.store.setupDone || staffMode) {
        document.getElementById('setup-screen').classList.add('hidden');
        render();
        if (!staffMode && typeof openNewPcCounterPrompt === 'function' && !isCounterConfiguredOnThisPc()) {
          openNewPcCounterPrompt();
        }
      }
      if (typeof updatePcCounterPromptUI === 'function') updatePcCounterPromptUI();
    }
    isApplyingRemote = false;
  }, staffMode);
};

function mergeRemoteRecords(colName, remoteDocs, meta = {}) {
  if (colName === 'settings') {
    if (typeof dirtyRecords !== 'undefined' && dirtyRecords.has('settings:main')) return false;
    const data = remoteDocs[0];
    if (!data || data._clientId === CLIENT_ID) return false;
    if (data.store) {
      const incoming = Object.assign({}, data.store);
      delete incoming.gstApiKey;
      delete incoming.counterCode;
      delete incoming.invSeqMap;
      st.store = Object.assign(st.store, incoming);
      st.store.counterCode = getLocalCounterCode();
    }
    if (Array.isArray(data.priceLists)) st.priceLists = data.priceLists;
    if (Array.isArray(data.compositeItems)) st.compositeItems = data.compositeItems;
    return true;
  }

  if (colName === 'staff') {
    st.salespersons = remoteDocs.map(d => ({
      id: d.staffUid || d.id,
      staffUid: d.staffUid || d.id,
      name: d.name,
      username: d.username,
      email: d.email || '',
      active: d.active !== false
    }));
    return true;
  }

  let changed = false;
  const localArr = st[colName] || [];

  remoteDocs.forEach(rDoc => {
    if (!rDoc || !rDoc.id) return;
    const recKey = `${colName}:${rDoc.id}`;
    const isLocalDirty = typeof dirtyRecords !== 'undefined' && dirtyRecords.has(recKey);
    const isRestoring = typeof forceRestoreKeys !== 'undefined' && forceRestoreKeys.has(recKey);
    const localIdx = localArr.findIndex(x => x.id === rDoc.id);

    if (rDoc.deleted === true) {
      if (isLocalDirty) {
        if (!isRestoring && localIdx !== -1 && rDoc._clientId !== CLIENT_ID && typeof st !== 'undefined' && Array.isArray(st.conflicts)) {
          const detail = 'Remote delete skipped while local unsynced changes are waiting to upload';
          if (!st.conflicts.some(c => c.recordId === rDoc.id && c.collection === colName && c.detail === detail)) {
            st.conflicts.unshift({
              id: genDocId('CNF-'),
              time: new Date().toLocaleTimeString(),
              collection: colName,
              recordId: rDoc.id,
              detail
            });
            changed = true;
          }
        }
        return;
      }
      if (localIdx !== -1) {
        const localTs = localArr[localIdx]._updatedAt || 0;
        const remoteTs = rDoc._deletedAt || rDoc._updatedAt || 0;
        if (remoteTs >= localTs) {
          localArr.splice(localIdx, 1);
          changed = true;
        }
      }
      return;
    }

    if (rDoc._clientId === CLIENT_ID) return;
    if (Array.isArray(deletedRecords) && deletedRecords.some(d => d.colName === colName && d.id === String(rDoc.id))) return;

    if (isLocalDirty) {
      if (!isRestoring && localIdx !== -1 && typeof st !== 'undefined' && Array.isArray(st.conflicts)) {
        const localRec = localArr[localIdx];
        const isInvDup = colName === 'invoices' && rDoc.billUid && localRec.billUid && rDoc.billUid !== localRec.billUid;
        const detail = isInvDup
          ? 'Duplicate invoice number created on another PC while offline — local bill kept; change Counter Code & renumber'
          : 'Remote update skipped while local unsynced edit is waiting to upload';
        if (!st.conflicts.some(c => c.recordId === rDoc.id && c.collection === colName && c.detail === detail)) {
          st.conflicts.unshift({
            id: genDocId('CNF-'),
            time: new Date().toLocaleTimeString(),
            collection: colName,
            recordId: rDoc.id,
            detail
          });
          changed = true;
          if (isInvDup && typeof toast === 'function') {
            toast(`CONFLICT: Invoice ${rDoc.id} also exists from another PC! Local bill kept — check Sync Conflicts.`, 'err');
          }
        }
      }
      return;
    }

    if (localIdx === -1) {
      localArr.unshift(rDoc);
      changed = true;
    } else {
      const localTs = localArr[localIdx]._updatedAt || 0;
      const remoteTs = rDoc._updatedAt || 0;
      if (remoteTs > localTs) {
        if (Math.abs(remoteTs - localTs) < 5000 && localArr[localIdx]._clientId !== rDoc._clientId) {
          st.conflicts.unshift({
            id: genDocId('CNF-'),
            time: new Date().toLocaleTimeString(),
            collection: colName,
            recordId: rDoc.id,
            detail: 'Concurrent update merged from another counter'
          });
        }
        const mergedDoc = Object.assign({}, rDoc);
        if (colName === 'items' && typeof pendingStockDeltas !== 'undefined' && pendingStockDeltas[rDoc.id]) {
          mergedDoc.stock = +(Number(rDoc.stock || 0) + Number(pendingStockDeltas[rDoc.id])).toFixed(2);
        }
        localArr[localIdx] = mergedDoc;
        changed = true;
      }
    }
  });

  st[colName] = localArr;
  return changed;
}

window.hydrateUserSession = function(userObj, verified = false) {
  currentUser = {
    uid: userObj.uid,
    email: userObj.email || '',
    displayName: userObj.displayName || userObj.email || 'Store Owner',
    photoURL: userObj.photoURL || userObj.picture || (currentUser && currentUser.photoURL) || ''
  };
  cloudAuthVerified = verified || !navigator.onLine;
  try { localStorage.setItem(SAVED_USER_KEY, JSON.stringify(currentUser)); } catch (_) {}

  st = loadLocal(currentUser.uid);
  if (!st.store.cashier) st.store.cashier = currentUser.displayName;

  document.getElementById('auth-screen').classList.add('hidden');
  refreshSyncBadge();

  if (!st.store.setupDone) {
    openFirstTimeSetup();
  } else {
    document.getElementById('setup-screen').classList.add('hidden');
    render();
    if (!IS_SALESPERSON_APP && typeof openNewPcCounterPrompt === 'function' && !isCounterConfiguredOnThisPc()) {
      openNewPcCounterPrompt();
    } else {
      focusScan();
    }
  }

  if (verified && !String(userObj.uid).startsWith('google_')) {
    window.subscribeStoreForUid(currentUser.uid, false);
  }
};

(function bootSavedSession() {
  try {
    const cached = JSON.parse(localStorage.getItem(SAVED_USER_KEY) || 'null');
    if (IS_SALESPERSON_APP) {
      document.getElementById("auth-screen").classList.remove("hidden");
      const wrap = document.getElementById("sp-store-code-wrap");
      const savedUid = localStorage.getItem("retail_pos_linked_store_uid") || "";
      if (wrap) wrap.style.display = savedUid ? "none" : "block";
      if (savedUid && document.getElementById("sp-login-store")) document.getElementById("sp-login-store").value = savedUid;
      const ccEl = document.getElementById("sp-login-counter");
      if (ccEl && typeof getLocalCounterCode === 'function') ccEl.value = getLocalCounterCode();
      setAuthMsg("Salesperson Counter App — Sign in with your secured credentials.");
      return;
    }
    if (cached && cached.uid) {
      window.hydrateUserSession(cached, false);
    } else {
      setAuthMsg('Click "Sign in with Google" to continue.');
    }
  } catch (_) {
    setAuthMsg('Click "Sign in with Google" to continue.');
  }
})();

onAuthStateChanged(auth, async (user) => {
  if (user) {
    const isStaffEmail = String(user.email || '').endsWith('@staff.retailpos.local');
    if (isStaffEmail || IS_SALESPERSON_APP) {
      const storeUid = (localStorage.getItem("retail_pos_linked_store_uid") || "").trim();
      if (!storeUid) return;
      try {
        const staffSnap = await getDoc(doc(db, "stores", storeUid, "staff", user.uid));
        if (!staffSnap.exists() || staffSnap.data().active === false) {
          await signOut(auth);
          setAuthMsg('Account disabled by store owner.', true);
          return;
        }
        const sp = staffSnap.data();
        currentUser = { uid: storeUid, email: user.email || '', displayName: sp.name || sp.username, photoURL: '' };
        activeSalesperson = { id: sp.staffUid || user.uid, staffUid: user.uid, name: sp.name, username: sp.username };
        if (typeof saveSpSession === 'function') saveSpSession(activeSalesperson);
        cloudAuthVerified = true;
        st = loadLocal(storeUid);
        st.shell = 'pos';
        if (activePosTab().type === 'invoice') activePosTab().salesperson = sp.name || sp.username;
        document.getElementById('auth-screen').classList.add('hidden');
        document.getElementById('setup-screen').classList.add('hidden');
        refreshSyncBadge();
        render();
        window.subscribeStoreForUid(storeUid, true);
        if (typeof hasPendingSync === 'function' ? hasPendingSync() : dirtyRecords.size > 0) flushDirtyToCloud();
      } catch (err) {
        setAuthMsg(err?.message || 'Staff verification failed', true);
      }
      return;
    }

    cloudAuthVerified = true;
    window.hydrateUserSession(user, true);
    if (typeof hasPendingSync === 'function' ? hasPendingSync() : dirtyRecords.size > 0) flushDirtyToCloud();
  } else {
    const cached = localStorage.getItem(SAVED_USER_KEY);
    if (!cached && !currentUser) {
      document.getElementById('auth-screen').classList.add('hidden');
      document.getElementById('auth-screen').classList.remove('hidden');
      setAuthMsg(IS_SALESPERSON_APP ? 'Sign in with your secured Salesperson credentials.' : 'Click "Sign in with Google" to continue.');
    }
  }
});

window.triggerGoogleSignIn = async function() {
  const btn = document.getElementById('btn-google-login');
  if (btn) btn.disabled = true;
  setAuthMsg('Opening Google Sign-In in your browser...');
  try {
    const res = await window.fbBridge.signInGoogle();
    if (res?.user) {
      window.hydrateUserSession(res.user, !res.localTokenOnly);
      if (res.localTokenOnly) {
        toast('Signed in with Google (Local Store active)', 'ok');
      }
    }
  } catch (err) {
    const errText = err?.message || String(err) || 'Sign-in failed';
    setAuthMsg(errText, true);
    toast('Login failed: ' + errText, 'err');
  } finally {
    if (btn) btn.disabled = false;
  }
};

window.signOutApp = async function() {
  try { localStorage.removeItem(SAVED_USER_KEY); } catch (_) {}
  if (typeof saveSpSession === 'function') saveSpSession(null);
  activeSalesperson = null;
  await window.fbBridge.signOutUser();
  currentUser = null;
  cloudAuthVerified = false;
  st = defaultState();
  document.getElementById('setup-screen').classList.add('hidden');
  document.getElementById('auth-screen').classList.remove('hidden');
  setAuthMsg('Signed out.');
};

window.addEventListener('online', () => {
  refreshSyncBadge();
  if (currentUser && !String(currentUser.uid).startsWith('google_')) {
    toast('Back online — syncing updates to Firestore...', 'ok');
    flushDirtyToCloud();
  }
});
window.addEventListener('offline', () => {
  refreshSyncBadge();
  toast('Offline mode — all changes saved locally', 'warn');
});
