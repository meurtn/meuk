import { initializeApp } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js';
import {
  getFirestore, collection, doc, setDoc, deleteDoc, addDoc,
  onSnapshot, query, orderBy, writeBatch, getDoc, getDocs
} from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js';

// ── CONSTANTS ──────────────────────────────────────────
const FIREBASE_CONFIG = {
  apiKey: "AIzaSyBuNQjjg6RBjyocuCHphv2idB_k94jthUc",
  authDomain: "meuk-12263.firebaseapp.com",
  projectId: "meuk-12263",
  storageBucket: "meuk-12263.firebasestorage.app",
  messagingSenderId: "240842073658",
  appId: "1:240842073658:web:82de50ff0735dd316ff703"
};

const KEY_CL  = 'meuk_cl_v1';
const KEY_DARK = 'meuk_dark';
const KEY_LAST_LOC = 'meuk_last_loc';
const MAX_PHOTOS = 3;
const MAX_IMG_PX = 1920;

// ── STATE ──────────────────────────────────────────────
let db = null;
let DB = { locations: [], items: [], auth: { allowedEmails: [] } };
let currentLocId = null;      // null = root
let editingItemId = null;
let editingLocId = null;
let editingLocParentId = null;
let detailItemId = null;
let _selectedItemLocId = null;
let _pendingPhotos = [];       // { dataUrl, url, publicId }
let _photoUploadIdx = -1;      // which slot is being cropped/replaced
let _locPhotoData = null;      // pending location photo { dataUrl, url, publicId }
let _cropTarget = 'item';      // 'item' | 'location'
let _locPickerContext = null;  // 'item' | 'move' | 'loc-parent'
let _locPickerCurId = null;
let _locPickerExcludeIds = []; // IDs to hide in picker (self + descendants when reparenting)
let _moveItemId = null;
let _galleryLocId = null;
let _confirmCb = null;

// crop state
let _crop = { origSrc:'', rotation:0, x:0, y:0, scale:1, imgW:0, imgH:0, vpW:0, vpH:0 };
let _cropAbort = null;

// ── DARK MODE ──────────────────────────────────────────
function applyDark(on) {
  document.body.classList.toggle('dark', on);
  const btn = document.getElementById('darkBtn');
  if (btn) btn.textContent = on ? '○' : '◑';
}
window.toggleDark = function() {
  const on = !document.body.classList.contains('dark');
  localStorage.setItem(KEY_DARK, on ? '1' : '0');
  applyDark(on);
};
applyDark(localStorage.getItem(KEY_DARK) === '1');

// ── CLOUDINARY SETUP ───────────────────────────────────
window.saveCloudinaryConfig = function() {
  const cloud = document.getElementById('cl_cloudName').value.trim();
  const preset = document.getElementById('cl_uploadPreset').value.trim();
  if (!cloud || !preset) { alert('Vul cloud name en preset in'); return; }
  localStorage.setItem(KEY_CL, JSON.stringify({ cloud, preset }));
  document.getElementById('setupCloudinary').classList.add('hidden');
  startApp();
};

window.skipCloudinary = function() {
  localStorage.setItem(KEY_CL, JSON.stringify({ cloud: '', preset: '' }));
  document.getElementById('setupCloudinary').classList.add('hidden');
  startApp();
};

function getSavedCl() { try { return JSON.parse(localStorage.getItem(KEY_CL)); } catch { return null; } }

// ── FIREBASE CONNECT ───────────────────────────────────
function startApp() {
  try {
    setLoadTxt('Verbinden met Firebase...');
    document.getElementById('loadingOverlay').classList.remove('hidden');
    const app = initializeApp(FIREBASE_CONFIG);
    db = getFirestore(app);
    setSyncStatus('yellow', 'Synchroniseren...');
    listenAll();
  } catch(e) { setLoadTxt('Fout: ' + e.message); }
}

function listenAll() {
  const loaded = { locations: false, items: false };
  function tryReveal() {
    if (loaded.locations && loaded.items) { hideLoading(); setSyncStatus('green', 'Verbonden'); }
  }
  onSnapshot(collection(db, 'locations'), snap => {
    DB.locations = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    loaded.locations = true;
    tryReveal();
    if (_currentView === 'locations') renderLocationsView();
    if (_currentView === 'settings') renderSettings();
  });
  onSnapshot(collection(db, 'items'), snap => {
    DB.items = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    loaded.items = true;
    tryReveal();
    if (_currentView === 'locations') renderLocationsView();
    if (_currentView === 'search' && document.getElementById('searchInput').value) onSearch();
    if (detailItemId && document.getElementById('sheetItemDetail').classList.contains('open')) {
      const item = DB.items.find(x => x.id === detailItemId);
      if (item) drawItemDetail(item);
    }
  });
  // Auth settings (allowed emails)
  getDoc(doc(db, 'settings', 'auth')).then(snap => {
    if (snap.exists()) DB.auth = snap.data();
  });
}

// ── VIEW SWITCHING ─────────────────────────────────────
let _currentView = 'locations';

window.switchView = function(name, el) {
  if (name === _currentView) return;
  document.querySelectorAll('.view').forEach(v => v.classList.remove('active'));
  document.getElementById('view-' + name).classList.add('active');
  document.querySelectorAll('.nav-item').forEach(n => n.classList.remove('active'));
  if (el) el.classList.add('active');
  _currentView = name;
  if (name === 'locations') renderLocationsView();
  if (name === 'settings') renderSettings();
};

// ── LOCATION TREE HELPERS ──────────────────────────────
function getChildren(parentId) {
  return DB.locations
    .filter(l => (l.parentId || null) === (parentId || null))
    .sort((a, b) => (a.order ?? 999) - (b.order ?? 999) || a.name.localeCompare(b.name, 'nl'));
}

function getLocationPath(locId) {
  const path = [];
  let id = locId;
  const seen = new Set();
  while (id && !seen.has(id)) {
    seen.add(id);
    const loc = DB.locations.find(l => l.id === id);
    if (!loc) break;
    path.unshift(loc);
    id = loc.parentId || null;
  }
  return path;
}

function getLocationPathStr(locId) {
  return getLocationPath(locId).map(l => l.name).join(' › ');
}

function getAllDescendantIds(locId) {
  const ids = [locId];
  const children = getChildren(locId);
  for (const c of children) ids.push(...getAllDescendantIds(c.id));
  return ids;
}

function countItems(locId) {
  return DB.items.filter(i => i.locationId === locId).length;
}

function countAllItems(locId) {
  const ids = getAllDescendantIds(locId);
  return DB.items.filter(i => ids.includes(i.locationId)).length;
}

// ── LOCATIONS VIEW ─────────────────────────────────────
function renderLocationsView() {
  renderBreadcrumb();
  const body = document.getElementById('locBody');
  const children = getChildren(currentLocId);
  const items = DB.items.filter(i => i.locationId === currentLocId).sort((a, b) => a.name.localeCompare(b.name, 'nl'));
  let html = '';

  // Sub-locations
  if (children.length) {
    html += `<div class="section-title">Locaties</div>`;
    html += children.map(locCard).join('');
  }

  // Items at this level
  if (items.length) {
    html += `<div class="section-title" style="margin-top:10px">Items (${items.length})</div>`;
    html += items.map(itemRow).join('');
  }

  if (!children.length && !items.length && currentLocId) {
    html += `<div class="empty-state"><div class="empty-title">Leeg</div><div class="empty-sub">Voeg sublocaties of items toe</div></div>`;
  } else if (!children.length && !items.length && !currentLocId) {
    html += `<div style="height:8px"></div>`;
  }

  // Gallery button (only when inside a location)
  if (currentLocId) {
    const photoCnt = items.filter(i => i.photos && i.photos.length).length;
    if (photoCnt > 0) {
      html += `<button class="gallery-btn" onclick="openGallery('${currentLocId}')">Foto-overzicht (${photoCnt} item${photoCnt !== 1 ? 's' : ''} met foto)</button>`;
    }
  }

  body.innerHTML = html;
}

function locCard(loc) {
  const subCnt = getChildren(loc.id).length;
  const itemCnt = countAllItems(loc.id);
  const meta = [subCnt ? `${subCnt} subloc.` : '', itemCnt ? `${itemCnt} item${itemCnt !== 1 ? 's' : ''}` : ''].filter(Boolean).join(' · ') || 'Leeg';
  return `<div class="loc-card">
    <div class="loc-card-body" onclick="navigateTo('${loc.id}')">
      <div class="loc-card-name">${esc(loc.name)}</div>
      <div class="loc-card-meta">${meta}</div>
    </div>
    <div class="loc-card-actions">
      <button class="loc-action-btn" onclick="event.stopPropagation();openLocInfo('${loc.id}')" title="Info">i</button>
      <button class="loc-action-btn" onclick="event.stopPropagation();openAddItemAt('${loc.id}')" title="Item toevoegen">+</button>
    </div>
  </div>`;
}

function itemRow(item) {
  const hasPhoto = item.photos && item.photos.length > 0;
  return `<div class="item-row" onclick="openItemDetail('${item.id}')">
    <div class="item-row-main">
      <div class="item-row-name">${esc(item.name)}</div>
      ${item.description ? `<div class="item-row-desc">${esc(item.description)}</div>` : ''}
    </div>
    ${hasPhoto ? '<div class="item-row-photo-dot" title="Heeft foto"></div>' : ''}
  </div>`;
}

function renderBreadcrumb() {
  const path = getLocationPath(currentLocId);
  const bcEl = document.getElementById('breadcrumb');
  const backBtn = document.getElementById('backBtn');

  if (!path.length) {
    bcEl.innerHTML = `<span class="wordmark small">meuk</span>`;
    backBtn.classList.add('hidden');
    return;
  }

  backBtn.classList.remove('hidden');
  const parts = [{ name: 'meuk', id: null }, ...path];
  bcEl.innerHTML = parts.map((p, i) => {
    const isLast = i === parts.length - 1;
    const sep = i > 0 ? `<span class="bc-sep">›</span>` : '';
    if (isLast) return `${sep}<span class="bc-item">${esc(p.name)}</span>`;
    return `${sep}<span class="bc-item" onclick="navigateTo(${p.id ? `'${p.id}'` : 'null'})">${esc(p.name)}</span>`;
  }).join('');
}

window.navigateTo = function(locId) {
  currentLocId = locId || null;
  renderLocationsView();
  document.getElementById('locBody').scrollTop = 0;
};

window.navigateUp = function() {
  if (!currentLocId) return;
  const loc = DB.locations.find(l => l.id === currentLocId);
  navigateTo(loc ? (loc.parentId || null) : null);
};

// ── LOCATION INFO ──────────────────────────────────────
window.openLocInfo = function(locId) {
  const loc = DB.locations.find(l => l.id === locId);
  if (!loc) return;
  const path = getLocationPathStr(locId);
  const items = DB.items.filter(i => i.locationId === locId);
  const photoCnt = items.filter(i => i.photos && i.photos.length).length;
  const locPhoto = loc.photo ? `<div class="detail-photos" style="margin-bottom:10px"><div class="detail-photo" onclick="openLightbox('${loc.photo.replace(/'/g,"\\'")}')"><img src="${loc.photo}" loading="lazy" alt="${esc(loc.name)}"></div></div>` : '';
  const html = `
    <div style="padding-bottom:4px">
      ${locPhoto}
      <div class="detail-title">${esc(loc.name)}</div>
      <div class="detail-loc-path">${esc(path)}</div>
      ${loc.description ? `<div class="detail-desc">${esc(loc.description)}</div>` : ''}
      <div class="detail-actions">
        <button class="btn btn-primary" onclick="closeAllSheets();openAddItemAt('${locId}')">Item toevoegen</button>
      </div>
      ${photoCnt > 0 ? `<button class="gallery-btn" onclick="closeAllSheets();openGallery('${locId}')">Foto-overzicht (${photoCnt})</button>` : ''}
    </div>`;
  document.getElementById('itemDetailBody').innerHTML = html;
  openSheet('sheetItemDetail');
};

// ── ADD / EDIT ITEM ────────────────────────────────────
window.openAddItem = function() {
  const lastLoc = localStorage.getItem(KEY_LAST_LOC);
  _openItemForm(null, lastLoc || null);
};

window.openAddItemAt = function(locId) {
  _openItemForm(null, locId);
};

function _openItemForm(itemId, preLocId) {
  editingItemId = itemId;
  _pendingPhotos = [];
  _photoUploadIdx = -1;
  _selectedItemLocId = preLocId;

  const isEdit = !!itemId;
  document.getElementById('sheetItemTitle').textContent = isEdit ? 'Item wijzigen' : 'Item toevoegen';

  if (isEdit) {
    const item = DB.items.find(x => x.id === itemId);
    if (!item) return;
    document.getElementById('itemNameInput').value = item.name;
    document.getElementById('itemDescInput').value = item.description || '';
    _selectedItemLocId = item.locationId;
    _pendingPhotos = (item.photos || []).map(p => ({ ...p, isExisting: true }));
  } else {
    document.getElementById('itemNameInput').value = '';
    document.getElementById('itemDescInput').value = '';
  }

  updateItemLocLabel();
  renderPhotoList();
  openSheet('sheetItem');
}

window.openEditItem = function(itemId) {
  closeAllSheets();
  setTimeout(() => _openItemForm(itemId, null), 120);
};

function updateItemLocLabel() {
  const el = document.getElementById('itemLocLabel');
  if (_selectedItemLocId) {
    const path = getLocationPathStr(_selectedItemLocId);
    el.textContent = path || 'Locatie';
    el.classList.add('filled');
  } else {
    el.textContent = 'Kies een locatie...';
    el.classList.remove('filled');
  }
}

window.saveItem = async function() {
  const name = document.getElementById('itemNameInput').value.trim();
  if (!name) { showToast('Voer een naam in'); return; }
  if (!_selectedItemLocId) { showToast('Kies een locatie'); return; }

  const photos = _pendingPhotos.map(p => ({ url: p.url || '', publicId: p.publicId || '' }));
  const data = {
    name,
    description: document.getElementById('itemDescInput').value.trim(),
    locationId: _selectedItemLocId,
    photos,
    updatedAt: Date.now(),
  };

  try {
    setSyncStatus('yellow', 'Opslaan...');
    if (editingItemId) {
      await setDoc(doc(db, 'items', editingItemId), data, { merge: true });
      showToast('Item bijgewerkt');
    } else {
      data.createdAt = Date.now();
      await addDoc(collection(db, 'items'), data);
      showToast('Item toegevoegd');
    }
    localStorage.setItem(KEY_LAST_LOC, _selectedItemLocId);
    closeAllSheets();
  } catch(e) { showToast('Fout: ' + e.message); setSyncStatus('red', 'Fout'); }
};

window.deleteItem = async function() {
  if (!detailItemId) return;
  const item = DB.items.find(x => x.id === detailItemId);
  appConfirm(`"${item?.name}" definitief verwijderen?`, async () => {
    try {
      await deleteDoc(doc(db, 'items', detailItemId));
      closeAllSheets();
      showToast('Item verwijderd');
    } catch(e) { showToast('Fout: ' + e.message); }
  });
};

// ── ITEM DETAIL ────────────────────────────────────────
window.openItemDetail = function(itemId) {
  const item = DB.items.find(x => x.id === itemId);
  if (!item) return;
  detailItemId = itemId;
  drawItemDetail(item);
  openSheet('sheetItemDetail');
};

function drawItemDetail(item) {
  const path = getLocationPathStr(item.locationId);
  const photos = item.photos || [];

  let photosHtml = '';
  if (photos.length) {
    photosHtml = `<div class="detail-photos">${photos.map((p, i) =>
      `<div class="detail-photo" onclick="openLightbox('${p.url}')"><img src="${p.url}" loading="lazy" alt="foto ${i+1}"></div>`
    ).join('')}</div>`;
  }

  document.getElementById('itemDetailBody').innerHTML = `
    <div style="padding-bottom:4px">
      ${photosHtml}
      <div class="detail-title">${esc(item.name)}</div>
      <div class="detail-loc-path">${esc(path)}</div>
      ${item.description ? `<div class="detail-desc">${esc(item.description)}</div>` : ''}
      <div class="detail-actions">
        <button class="btn btn-ghost" onclick="openEditItem('${item.id}')">Wijzigen</button>
        <button class="btn btn-ghost" onclick="openMoveItem('${item.id}')">Verplaatsen</button>
        <button class="btn btn-danger" style="background:var(--red-bg);color:var(--red)" onclick="deleteItem()">Verwijderen</button>
      </div>
    </div>`;
}

// ── LOCATION PICKER ────────────────────────────────────
window.openLocationPicker = function(context) {
  _locPickerContext = context;
  _locPickerCurId = null;
  renderLocPicker();
  openSheet('sheetLocPicker');
};

function renderLocPicker() {
  const parentId = _locPickerCurId;
  const path = getLocationPath(parentId);
  const isLocParent = _locPickerContext === 'loc-parent';
  const allChildren = getChildren(parentId);
  const children = isLocParent
    ? allChildren.filter(l => !_locPickerExcludeIds.includes(l.id))
    : allChildren;

  // Breadcrumb
  const bcEl = document.getElementById('locPickerBc');
  if (path.length) {
    bcEl.innerHTML = `<span class="bc-s-item" onclick="drillLocPicker(null)">meuk</span>` +
      path.map((p, i) => `<span class="bc-s-sep">›</span><span class="bc-s-item" onclick="drillLocPicker(${i < path.length-1 ? `'${p.id}'` : 'null'})">${esc(p.name)}</span>`).join('');
  } else {
    bcEl.innerHTML = '';
  }

  let html = '';

  // "Geen parent" option at root for loc-parent context
  if (isLocParent && !parentId) {
    html += `<button class="loc-pick-current-btn" onclick="selectLocPickerLoc(null)">Geen parent (hoofdlocatie)</button>`;
  }

  // "Select current" button when drilled in
  if (parentId && !_locPickerExcludeIds.includes(parentId)) {
    const cur = DB.locations.find(l => l.id === parentId);
    const label = isLocParent ? `Maak sublocatie van: ${esc(cur?.name || '?')}` : `Kies: ${esc(cur?.name || '?')}`;
    html += `<button class="loc-pick-current-btn" onclick="selectLocPickerLoc('${parentId}')">${label}</button>`;
  }

  if (!children.length && !parentId && !isLocParent) {
    html += `<div class="empty-state"><div class="empty-title">Geen locaties</div><div class="empty-sub">Voeg eerst locaties toe via Instellingen</div></div>`;
  }

  html += children.map(loc => {
    const visibleChildren = isLocParent
      ? getChildren(loc.id).filter(l => !_locPickerExcludeIds.includes(l.id))
      : getChildren(loc.id);
    const hasChildren = visibleChildren.length > 0;
    return `<div class="loc-pick-row">
      <div class="loc-pick-select" onclick="selectLocPickerLoc('${loc.id}')">
        <div class="loc-pick-name">${esc(loc.name)}</div>
        <div class="loc-pick-meta">${countItems(loc.id)} items · ${getChildren(loc.id).length} subloc.</div>
      </div>
      ${hasChildren ? `<button class="loc-pick-drill" onclick="drillLocPicker('${loc.id}')">›</button>` : ''}
    </div>`;
  }).join('');

  document.getElementById('locPickerBody').innerHTML = html;
}

window.drillLocPicker = function(locId) {
  _locPickerCurId = locId;
  renderLocPicker();
};

window.selectLocPickerLoc = function(locId) {
  if (_locPickerContext === 'item') {
    _selectedItemLocId = locId;
    updateItemLocLabel();
    closeLocPicker();
  } else if (_locPickerContext === 'move') {
    doMoveItem(locId);
  } else if (_locPickerContext === 'loc-parent') {
    editingLocParentId = locId;
    renderLocParentLabel();
    closeLocPicker();
  }
};

window.closeLocPicker = function() {
  closeSheet('sheetLocPicker');
};

// ── MOVE ITEM ──────────────────────────────────────────
window.openMoveItem = function(itemId) {
  _moveItemId = itemId;
  _locPickerContext = 'move';
  _locPickerCurId = null;
  renderMoveBody();
  closeSheet('sheetItemDetail');
  setTimeout(() => openSheet('sheetMove'), 120);
};

function renderMoveBody() {
  const parentId = _locPickerCurId;
  const path = getLocationPath(parentId);
  const children = getChildren(parentId);
  const item = DB.items.find(x => x.id === _moveItemId);

  // Breadcrumb
  const bcEl = document.getElementById('moveBc');
  if (path.length) {
    bcEl.innerHTML = `<span class="bc-s-item" onclick="drillMove(null)">meuk</span>` +
      path.map((p, i) => `<span class="bc-s-sep">›</span><span class="bc-s-item" onclick="drillMove(${i < path.length-1 ? `'${p.id}'` : 'null'})">${esc(p.name)}</span>`).join('');
  } else {
    bcEl.innerHTML = '';
  }

  let html = '';
  if (item) html += `<div style="font-size:12px;color:var(--text3);margin-bottom:8px">Verplaatsen: <strong style="color:var(--text)">${esc(item.name)}</strong></div>`;

  if (parentId) {
    const cur = DB.locations.find(l => l.id === parentId);
    html += `<button class="loc-pick-current-btn" onclick="doMoveItem('${parentId}')">Hier plaatsen: ${esc(cur?.name || '?')}</button>`;
  }

  html += children.map(loc => {
    const hasChildren = getChildren(loc.id).length > 0;
    return `<div class="loc-pick-row">
      <div class="loc-pick-select" onclick="doMoveItem('${loc.id}')">
        <div class="loc-pick-name">${esc(loc.name)}</div>
        <div class="loc-pick-meta">${countItems(loc.id)} items · ${getChildren(loc.id).length} subloc.</div>
      </div>
      ${hasChildren ? `<button class="loc-pick-drill" onclick="drillMove('${loc.id}')">›</button>` : ''}
    </div>`;
  }).join('');

  document.getElementById('moveBody').innerHTML = html;
}

window.drillMove = function(locId) {
  _locPickerCurId = locId;
  renderMoveBody();
};

window.doMoveItem = async function(locId) {
  if (!_moveItemId) return;
  try {
    await setDoc(doc(db, 'items', _moveItemId), { locationId: locId, updatedAt: Date.now() }, { merge: true });
    localStorage.setItem(KEY_LAST_LOC, locId);
    closeSheet('sheetMove');
    showToast('Item verplaatst');
  } catch(e) { showToast('Fout: ' + e.message); }
};

// ── PHOTO HANDLING ─────────────────────────────────────
window.triggerCamera = function() {
  if (_pendingPhotos.length >= MAX_PHOTOS) return;
  document.getElementById('photoCameraInput').value = '';
  document.getElementById('photoCameraInput').click();
};

window.triggerGallery = function() {
  if (_pendingPhotos.length >= MAX_PHOTOS) return;
  document.getElementById('photoGalleryInput').value = '';
  document.getElementById('photoGalleryInput').click();
};

window.handlePhotoFile = async function(e) {
  const file = e.target.files[0];
  if (!file) return;
  if (_pendingPhotos.length >= MAX_PHOTOS) { showToast(`Max. ${MAX_PHOTOS} foto's`); return; }
  e.target.value = '';
  _cropTarget = 'item';
  _photoUploadIdx = -1; // new photo
  const dataUrl = await readAndResize(file);
  openCropModal(dataUrl);
};

window.editPhotoAt = function(idx) {
  _cropTarget = 'item';
  _photoUploadIdx = idx;
  const p = _pendingPhotos[idx];
  openCropModal(p.dataUrl || p.url || '');
};

window.removePhotoAt = function(idx) {
  _pendingPhotos.splice(idx, 1);
  renderPhotoList();
};

function renderPhotoList() {
  const list = document.getElementById('photoList');
  const addRow = document.getElementById('photoAddRow');

  list.innerHTML = _pendingPhotos.map((p, i) => {
    const src = p.dataUrl || p.url || '';
    return `<div class="photo-thumb">
      <img src="${src}" onclick="openLightbox('${src}')">
      <div class="photo-thumb-actions">
        <button class="photo-thumb-btn" onclick="editPhotoAt(${i})" title="Bewerken">&#9998;</button>
        <button class="photo-thumb-btn" onclick="removePhotoAt(${i})" title="Verwijderen">&#10005;</button>
      </div>
    </div>`;
  }).join('');

  addRow.style.display = _pendingPhotos.length >= MAX_PHOTOS ? 'none' : 'flex';
  // Disable buttons when max reached
  document.querySelectorAll('.photo-btn').forEach(b => b.disabled = _pendingPhotos.length >= MAX_PHOTOS);
}

function readAndResize(file) {
  return new Promise(resolve => {
    const reader = new FileReader();
    reader.onload = e => {
      const img = new Image();
      img.onload = () => {
        let w = img.naturalWidth, h = img.naturalHeight;
        if (w > MAX_IMG_PX || h > MAX_IMG_PX) {
          const ratio = Math.min(MAX_IMG_PX / w, MAX_IMG_PX / h);
          w = Math.round(w * ratio);
          h = Math.round(h * ratio);
        }
        const canvas = document.createElement('canvas');
        canvas.width = w; canvas.height = h;
        canvas.getContext('2d').drawImage(img, 0, 0, w, h);
        resolve(canvas.toDataURL('image/jpeg', 0.92));
      };
      img.src = e.target.result;
    };
    reader.readAsDataURL(file);
  });
}

// ── CROP MODAL ─────────────────────────────────────────
function openCropModal(src) {
  _crop.origSrc = src;
  _crop.rotation = 0;
  document.getElementById('cropModal').classList.add('open');

  const img = document.getElementById('cropImg');
  img.onload = () => {
    _crop.imgW = img.naturalWidth;
    _crop.imgH = img.naturalHeight;
    setCropViewportAspect();
    resetCropFit();
    setupCropTouch();
  };
  img.src = src;
}

function setCropViewportAspect() {
  const vp = document.getElementById('cropViewport');
  const isSwapped = _crop.rotation === 90 || _crop.rotation === 270;
  const ratio = isSwapped ? _crop.imgH / _crop.imgW : _crop.imgW / _crop.imgH;
  const maxH = Math.round(window.innerHeight * 0.48);
  const w = vp.offsetWidth || 320;
  const h = Math.min(Math.round(w / ratio), maxH);
  vp.style.height = h + 'px';
  _crop.vpW = vp.offsetWidth;
  _crop.vpH = h;
}

function resetCropFit() {
  const isSwapped = _crop.rotation === 90 || _crop.rotation === 270;
  const dispW = isSwapped ? _crop.imgH : _crop.imgW;
  const dispH = isSwapped ? _crop.imgW : _crop.imgH;
  _crop.scale = Math.max(_crop.vpW / dispW, _crop.vpH / dispH);
  _crop.x = (_crop.vpW - dispW * _crop.scale) / 2;
  _crop.y = (_crop.vpH - dispH * _crop.scale) / 2;
  applyCropTransform();
}

function applyCropTransform() {
  const img = document.getElementById('cropImg');
  const vp = document.getElementById('cropViewport');
  const isSwapped = _crop.rotation === 90 || _crop.rotation === 270;
  const dispW = isSwapped ? _crop.imgH : _crop.imgW;
  const dispH = isSwapped ? _crop.imgW : _crop.imgH;

  // Set image display size to natural (will be scaled by CSS transform)
  img.style.width = dispW + 'px';
  img.style.height = dispH + 'px';

  // Build transform: the image is centered, rotated, then positioned
  // For rotation around center, we use a composed transform:
  // 1. translate to desired position
  // 2. For the rotation offset:
  const cx = dispW / 2, cy = dispH / 2;
  const origCx = _crop.imgW / 2, origCy = _crop.imgH / 2;
  let rotTranslate = '';
  if (_crop.rotation === 90) rotTranslate = `translate(${cy}px, ${-cx + dispW}px) `;
  else if (_crop.rotation === 180) rotTranslate = `translate(${dispW}px, ${dispH}px) `;
  else if (_crop.rotation === 270) rotTranslate = `translate(${-cy + dispH}px, ${cx}px) `;

  img.style.width = _crop.imgW + 'px';
  img.style.height = _crop.imgH + 'px';
  img.style.transformOrigin = '0 0';
  img.style.transform = `translate(${_crop.x}px,${_crop.y}px) rotate(${_crop.rotation}deg)`;

  // Adjust for rotation offset so image rotates around its center
  const offX = (dispW - _crop.imgW) / 2;
  const offY = (dispH - _crop.imgH) / 2;
  img.style.transform = `translate(${_crop.x + offX}px,${_crop.y + offY}px) rotate(${_crop.rotation}deg) translate(${-offX}px,${-offY}px)`;
}

function clampCrop() {
  const isSwapped = _crop.rotation === 90 || _crop.rotation === 270;
  const dispW = (isSwapped ? _crop.imgH : _crop.imgW) * _crop.scale;
  const dispH = (isSwapped ? _crop.imgW : _crop.imgH) * _crop.scale;
  const minX = _crop.vpW - dispW, minY = _crop.vpH - dispH;
  _crop.x = Math.min(0, Math.max(minX, _crop.x));
  _crop.y = Math.min(0, Math.max(minY, _crop.y));
}

function setupCropTouch() {
  if (_cropAbort) _cropAbort.abort();
  _cropAbort = new AbortController();
  const sig = _cropAbort.signal;
  const vp = document.getElementById('cropViewport');

  let drag = false, lx = 0, ly = 0;
  vp.addEventListener('mousedown', e => { drag = true; lx = e.clientX; ly = e.clientY; }, { signal: sig });
  window.addEventListener('mousemove', e => {
    if (!drag) return;
    _crop.x += e.clientX - lx; _crop.y += e.clientY - ly;
    lx = e.clientX; ly = e.clientY;
    clampCrop(); applyCropTransform();
  }, { signal: sig });
  window.addEventListener('mouseup', () => drag = false, { signal: sig });

  let startDist = 0, startScale = 1, startX = 0, startY = 0;
  vp.addEventListener('touchstart', e => {
    e.preventDefault();
    if (e.touches.length === 1) { lx = e.touches[0].clientX; ly = e.touches[0].clientY; }
    if (e.touches.length === 2) {
      const dx = e.touches[0].clientX - e.touches[1].clientX;
      const dy = e.touches[0].clientY - e.touches[1].clientY;
      startDist = Math.sqrt(dx*dx + dy*dy);
      startScale = _crop.scale;
      startX = (e.touches[0].clientX + e.touches[1].clientX) / 2;
      startY = (e.touches[0].clientY + e.touches[1].clientY) / 2;
    }
  }, { passive: false, signal: sig });

  vp.addEventListener('touchmove', e => {
    e.preventDefault();
    if (e.touches.length === 1) {
      _crop.x += e.touches[0].clientX - lx;
      _crop.y += e.touches[0].clientY - ly;
      lx = e.touches[0].clientX; ly = e.touches[0].clientY;
      clampCrop(); applyCropTransform();
    }
    if (e.touches.length === 2) {
      const dx = e.touches[0].clientX - e.touches[1].clientX;
      const dy = e.touches[0].clientY - e.touches[1].clientY;
      const dist = Math.sqrt(dx*dx + dy*dy);
      const isSwapped = _crop.rotation === 90 || _crop.rotation === 270;
      const dispW = isSwapped ? _crop.imgH : _crop.imgW;
      const dispH = isSwapped ? _crop.imgW : _crop.imgH;
      const minScale = Math.max(_crop.vpW / dispW, _crop.vpH / dispH);
      _crop.scale = Math.max(minScale, startScale * (dist / startDist));
      clampCrop(); applyCropTransform();
    }
  }, { passive: false, signal: sig });
}

window.rotateCrop = function(deg) {
  _crop.rotation = ((_crop.rotation + deg) % 360 + 360) % 360;
  setCropViewportAspect();
  resetCropFit();
};

window.cancelCrop = function() {
  document.getElementById('cropModal').classList.remove('open');
};

window.confirmCrop = async function() {
  const dataUrl = await getCroppedDataUrl();
  document.getElementById('cropModal').classList.remove('open');

  const cl = getSavedCl();
  let url = dataUrl, publicId = '';

  if (cl && cl.cloud && cl.preset) {
    showToast('Foto uploaden...');
    try {
      const result = await uploadToCloudinary(dataUrl, cl.cloud, cl.preset);
      url = result.url;
      publicId = result.publicId;
    } catch(e) {
      showToast('Upload mislukt, lokaal opgeslagen');
      url = dataUrl;
    }
  }

  const photo = { dataUrl, url, publicId };
  if (_cropTarget === 'location') {
    _locPhotoData = photo;
    renderLocPhotoPreview();
  } else {
    if (_photoUploadIdx >= 0 && _photoUploadIdx < _pendingPhotos.length) {
      _pendingPhotos[_photoUploadIdx] = photo;
    } else {
      _pendingPhotos.push(photo);
    }
    renderPhotoList();
  }
};

async function getCroppedDataUrl() {
  const { rotation, x, y, scale, imgW, imgH, vpW, vpH } = _crop;
  const isSwapped = rotation === 90 || rotation === 270;
  const dispW = isSwapped ? imgH : imgW;
  const dispH = isSwapped ? imgW : imgH;

  // Create rotated canvas
  const rotCanvas = document.createElement('canvas');
  rotCanvas.width = dispW; rotCanvas.height = dispH;
  const rotCtx = rotCanvas.getContext('2d');
  rotCtx.translate(dispW / 2, dispH / 2);
  rotCtx.rotate(rotation * Math.PI / 180);
  rotCtx.drawImage(document.getElementById('cropImg'), -imgW / 2, -imgH / 2);

  // Crop the visible area from the rotated canvas
  const srcX = Math.max(0, -x / scale);
  const srcY = Math.max(0, -y / scale);
  const srcW = Math.min(vpW / scale, dispW - srcX);
  const srcH = Math.min(vpH / scale, dispH - srcY);

  let outW = Math.round(srcW), outH = Math.round(srcH);
  if (outW > MAX_IMG_PX || outH > MAX_IMG_PX) {
    const ratio = Math.min(MAX_IMG_PX / outW, MAX_IMG_PX / outH);
    outW = Math.round(outW * ratio); outH = Math.round(outH * ratio);
  }

  const out = document.createElement('canvas');
  out.width = outW; out.height = outH;
  out.getContext('2d').drawImage(rotCanvas, srcX, srcY, srcW, srcH, 0, 0, outW, outH);
  return out.toDataURL('image/jpeg', 0.82);
}

async function uploadToCloudinary(dataUrl, cloud, preset) {
  const blob = await (await fetch(dataUrl)).blob();
  const fd = new FormData();
  fd.append('file', blob);
  fd.append('upload_preset', preset);
  fd.append('folder', 'meuk');
  const res = await fetch(`https://api.cloudinary.com/v1_1/${cloud}/image/upload`, { method: 'POST', body: fd });
  if (!res.ok) throw new Error('Upload failed');
  const data = await res.json();
  return { url: data.secure_url, publicId: data.public_id };
}

// ── PHOTO GALLERY (lazy load) ──────────────────────────
let _galleryObserver = null;

window.openGallery = function(locId) {
  _galleryLocId = locId;
  const loc = DB.locations.find(l => l.id === locId);
  document.getElementById('galleryTitle').textContent = (loc?.name || 'Items') + ' — Foto\'s';
  document.getElementById('galleryDeep').checked = false;
  refreshGallery();
  openSheet('sheetGallery');
};

window.refreshGallery = function() {
  if (_galleryObserver) { _galleryObserver.disconnect(); _galleryObserver = null; }
  const deep = document.getElementById('galleryDeep').checked;
  const ids = deep ? getAllDescendantIds(_galleryLocId) : [_galleryLocId];
  const photos = [];
  DB.items.filter(i => ids.includes(i.locationId) && i.photos && i.photos.length).forEach(item => {
    item.photos.forEach(p => photos.push({ url: p.url, name: item.name }));
  });

  const body = document.getElementById('galleryBody');
  if (!photos.length) {
    body.innerHTML = `<div class="empty-state"><div class="empty-title">Geen foto's</div></div>`;
    return;
  }

  body.innerHTML = `<div class="gallery-grid">${photos.map(p =>
    `<div class="gallery-cell" onclick="openLightbox('${p.url.replace(/'/g, "\\'")}')">
      <img data-src="${p.url}" alt="${esc(p.name)}" class="lazy-img">
      <div class="gallery-cell-name">${esc(p.name)}</div>
    </div>`
  ).join('')}</div>`;

  // Lazy load
  _galleryObserver = new IntersectionObserver(entries => {
    entries.forEach(entry => {
      if (entry.isIntersecting) {
        const img = entry.target;
        if (img.dataset.src) { img.src = img.dataset.src; img.removeAttribute('data-src'); _galleryObserver.unobserve(img); }
      }
    });
  }, { rootMargin: '120px' });
  document.querySelectorAll('.lazy-img[data-src]').forEach(img => _galleryObserver.observe(img));
};

// ── LOCATION MANAGEMENT ────────────────────────────────
window.openAddLocation = function(parentId) {
  editingLocId = null;
  editingLocParentId = parentId || null;
  _locPhotoData = null;
  document.getElementById('sheetLocTitle').textContent = parentId ? 'Sublocatie toevoegen' : 'Locatie toevoegen';
  document.getElementById('locNameInput').value = '';
  document.getElementById('locDescInput').value = '';
  document.getElementById('deleteLocBtn').style.display = 'none';
  renderLocParentLabel();
  renderLocPhotoPreview();
  openSheet('sheetLocation');
};

window.openEditLocation = function(locId) {
  const loc = DB.locations.find(l => l.id === locId);
  if (!loc) return;
  editingLocId = locId;
  editingLocParentId = loc.parentId || null;
  _locPhotoData = loc.photo ? { url: loc.photo, publicId: loc.photoPublicId || '', dataUrl: loc.photo } : null;
  document.getElementById('sheetLocTitle').textContent = 'Locatie wijzigen';
  document.getElementById('locNameInput').value = loc.name;
  document.getElementById('locDescInput').value = loc.description || '';
  document.getElementById('deleteLocBtn').style.display = 'block';
  renderLocParentLabel();
  renderLocPhotoPreview();
  openSheet('sheetLocation');
};

function renderLocParentLabel() {
  const el = document.getElementById('locParentLabel');
  if (!el) return;
  if (editingLocParentId) {
    const p = DB.locations.find(l => l.id === editingLocParentId);
    el.textContent = p ? getLocationPathStr(editingLocParentId) : 'Geen (hoofdlocatie)';
    el.classList.add('filled');
  } else {
    el.textContent = 'Geen (hoofdlocatie)';
    el.classList.remove('filled');
  }
}

window.openLocParentPicker = function() {
  _locPickerContext = 'loc-parent';
  _locPickerCurId = null;
  // Exclude self and all descendants to prevent circular references
  _locPickerExcludeIds = editingLocId ? getAllDescendantIds(editingLocId) : [];
  renderLocPicker();
  openSheet('sheetLocPicker');
};

function renderLocPhotoPreview() {
  const list = document.getElementById('locPhotoList');
  const addRow = document.getElementById('locPhotoAddRow');
  if (!list) return;
  if (_locPhotoData) {
    const src = _locPhotoData.dataUrl || _locPhotoData.url || '';
    list.innerHTML = `<div class="photo-thumb">
      <img src="${src}" onclick="openLightbox('${src.replace(/'/g, "\\'")}')">
      <div class="photo-thumb-actions">
        <button class="photo-thumb-btn" onclick="editLocPhoto()" title="Bewerken">&#9998;</button>
        <button class="photo-thumb-btn" onclick="removeLocPhoto()" title="Verwijderen">&#10005;</button>
      </div>
    </div>`;
    addRow.style.display = 'none';
  } else {
    list.innerHTML = '';
    addRow.style.display = 'flex';
  }
}

window.triggerLocCamera = function() {
  _cropTarget = 'location';
  document.getElementById('locPhotoCameraInput').value = '';
  document.getElementById('locPhotoCameraInput').click();
};
window.triggerLocGallery = function() {
  _cropTarget = 'location';
  document.getElementById('locPhotoGalleryInput').value = '';
  document.getElementById('locPhotoGalleryInput').click();
};
window.handleLocPhotoFile = async function(e) {
  const file = e.target.files[0];
  if (!file) return;
  e.target.value = '';
  _cropTarget = 'location';
  const dataUrl = await readAndResize(file);
  openCropModal(dataUrl);
};
window.editLocPhoto = function() {
  if (!_locPhotoData) return;
  _cropTarget = 'location';
  openCropModal(_locPhotoData.dataUrl || _locPhotoData.url || '');
};
window.removeLocPhoto = function() {
  _locPhotoData = null;
  renderLocPhotoPreview();
};

window.saveLocation = async function() {
  const name = document.getElementById('locNameInput').value.trim();
  if (!name) { showToast('Voer een naam in'); return; }

  // Handle photo
  let photo = '', photoPublicId = '';
  if (_locPhotoData) {
    photo = _locPhotoData.url || _locPhotoData.dataUrl || '';
    photoPublicId = _locPhotoData.publicId || '';
  }

  const data = {
    name,
    description: document.getElementById('locDescInput').value.trim(),
    parentId: editingLocParentId || null,
    photo,
    photoPublicId,
  };

  try {
    if (editingLocId) {
      await setDoc(doc(db, 'locations', editingLocId), data, { merge: true });
      showToast('Locatie bijgewerkt');
    } else {
      const siblings = getChildren(editingLocParentId);
      data.order = siblings.length;
      await addDoc(collection(db, 'locations'), data);
      showToast('Locatie toegevoegd');
    }
    closeSheet('sheetLocation');
  } catch(e) { showToast('Fout: ' + e.message); }
};

window.moveLocOrder = async function(locId, dir) {
  const loc = DB.locations.find(l => l.id === locId);
  if (!loc) return;
  const siblings = getChildren(loc.parentId || null);
  const idx = siblings.findIndex(s => s.id === locId);
  const swapIdx = idx + dir;
  if (swapIdx < 0 || swapIdx >= siblings.length) return;
  const a = siblings[idx], b = siblings[swapIdx];
  try {
    const batch = writeBatch(db);
    batch.update(doc(db, 'locations', a.id), { order: b.order ?? swapIdx });
    batch.update(doc(db, 'locations', b.id), { order: a.order ?? idx });
    await batch.commit();
  } catch(e) { showToast('Fout: ' + e.message); }
};

window.deleteLocation = function() {
  if (!editingLocId) return;
  const loc = DB.locations.find(l => l.id === editingLocId);
  const childLocs = DB.locations.filter(l => l.parentId === editingLocId);
  const childItems = DB.items.filter(i => i.locationId === editingLocId);
  const total = childLocs.length + childItems.length;
  if (total > 0) {
    const msg = `"${loc?.name}" heeft nog ${childLocs.length > 0 ? childLocs.length + ' sublocatie(s)' : ''}${childLocs.length > 0 && childItems.length > 0 ? ' en ' : ''}${childItems.length > 0 ? childItems.length + ' item(s)' : ''}. Verwijder deze eerst.`;
    showToast(msg);
    return;
  }
  appConfirm(`Locatie "${loc?.name}" verwijderen?`, async () => {
    try {
      await deleteDoc(doc(db, 'locations', editingLocId));
      closeSheet('sheetLocation');
      if (currentLocId === editingLocId) navigateTo(null);
      showToast('Locatie verwijderd');
    } catch(e) { showToast('Fout: ' + e.message); }
  });
};

// ── SEARCH ─────────────────────────────────────────────
window.onSearch = function() {
  const q = document.getElementById('searchInput').value;
  const clr = document.getElementById('searchClear');
  clr.classList.toggle('hidden', !q);
  if (!q) {
    document.getElementById('searchBody').innerHTML = `<div class="empty-state"><div class="empty-title">Typ een zoekterm</div><div class="empty-sub">Zoek op naam of omschrijving</div></div>`;
    return;
  }
  const ql = q.toLowerCase();
  const results = DB.items.filter(i =>
    i.name.toLowerCase().includes(ql) || (i.description || '').toLowerCase().includes(ql)
  ).sort((a, b) => a.name.localeCompare(b.name, 'nl'));

  if (!results.length) {
    document.getElementById('searchBody').innerHTML = `<div class="empty-state"><div class="empty-title">Niets gevonden</div><div class="empty-sub">Probeer een andere zoekterm</div></div>`;
    return;
  }

  document.getElementById('searchBody').innerHTML = results.map(item => {
    const path = getLocationPath(item.locationId);
    const pathHtml = path.map(p => `<span>${esc(p.name)}</span>`).join(' <span style="color:var(--text3)">›</span> ');
    const nameHl = highlight(item.name, q);
    const descHl = item.description ? highlight(item.description.substring(0, 80), q) : '';
    return `<div class="search-result-item" onclick="goToSearchResult('${item.id}')">
      <div class="search-result-name">${nameHl}</div>
      <div class="search-result-path">${pathHtml}</div>
      ${descHl ? `<div class="search-result-desc">${descHl}</div>` : ''}
    </div>`;
  }).join('');
};

window.clearSearch = function() {
  document.getElementById('searchInput').value = '';
  onSearch();
  document.getElementById('searchInput').focus();
};

window.goToSearchResult = function(itemId) {
  const item = DB.items.find(x => x.id === itemId);
  if (!item) return;
  // Navigate to location first, then open detail
  currentLocId = item.locationId;
  switchView('locations', document.getElementById('nav-locations'));
  setTimeout(() => openItemDetail(itemId), 80);
};

function highlight(text, query) {
  if (!query) return esc(text);
  const regex = new RegExp('(' + escRegex(query) + ')', 'gi');
  return esc(text).replace(regex, '<mark>$1</mark>');
}

function escRegex(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

// ── SETTINGS ───────────────────────────────────────────
function renderSettings() {
  const cl = getSavedCl();
  const cloudStatus = cl && cl.cloud ? `Cloud: ${cl.cloud}` : 'Niet ingesteld';

  // Location tree
  function treeItem(loc, depth) {
    const siblings = getChildren(loc.parentId || null);
    const idx = siblings.findIndex(s => s.id === loc.id);
    const isFirst = idx === 0, isLast = idx === siblings.length - 1;
    const pad = depth * 12;
    const childCount = getChildren(loc.id).length;
    const itemCount = countItems(loc.id);
    const meta = [childCount ? `${childCount} sub` : '', itemCount ? `${itemCount} items` : ''].filter(Boolean).join(' · ') || 'Leeg';
    return `
      <div class="loc-tree-item">
        <div class="loc-tree-indent" style="width:${pad}px;flex-shrink:0"></div>
        <div class="loc-tree-order-btns">
          <button class="loc-tree-order-btn" onclick="moveLocOrder('${loc.id}',-1)" ${isFirst ? 'disabled' : ''}>&#9650;</button>
          <button class="loc-tree-order-btn" onclick="moveLocOrder('${loc.id}',1)" ${isLast ? 'disabled' : ''}>&#9660;</button>
        </div>
        <div class="loc-tree-body">
          <div class="loc-tree-name">${esc(loc.name)}</div>
          <div class="loc-tree-meta">${meta}</div>
        </div>
        <div class="loc-tree-actions">
          <button class="loc-tree-btn" onclick="openAddLocation('${loc.id}')" title="Sublocatie toevoegen">+</button>
          <button class="loc-tree-btn" onclick="openEditLocation('${loc.id}')" title="Wijzigen">&#9998;</button>
          <button class="loc-tree-btn danger" onclick="deleteLocationDirect('${loc.id}')" title="Verwijderen">&#10005;</button>
        </div>
      </div>
      ${getChildren(loc.id).map(c => treeItem(c, depth + 1)).join('')}
    `;
  }

  const rootLocs = getChildren(null);
  const treeHtml = rootLocs.length
    ? rootLocs.map(l => treeItem(l, 0)).join('')
    : `<div class="empty-state"><div class="empty-title">Geen locaties</div></div>`;

  // Auth emails
  const emails = (DB.auth && DB.auth.allowedEmails) ? DB.auth.allowedEmails : ['mrodenhuis@gmail.com'];
  const emailsHtml = emails.map(email =>
    `<div class="tag-row"><div class="tag-row-label">${esc(email)}</div><button class="tag-row-remove" onclick="removeEmail('${esc(email)}')">&#10005;</button></div>`
  ).join('');

  document.getElementById('settingsBody').innerHTML = `
    <div class="settings-section">
      <div class="settings-group-title">Locaties beheren</div>
      ${treeHtml}
      <button class="add-sub-row" onclick="openAddLocation(null)"><span style="font-weight:700">+</span><span>Hoofdlocatie toevoegen</span></button>
    </div>
    <div class="settings-section">
      <div class="settings-group-title">Toegang</div>
      ${emailsHtml}
      <div style="display:flex;gap:7px;margin-top:5px">
        <input class="form-input" id="newEmailInput" placeholder="naam@voorbeeld.nl" style="flex:1;font-size:13px">
        <button class="btn btn-primary" style="width:auto;padding:9px 14px" onclick="addEmail()">+</button>
      </div>
      <div style="font-size:11px;color:var(--text3);margin-top:6px">Google-authenticatie is voorbereid maar nog niet actief. Alle bovenstaande adressen krijgen toegang zodra authenticatie wordt ingeschakeld.</div>
    </div>
    <div class="settings-section">
      <div class="settings-group-title">Foto-opslag (Cloudinary)</div>
      <div class="settings-row" onclick="resetCloudinary()">
        <div class="settings-row-left"><div class="settings-row-label">${cloudStatus}</div></div>
        <div class="settings-chevron">&#8250;</div>
      </div>
    </div>
    <div class="settings-section">
      <div class="settings-group-title">Data</div>
      <div class="settings-row" onclick="exportData()">
        <div class="settings-row-left"><div class="settings-row-label">Export backup (JSON)</div></div>
        <div class="settings-chevron">&#8250;</div>
      </div>
    </div>
    <div style="text-align:center;padding:16px 0 8px;font-size:11px;color:var(--text3)">meuk v1.0</div>
  `;
}

window.deleteLocationDirect = function(locId) {
  const loc = DB.locations.find(l => l.id === locId);
  const childLocs = DB.locations.filter(l => l.parentId === locId);
  const childItems = DB.items.filter(i => i.locationId === locId);
  const total = childLocs.length + childItems.length;
  if (total > 0) {
    let details = [];
    if (childLocs.length) details.push(childLocs.map(l => `• ${l.name} (locatie)`).join('\n'));
    if (childItems.length) details.push(childItems.map(i => `• ${i.name} (item)`).join('\n'));
    showToast(`Eerst ${total} gekoppelde item(s) verwijderen`);
    return;
  }
  appConfirm(`Locatie "${loc?.name}" verwijderen?`, async () => {
    try { await deleteDoc(doc(db, 'locations', locId)); showToast('Locatie verwijderd'); }
    catch(e) { showToast('Fout: ' + e.message); }
  });
};

window.addEmail = async function() {
  const input = document.getElementById('newEmailInput');
  const email = input.value.trim().toLowerCase();
  if (!email || !email.includes('@')) { showToast('Ongeldig e-mailadres'); return; }
  const current = (DB.auth && DB.auth.allowedEmails) ? [...DB.auth.allowedEmails] : [];
  if (current.includes(email)) { showToast('Al in de lijst'); return; }
  current.push(email);
  try {
    await setDoc(doc(db, 'settings', 'auth'), { allowedEmails: current }, { merge: true });
    DB.auth = { allowedEmails: current };
    input.value = '';
    renderSettings();
    showToast('Toegevoegd');
  } catch(e) { showToast('Fout: ' + e.message); }
};

window.removeEmail = async function(email) {
  const current = (DB.auth && DB.auth.allowedEmails) ? [...DB.auth.allowedEmails] : [];
  const updated = current.filter(e => e !== email);
  try {
    await setDoc(doc(db, 'settings', 'auth'), { allowedEmails: updated }, { merge: true });
    DB.auth = { allowedEmails: updated };
    renderSettings();
  } catch(e) { showToast('Fout: ' + e.message); }
};

window.resetCloudinary = function() {
  appConfirm('Cloudinary config opnieuw instellen?', () => {
    localStorage.removeItem(KEY_CL);
    location.reload();
  }, { okLabel: 'Opnieuw instellen', okDanger: false });
};

window.resetFirebase = function() {
  appConfirm('Firebase config resetten? De app herlaadt.', () => {
    localStorage.removeItem(KEY_FB);
    localStorage.removeItem(KEY_CL);
    location.reload();
  }, { okLabel: 'Resetten', okDanger: true });
};

window.exportData = function() {
  const blob = new Blob([JSON.stringify({ locations: DB.locations, items: DB.items }, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `meuk-backup-${new Date().toISOString().slice(0,10)}.json`;
  a.click();
  showToast('Geëxporteerd');
};

// ── LIGHTBOX ───────────────────────────────────────────
window.openLightbox = function(src) {
  document.getElementById('lightboxImg').src = src;
  document.getElementById('lightbox').classList.add('open');
};
window.closeLightbox = function() {
  document.getElementById('lightbox').classList.remove('open');
  document.getElementById('lightboxImg').src = '';
};

// ── CONFIRM DIALOG ─────────────────────────────────────
window.appConfirm = function(msg, onOk, { okLabel = 'Verwijderen', okDanger = true } = {}) {
  document.getElementById('confirmMsg').textContent = msg;
  const btn = document.getElementById('confirmOkBtn');
  btn.textContent = okLabel;
  btn.className = 'btn ' + (okDanger ? 'btn-danger' : 'btn-primary');
  btn.style.cssText = 'margin:0;font-size:13px;padding:10px';
  _confirmCb = onOk;
  document.getElementById('confirmDialog').classList.add('open');
};
window.confirmOk = function() {
  document.getElementById('confirmDialog').classList.remove('open');
  if (_confirmCb) { _confirmCb(); _confirmCb = null; }
};
window.confirmCancel = function() {
  document.getElementById('confirmDialog').classList.remove('open');
  _confirmCb = null;
};

// ── SHEETS ─────────────────────────────────────────────
window.openSheet = function(id) {
  document.getElementById('overlay').classList.add('open');
  document.getElementById(id).classList.add('open');
};
window.closeSheet = function(id) {
  document.getElementById(id).classList.remove('open');
  // remove overlay if no sheets are open
  const anyOpen = document.querySelectorAll('.sheet.open').length > 0;
  if (!anyOpen) document.getElementById('overlay').classList.remove('open');
};
window.closeAllSheets = function() {
  document.querySelectorAll('.sheet').forEach(s => s.classList.remove('open'));
  document.getElementById('overlay').classList.remove('open');
  detailItemId = null;
};

// ── UTILS ──────────────────────────────────────────────
window.showToast = function(msg) {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(t._timer);
  t._timer = setTimeout(() => t.classList.remove('show'), 2800);
};

function setSyncStatus(c, t) { /* status tracked internally, badge removed from UI */ }

function setLoadTxt(t) { const el = document.getElementById('loadingText'); if (el) el.textContent = t; }

function hideLoading() {
  const el = document.getElementById('loadingOverlay');
  el.classList.add('hidden');
  setTimeout(() => el.style.display = 'none', 350);
  renderLocationsView();
}

function esc(s) {
  if (!s) return '';
  return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;');
}

// ── TOUCH SCROLL LOCK ──────────────────────────────────
document.addEventListener('touchmove', e => {
  if (e.target.closest('.sheet-body, .view-body, .crop-viewport, .setup-screen, .setup-card')) return;
  e.preventDefault();
}, { passive: false });

// ── STARTUP ────────────────────────────────────────────
const savedCl = getSavedCl();
if (!savedCl) {
  document.getElementById('loadingOverlay').classList.add('hidden');
  document.getElementById('setupCloudinary').classList.remove('hidden');
} else {
  startApp();
}
