'use strict';

(() => {
  const $ = (sel) => document.querySelector(sel);
  const state = {
    me: null,
    categories: [],
    position: null, // { lat, lng, accuracy, t }
    reports: [],
    trackQueue: JSON.parse(localStorage.getItem('ketrag_track_queue') || '[]'),
    lastTrackPoint: null,
  };

  async function api(path, opts = {}) {
    const res = await fetch(path, {
      credentials: 'same-origin',
      ...opts,
      headers: opts.body && !(opts.body instanceof FormData) ? { 'Content-Type': 'application/json' } : undefined,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      if (res.status === 401 && path !== '/api/login') showAuth();
      throw new Error(data.error || 'Unbekannter Fehler.');
    }
    return data;
  }

  function esc(s) {
    return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function fmtDate(iso) {
    const d = new Date(iso.endsWith('Z') || iso.includes('T') ? iso : iso.replace(' ', 'T') + 'Z');
    return d.toLocaleString('de-CH', { dateStyle: 'short', timeStyle: 'short' });
  }

  // ---------- Anmeldung ----------
  let authMode = 'login';
  function setAuthMode(mode) {
    authMode = mode;
    $('#tab-login').setAttribute('aria-selected', mode === 'login');
    $('#tab-register').setAttribute('aria-selected', mode === 'register');
    document.querySelectorAll('.reg-only').forEach((el) => {
      el.hidden = mode !== 'register' || (el.classList.contains('invite-only') && !state.inviteRequired);
    });
    $('#auth-form').password.autocomplete = mode === 'register' ? 'new-password' : 'current-password';
    $('#auth-submit').textContent = mode === 'register' ? 'Konto erstellen' : 'Anmelden';
    $('#auth-error').textContent = '';
  }
  $('#tab-login').onclick = () => setAuthMode('login');
  $('#tab-register').onclick = () => setAuthMode('register');

  $('#auth-form').onsubmit = async (e) => {
    e.preventDefault();
    const f = e.target;
    const body = { email: f.email.value, password: f.password.value };
    if (authMode === 'register') Object.assign(body, { name: f.name.value, invite: f.invite.value });
    $('#auth-submit').disabled = true;
    try {
      await api(authMode === 'register' ? '/api/register' : '/api/login', { method: 'POST', body: JSON.stringify(body) });
      f.reset();
      await boot();
    } catch (err) {
      $('#auth-error').textContent = err.message;
    } finally {
      $('#auth-submit').disabled = false;
    }
  };

  function showAuth() {
    $('#main').hidden = true;
    $('#auth').hidden = false;
    setAuthMode(authMode);
  }

  // ---------- Karte ----------
  let map, meMarker, meAccuracy, trackLine, reportLayer;
  let followMe = true;

  function initMap() {
    if (map) return;
    map = L.map('map', { zoomControl: true }).setView([47.04, 9.07], 13); // Glarus als Start

    const osm = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
    });
    const swisstopo = L.tileLayer('https://wmts.geo.admin.ch/1.0.0/ch.swisstopo.pixelkarte-farbe/default/current/3857/{z}/{x}/{y}.jpeg', {
      maxZoom: 19,
      attribution: '&copy; <a href="https://www.swisstopo.admin.ch/">swisstopo</a>',
    });
    const luftbild = L.tileLayer('https://wmts.geo.admin.ch/1.0.0/ch.swisstopo.swissimage/default/current/3857/{z}/{x}/{y}.jpeg', {
      maxZoom: 20,
      attribution: '&copy; <a href="https://www.swisstopo.admin.ch/">swisstopo</a>',
    });
    const wanderwege = L.tileLayer('https://wmts.geo.admin.ch/1.0.0/ch.swisstopo.swisstlm3d-wanderwege/default/current/3857/{z}/{x}/{y}.png', {
      maxZoom: 19,
      opacity: 0.8,
      attribution: '&copy; swisstopo',
    });
    osm.addTo(map);
    L.control.layers(
      { 'OpenStreetMap': osm, 'Landeskarte (swisstopo)': swisstopo, 'Luftbild (swisstopo)': luftbild },
      { 'Wanderwege': wanderwege },
      { position: 'topright' },
    ).addTo(map);
    L.control.scale({ imperial: false }).addTo(map);

    trackLine = L.polyline([], { color: '#2b6cd4', weight: 4, opacity: 0.7 }).addTo(map);
    reportLayer = L.layerGroup().addTo(map);

    map.on('dragstart', () => { followMe = false; });
  }

  // ---------- Position ----------
  function setGpsStatus(text, cls) {
    const el = $('#gps-status');
    el.textContent = text;
    el.className = 'gps-status ' + (cls || '');
  }

  function startGeolocation() {
    if (!('geolocation' in navigator)) {
      setGpsStatus('Dieses Gerät kann die Position nicht bestimmen.', 'warn');
      return;
    }
    navigator.geolocation.watchPosition(onPosition, (err) => {
      const msg = err.code === 1
        ? 'Standortzugriff verweigert. Bitte in den Browser-Einstellungen erlauben.'
        : 'Position nicht verfügbar.';
      setGpsStatus(msg, 'warn');
    }, { enableHighAccuracy: true, maximumAge: 5000, timeout: 30000 });
  }

  function onPosition(pos) {
    const p = {
      lat: pos.coords.latitude,
      lng: pos.coords.longitude,
      accuracy: Math.round(pos.coords.accuracy),
      t: new Date(pos.timestamp).toISOString(),
    };
    const first = !state.position;
    state.position = p;
    const ll = [p.lat, p.lng];
    if (!meMarker) {
      meAccuracy = L.circle(ll, { radius: p.accuracy, color: '#2b6cd4', weight: 1, fillOpacity: 0.1 }).addTo(map);
      meMarker = L.circleMarker(ll, { radius: 8, color: '#fff', weight: 3, fillColor: '#2b6cd4', fillOpacity: 1 }).addTo(map);
      meMarker.bindTooltip('Meine Position');
    } else {
      meMarker.setLatLng(ll);
      meAccuracy.setLatLng(ll).setRadius(p.accuracy);
    }
    if (first) map.setView(ll, 17);
    else if (followMe) map.panTo(ll);
    setGpsStatus(p.accuracy > 50 ? `Ungenaue Position (± ${p.accuracy} m)` : '', p.accuracy > 50 ? 'warn' : 'ok');
    updateReportPos();
    maybeRecordTrack(p);
  }

  $('#locate-btn').onclick = () => {
    followMe = true;
    if (state.position) map.setView([state.position.lat, state.position.lng], Math.max(map.getZoom(), 17));
  };

  // ---------- Spur ----------
  function distance(a, b) {
    const R = 6371000, toRad = Math.PI / 180;
    const dLat = (b.lat - a.lat) * toRad, dLng = (b.lng - a.lng) * toRad;
    const x = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * toRad) * Math.cos(b.lat * toRad) * Math.sin(dLng / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(x));
  }

  function maybeRecordTrack(p) {
    if (!$('#track-toggle').checked || p.accuracy > 100) return;
    const last = state.lastTrackPoint;
    if (last && distance(last, p) < 10 && Date.parse(p.t) - Date.parse(last.t) < 60000) return;
    state.lastTrackPoint = p;
    state.trackQueue.push(p);
    localStorage.setItem('ketrag_track_queue', JSON.stringify(state.trackQueue));
    trackLine.addLatLng([p.lat, p.lng]);
  }

  async function flushTrack() {
    if (!state.trackQueue.length || !state.me) return;
    const batch = state.trackQueue.slice(0, 500);
    try {
      await api('/api/track', { method: 'POST', body: JSON.stringify({ points: batch }) });
      state.trackQueue = state.trackQueue.slice(batch.length);
      localStorage.setItem('ketrag_track_queue', JSON.stringify(state.trackQueue));
    } catch { /* offline: später erneut versuchen */ }
  }
  setInterval(flushTrack, 15000);
  window.addEventListener('online', flushTrack);
  document.addEventListener('visibilitychange', () => { if (document.hidden) flushTrack(); });

  async function loadTrack() {
    const pts = await api('/api/track?hours=24');
    const queued = state.trackQueue.map((p) => [p.lat, p.lng]);
    trackLine.setLatLngs(pts.map((p) => [p.lat, p.lng]).concat(queued));
  }

  const toggle = $('#track-toggle');
  toggle.checked = localStorage.getItem('ketrag_track_on') === '1';
  toggle.onchange = () => {
    localStorage.setItem('ketrag_track_on', toggle.checked ? '1' : '0');
    if (toggle.checked && state.position) maybeRecordTrack(state.position);
  };

  // ---------- Meldungen ----------
  function reportIcon(r) {
    return L.divIcon({
      className: '',
      html: `<div class="report-marker${r.status === 'erledigt' ? ' done' : ''}"><span>!</span></div>`,
      iconSize: [30, 30],
      iconAnchor: [15, 30],
      popupAnchor: [0, -28],
    });
  }

  function popupHtml(r) {
    const canEdit = state.me && (state.me.id === r.user_id || state.me.is_admin);
    const done = r.status === 'erledigt';
    return `<div class="popup">
      <h3>${esc(r.category)} <span class="badge${done ? ' done' : ''}">${esc(r.status)}</span></h3>
      ${r.photo_url ? `<a href="${esc(r.photo_url)}" target="_blank" rel="noopener"><img src="${esc(r.photo_url)}" alt="Foto der Meldung" loading="lazy"></a>` : ''}
      ${r.description ? `<p>${esc(r.description)}</p>` : ''}
      <p class="muted">${esc(r.user_name)}, ${esc(fmtDate(r.created_at))}${r.accuracy ? ` · ± ${Math.round(r.accuracy)} m` : ''}</p>
      ${canEdit ? `<div class="actions">
        <button type="button" data-act="status" data-id="${r.id}" data-status="${done ? 'offen' : 'erledigt'}">${done ? 'Wieder öffnen' : 'Als erledigt markieren'}</button>
        <button type="button" data-act="delete" data-id="${r.id}">Löschen</button>
      </div>` : ''}
    </div>`;
  }

  function renderReports() {
    reportLayer.clearLayers();
    const hideDone = $('#hide-done').checked;
    for (const r of state.reports) {
      if (hideDone && r.status === 'erledigt') continue;
      L.marker([r.lat, r.lng], { icon: reportIcon(r), title: r.category })
        .bindPopup(() => popupHtml(r), { maxWidth: 280 })
        .addTo(reportLayer);
    }
  }

  async function loadReports() {
    state.reports = await api('/api/reports');
    renderReports();
  }

  document.addEventListener('click', async (e) => {
    const btn = e.target.closest('.popup button[data-act]');
    if (!btn) return;
    const id = btn.dataset.id;
    try {
      if (btn.dataset.act === 'status') {
        await api(`/api/reports/${id}`, { method: 'PATCH', body: JSON.stringify({ status: btn.dataset.status }) });
      } else if (btn.dataset.act === 'delete') {
        if (!confirm('Meldung wirklich löschen?')) return;
        await api(`/api/reports/${id}`, { method: 'DELETE' });
      }
      map.closePopup();
      await loadReports();
    } catch (err) {
      alert(err.message);
    }
  });

  // ---------- Meldung erfassen ----------
  const form = $('#report-form');

  function updateReportPos() {
    if (form.hidden) return;
    const p = state.position;
    $('#report-pos').textContent = p
      ? `Position: ${p.lat.toFixed(5)}, ${p.lng.toFixed(5)} (± ${p.accuracy} m)`
      : 'Position wird noch gesucht …';
    $('#report-submit').disabled = !p;
  }

  function closeSheets() {
    document.querySelectorAll('.sheet').forEach((s) => { s.hidden = true; });
  }
  document.querySelectorAll('.close-sheet').forEach((b) => { b.onclick = closeSheets; });

  $('#report-btn').onclick = () => {
    closeSheets();
    form.reset();
    $('#photo-preview').hidden = true;
    $('#report-error').textContent = '';
    form.hidden = false;
    updateReportPos();
  };

  $('#photo').onchange = () => {
    const file = $('#photo').files[0];
    const img = $('#photo-preview');
    if (!file) { img.hidden = true; return; }
    img.src = URL.createObjectURL(file);
    img.hidden = false;
  };

  // Foto verkleinern, damit es auch mit schwachem Netz schnell hochlädt.
  async function shrinkImage(file, maxSize = 1600) {
    try {
      const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
      const scale = Math.min(1, maxSize / Math.max(bmp.width, bmp.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(bmp.width * scale);
      canvas.height = Math.round(bmp.height * scale);
      canvas.getContext('2d').drawImage(bmp, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise((res) => canvas.toBlob(res, 'image/jpeg', 0.82));
      return blob || file;
    } catch {
      return file;
    }
  }

  form.onsubmit = async (e) => {
    e.preventDefault();
    const p = state.position;
    if (!p) return;
    const fd = new FormData();
    fd.append('lat', p.lat);
    fd.append('lng', p.lng);
    fd.append('accuracy', p.accuracy);
    fd.append('category', form.category.value);
    fd.append('description', form.description.value);
    const file = $('#photo').files[0];
    $('#report-submit').disabled = true;
    $('#report-submit').textContent = 'Speichern …';
    try {
      if (file) fd.append('photo', await shrinkImage(file), 'foto.jpg');
      await api('/api/reports', { method: 'POST', body: fd });
      closeSheets();
      await loadReports();
    } catch (err) {
      $('#report-error').textContent = err.message;
    } finally {
      $('#report-submit').disabled = false;
      $('#report-submit').textContent = 'Speichern';
    }
  };

  // ---------- Menü ----------
  $('#menu-btn').onclick = () => {
    const open = $('#menu').hidden;
    closeSheets();
    $('#menu').hidden = !open;
  };
  $('#hide-done').onchange = renderReports;
  $('#logout').onclick = async () => {
    await flushTrack();
    await api('/api/logout', { method: 'POST' }).catch(() => {});
    state.me = null;
    closeSheets();
    showAuth();
  };
  $('#clear-track').onclick = async () => {
    if (!confirm('Die ganze aufgezeichnete Spur löschen?')) return;
    state.trackQueue = [];
    localStorage.setItem('ketrag_track_queue', '[]');
    await api('/api/track', { method: 'DELETE' });
    trackLine.setLatLngs([]);
    closeSheets();
  };

  // ---------- Start ----------
  let geoStarted = false;
  async function boot() {
    const data = await api('/api/me');
    state.me = data.user;
    state.categories = data.categories;
    state.inviteRequired = data.inviteRequired;
    if (!state.me) return showAuth();

    $('#auth').hidden = true;
    $('#main').hidden = false;
    $('#menu-user').textContent = `Angemeldet als ${state.me.name} (${state.me.email})`;
    $('#category').innerHTML = state.categories.map((c) => `<option>${esc(c)}</option>`).join('');
    initMap();
    map.invalidateSize();
    if (!geoStarted) { geoStarted = true; startGeolocation(); }
    await Promise.all([loadReports(), loadTrack()]);
    flushTrack();
  }

  setInterval(() => { if (state.me && !document.hidden) loadReports().catch(() => {}); }, 60000);
  boot().catch((err) => { console.error(err); showAuth(); });
})();
