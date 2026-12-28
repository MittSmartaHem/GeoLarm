/* GeoLarm – larmar när du närmar dig en plats, på avstånd eller på tid före ankomst.
 * Samma kod körs i webbläsaren (PWA) och i Android-appen (Capacitor).
 * I Android-appen används en förgrundstjänst för position så att larmet fungerar med släckt skärm.
 * Inga konton: allt sparas lokalt i enheten (localStorage). Platser kan flyttas med JSON-export.
 */
(function () {
  'use strict';

  // ---------- Plattform ----------
  const Cap = window.Capacitor;
  const isNative = !!(Cap && typeof Cap.isNativePlatform === 'function' && Cap.isNativePlatform());
  if (isNative && typeof Cap.registerPlugin !== 'function') {
    document.body.insertAdjacentHTML('afterbegin', '<p class="note">GeoLarm: Capacitor core missing / saknas. Reinstall the latest version.</p>');
    throw new Error('Capacitor core saknas');
  }
  const BgGeo = isNative ? Cap.registerPlugin('BackgroundGeolocation') : null;
  const LocalNotif = isNative ? Cap.registerPlugin('LocalNotifications') : null;
  const AlarmSound = isNative ? Cap.registerPlugin('AlarmSound') : null;
  const ShareReceiver = isNative ? Cap.registerPlugin('ShareReceiver') : null;
  const Shortcuts = isNative ? Cap.registerPlugin('Shortcuts') : null;
  const StatusBar = isNative ? Cap.registerPlugin('StatusBar') : null;
  const CapHttp = isNative ? ((window.capacitorExports && window.capacitorExports.CapacitorHttp) || Cap.registerPlugin('CapacitorHttp')) : null;

  const VERSION = window.GEOLARM_VERSION || 'dev';
  const ALARM_CHANNEL = 'geolarm-alarm-v1';
  const ALARM_REPEATS = 24;           // antal upprepade notiser (native) om larmet inte stängs av
  const ALARM_REPEAT_MS = 5000;
  const MAX_TRIGGER_ACCURACY = 1000;  // ignorera mycket osäkra positioner när vi avgör om larmet ska gå
  const TIME_MODE_SAFETY_M = 300;     // tidsläget larmar alltid senast så här nära platsen
  const RAMP_SECONDS = 30;            // stigande volym: full volym efter så här många sekunder
  // Batterisparläge: hur ofta positionen läses beroende på hur långt det är kvar till larmpunkten
  const RATE_TIERS = [
    { above: 15000, interval: 60000, priority: 'balanced' },
    { above: 4000, interval: 20000, priority: 'balanced' },
    { above: 1500, interval: 8000, priority: 'high' },
    { above: -Infinity, interval: 1000, priority: 'high' },
  ];
  const DETOUR_FACTOR = 1.3;          // vägavstånd ≈ fågelvägen × 1,3 om rutt saknas
  const ROUTE_URL = 'https://router.project-osrm.org/route/v1/driving/';
  const LS = { settings: 'geolarm.settings', places: 'geolarm.places', active: 'geolarm.active', last: 'geolarm.last' };
  const DEFAULTS = { mode: 'distance', radius: 1000, minutes: 15, soundUri: '', soundTitle: '', lang: 'auto', theme: 'auto', batterySaver: true, snoozePct: 50 };

  const $ = (id) => document.getElementById(id);

  // ---------- Språk ----------
  const I18N = (window.GeoLarmI18n && window.GeoLarmI18n.langs) || {};
  const FALLBACK_LANG = 'en';
  let lang = 'sv', locale = 'sv-SE';
  function pickLang(pref) {
    if (pref && pref !== 'auto' && I18N[pref]) return pref;
    const wanted = (navigator.languages || [navigator.language || '']).map((l) => String(l).slice(0, 2).toLowerCase());
    return wanted.find((l) => I18N[l]) || (I18N[FALLBACK_LANG] ? FALLBACK_LANG : Object.keys(I18N)[0] || 'sv');
  }
  /** Översätt en nyckel. {namn} byts mot vars.namn. Saknas nyckeln används engelska/svenska, sist nyckeln själv. */
  function t(key, vars) {
    const d = (I18N[lang] && I18N[lang].dict) || {};
    let s = d[key] ?? (I18N[FALLBACK_LANG] && I18N[FALLBACK_LANG].dict[key]) ?? (I18N.sv && I18N.sv.dict[key]) ?? key;
    if (vars) s = s.replace(/\{(\w+)\}/g, (m, k) => (vars[k] != null ? vars[k] : m));
    return s;
  }
  function applyI18n(root) {
    root = root || document;
    root.querySelectorAll('[data-i18n]').forEach((el) => {
      const k = el.dataset.i18n;
      if (k.endsWith('_html')) el.innerHTML = t(k); else el.textContent = t(k);
    });
    root.querySelectorAll('[data-i18n-placeholder]').forEach((el) => { el.placeholder = t(el.dataset.i18nPlaceholder); });
    root.querySelectorAll('[data-i18n-title]').forEach((el) => { el.title = t(el.dataset.i18nTitle); });
    root.querySelectorAll('[data-i18n-aria]').forEach((el) => { el.setAttribute('aria-label', t(el.dataset.i18nAria)); });
    root.querySelectorAll('[data-i18n-content]').forEach((el) => { el.setAttribute('content', t(el.dataset.i18nContent)); });
  }
  function setLanguage(pref) {
    lang = pickLang(pref);
    locale = (I18N[lang] && I18N[lang].locale) || lang;
    document.documentElement.lang = lang;
    applyI18n();
  }

  // ---------- Hjälpfunktioner ----------
  function haversine(lat1, lon1, lat2, lon2) {
    const R = 6371000, toRad = (d) => d * Math.PI / 180;
    const dLat = toRad(lat2 - lat1), dLon = toRad(lon2 - lon1);
    const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(a));
  }
  function fmtDist(m) {
    if (m == null || !isFinite(m)) return ['–', ''];
    if (m < 1000) return [String(Math.round(m / 10) * 10), 'm'];
    return [(m / 1000).toLocaleString(locale, { maximumFractionDigits: m < 10000 ? 1 : 0 }), 'km'];
  }
  const fmtDistStr = (m) => fmtDist(m).join(' ');
  const fmtRadius = (r) => (r >= 1000 ? (r / 1000).toLocaleString(locale) + ' km' : r + ' m');
  const fmtTime = (d) => d.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' });
  function fmtDuration(sec) {
    if (sec == null || !isFinite(sec) || sec < 0) return '–';
    if (sec < 60) return '< 1 ' + t('unit.min');
    const min = Math.round(sec / 60);
    if (min < 60) return min + ' ' + t('unit.min');
    return Math.floor(min / 60) + ' h ' + (min % 60) + ' ' + t('unit.min');
  }
  function load(key, fallback) { try { const v = JSON.parse(localStorage.getItem(key)); return v ?? fallback; } catch { return fallback; } }
  function save(key, val) { if (val == null) localStorage.removeItem(key); else localStorage.setItem(key, JSON.stringify(val)); }
  function escapeHtml(s) { return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

  async function getJson(url) {
    if (isNative && CapHttp) {
      // Native HTTP fortsätter fungera när appen ligger i bakgrunden (WebView-fetch stryps av Android)
      const r = await CapHttp.get({ url, headers: { Accept: 'application/json' } });
      if (r.status < 200 || r.status >= 300) throw new Error('HTTP ' + r.status);
      return typeof r.data === 'string' ? JSON.parse(r.data) : r.data;
    }
    const res = await fetch(url, { headers: { Accept: 'application/json' } });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    return res.json();
  }

  let toastTimer;
  // Toasten glider upp nerifrån och försvinner samma väg (fjäder, går att avbryta)
  let toastSpring = null, toastP = 0;
  function moveToast(target, after) {
    const el = $('toast');
    if (toastSpring) toastSpring.stop();
    const reduce = window.GeoMotion.reducedMotion();
    toastSpring = window.GeoMotion.spring({
      from: toastP, to: target, velocity: toastSpring ? toastSpring.velocity : 0, damping: 1, response: 0.35,
      onUpdate: (p) => {
        toastP = p;
        el.style.opacity = Math.max(0, Math.min(1, p));
        el.style.transform = reduce ? 'translateX(-50%)' : 'translate(-50%,' + ((1 - p) * 24).toFixed(2) + 'px) scale(' + (0.96 + 0.04 * p).toFixed(4) + ')';
      },
      onDone: () => { toastSpring = null; if (after) after(); },
    });
  }
  function toast(msg, ms = 3500) {
    const t = $('toast'); t.textContent = msg; t.hidden = false;
    moveToast(1);
    clearTimeout(toastTimer); toastTimer = setTimeout(() => moveToast(0, () => { t.hidden = true; }), ms);
  }

  // ---------- Inställningar och platser ----------
  function getSettings() {
    const s = { ...DEFAULTS, ...load(LS.settings, {}) };
    s.mode = s.mode === 'time' ? 'time' : 'distance';
    s.radius = clamp(Math.round(+s.radius || DEFAULTS.radius), 50, 20000);
    s.minutes = clamp(Math.round(+s.minutes || DEFAULTS.minutes), 1, 180);
    s.soundUri = typeof s.soundUri === 'string' ? s.soundUri : '';
    s.soundTitle = typeof s.soundTitle === 'string' ? s.soundTitle : '';
    s.lang = typeof s.lang === 'string' ? s.lang : 'auto';
    s.theme = ['auto', 'light', 'dark'].includes(s.theme) ? s.theme : 'auto';
    s.batterySaver = s.batterySaver !== false;
    s.snoozePct = clamp(Math.round((+s.snoozePct || 50) / 10) * 10, 10, 90);
    return s;
  }
  /** Snooze: larmar igen när så här stor del av avståndet som var kvar återstår (inställning, standard 50 %). */
  const snoozeShare = () => getSettings().snoozePct / 100;
  function setSettings(patch) { save(LS.settings, { ...getSettings(), ...patch }); }
  const getPlaces = () => load(LS.places, []).filter(validPlace);
  function setPlaces(list) { save(LS.places, list); renderPlaces(); }
  function validPlace(p) {
    return p && typeof p.name === 'string' && isFinite(+p.lat) && isFinite(+p.lon) && Math.abs(+p.lat) <= 90 && Math.abs(+p.lon) <= 180;
  }

  // ---------- Tillstånd ----------
  const S0 = getSettings();
  const state = {
    dest: null,                 // { name, sub, lat, lon }
    mode: S0.mode,
    radius: S0.radius,
    minutes: S0.minutes,
    active: null,               // { dest, mode, radius, minutes, startedAt, fired }
    stopTracking: null,
    lastFix: null,
    speedEma: null,
    history: [],                // positioner minst 5 s isär, senaste 10 min
    route: null,                // { duration, distance, straight, fetchedAt, lat, lon }
    routeBusy: false,
    routeFailedAt: 0,
    alarmRinging: false,
  };

  // ---------- Kartor ----------
  const tileUrl = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
  const tileOpts = { maxZoom: 19, attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>' };
  const last = load(LS.last, null);
  const map = L.map('map').setView(last ? [last.lat, last.lon] : [59.3293, 18.0686], last ? 13 : 11);
  L.tileLayer(tileUrl, tileOpts).addTo(map);
  const placesLayer = L.layerGroup().addTo(map);
  let destMarker = null, destCircle = null;
  let activeMap = null, aDest = null, aCircle = null, aMe = null, aFitted = false;

  function drawDest() {
    if (!state.dest) return;
    const ll = [state.dest.lat, state.dest.lon];
    if (!destMarker) {
      destMarker = L.marker(ll, { draggable: true, zIndexOffset: 1000 }).addTo(map);
      destMarker.on('dragend', () => {
        const p = destMarker.getLatLng();
        pickPoint(p.lat, p.lng);
      });
      destCircle = L.circle(ll, { radius: state.radius, color: '#2f6bd8', weight: 2, fillOpacity: 0.12 }).addTo(map);
    } else {
      destMarker.setLatLng(ll); destCircle.setLatLng(ll);
    }
    updateCircle();
  }
  function updateCircle() {
    if (!destCircle) return;
    // I tidsläget visas säkerhetsradien (larmar senast här)
    destCircle.setRadius(state.mode === 'time' ? TIME_MODE_SAFETY_M : state.radius);
    destCircle.setStyle({ dashArray: state.mode === 'time' ? '6 6' : null });
  }
  function fitDest() {
    if (!destCircle) return;
    if (state.mode === 'time') map.setView(destCircle.getLatLng(), Math.max(map.getZoom(), 15));
    else map.fitBounds(destCircle.getBounds(), { padding: [24, 24], maxZoom: 16 });
  }

  // ---------- Välj plats ----------
  function setDest(d, fit = true) {
    state.dest = { name: d.name, sub: d.sub || '', lat: +d.lat, lon: +d.lon };
    save(LS.last, { lat: state.dest.lat, lon: state.dest.lon });
    $('destInfo').classList.remove('empty');
    $('destInfo').removeAttribute('data-i18n');
    $('destInfo').innerHTML = escapeHtml(d.name) + (d.sub ? '<small>' + escapeHtml(d.sub) + '</small>' : '');
    $('startBtn').disabled = false;
    $('saveBtn').disabled = false;
    drawDest();
    if (fit) fitDest();
  }
  function pickPoint(lat, lon) {
    $('results').hidden = true;
    setDest({ name: t('place.picked'), sub: lat.toFixed(5) + ', ' + lon.toFixed(5), lat, lon }, false);
    reverseGeocode(lat, lon);
  }

  function setMode(mode) {
    state.mode = mode === 'time' ? 'time' : 'distance';
    document.querySelectorAll('#setupView .segmented button').forEach((b) => b.classList.toggle('on', b.dataset.mode === state.mode));
    $('distanceBlock').hidden = state.mode !== 'distance';
    $('timeBlock').hidden = state.mode !== 'time';
    updateCircle();
  }
  function setRadius(r) {
    state.radius = clamp(Math.round(r), 50, 20000);
    $('radius').value = state.radius; paintRange($('radius'));
    $('radiusOut').textContent = fmtRadius(state.radius);
    document.querySelectorAll('#radiusChips button').forEach((b) => b.classList.toggle('on', +b.dataset.r === state.radius));
    updateCircle();
  }
  function setMinutes(m) {
    state.minutes = clamp(Math.round(m), 1, 180);
    $('minutes').value = state.minutes; paintRange($('minutes'));
    $('minutesOut').textContent = state.minutes + ' ' + t('unit.min');
    document.querySelectorAll('#minuteChips button').forEach((b) => b.classList.toggle('on', +b.dataset.m === state.minutes));
  }

  function splitName(r) {
    const parts = (r.display_name || '').split(',').map((s) => s.trim()).filter(Boolean);
    const name = r.name || parts[0] || 'Plats';
    const sub = parts.filter((p) => p !== name).slice(0, 3).join(', ');
    return { name, sub };
  }

  async function search(q) {
    q = q.trim();
    if (q.length < 2) return;
    const ul = $('results');
    ul.hidden = false; ul.innerHTML = '<li class="sub">' + t('search.searching') + '</li>';
    try {
      const c = map.getCenter();
      const url = 'https://nominatim.openstreetmap.org/search?format=jsonv2&limit=6&accept-language=' + lang + '&q=' + encodeURIComponent(q) +
        '&viewbox=' + [c.lng - 1.5, c.lat + 1, c.lng + 1.5, c.lat - 1].join(',');
      const res = await fetch(url, { headers: { Accept: 'application/json' } });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const data = await res.json();
      if (!data.length) { ul.innerHTML = '<li class="sub">' + t('search.none') + '</li>'; return; }
      ul.innerHTML = '';
      data.forEach((r) => {
        const { name, sub } = splitName(r);
        const li = document.createElement('li');
        li.tabIndex = 0;
        li.innerHTML = '<span class="main">' + escapeHtml(name) + '</span><span class="sub">' + escapeHtml(sub) + '</span>';
        const pick = () => { ul.hidden = true; $('searchInput').value = name; setDest({ name, sub, lat: +r.lat, lon: +r.lon }); };
        li.addEventListener('click', pick);
        li.addEventListener('keydown', (e) => { if (e.key === 'Enter') pick(); });
        ul.appendChild(li);
      });
    } catch {
      ul.innerHTML = '<li class="sub">' + t('search.failed') + '</li>';
    }
  }

  async function reverseGeocode(lat, lon) {
    try {
      const res = await fetch('https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=17&accept-language=' + lang + '&lat=' + lat + '&lon=' + lon);
      if (!res.ok) return;
      const r = await res.json();
      if (r && r.display_name && state.dest && state.dest.lat === lat && state.dest.lon === lon) {
        const { name, sub } = splitName(r);
        setDest({ name, sub, lat, lon }, false);
      }
    } catch { /* offline är ok */ }
  }

  map.on('click', (e) => pickPoint(e.latlng.lat, e.latlng.lng));

  // ---------- Sparade platser ----------
  function renderPlaces() {
    const places = getPlaces();
    // kartmarkörer
    placesLayer.clearLayers();
    places.forEach((p) => {
      const icon = L.divIcon({ className: '', html: '<div class="place-pin"><span class="star">★</span><span class="lbl">' + escapeHtml(p.name) + '</span></div>', iconSize: [0, 0] });
      L.marker([p.lat, p.lon], { icon, title: p.name, keyboard: true })
        .on('click', () => usePlace(p))
        .addTo(placesLayer);
    });
    // snabbval under sökrutan
    const chips = $('placeChips'); chips.innerHTML = '';
    chips.hidden = places.length === 0;
    places.forEach((p) => {
      const b = document.createElement('button'); b.type = 'button'; b.textContent = p.name;
      b.addEventListener('click', () => usePlace(p));
      chips.appendChild(b);
    });
    // lista i inställningar
    const ul = $('placeList'); ul.innerHTML = '';
    $('noPlaces').hidden = places.length > 0;
    places.forEach((p) => {
      const li = document.createElement('li');
      li.innerHTML = '<input type="text" maxlength="60" aria-label="' + escapeHtml(t('places.nameLabel')) + '">' +
        '<button class="show" type="button">' + escapeHtml(t('places.show')) + '</button>' +
        (isNative ? '<button class="pin" type="button" title="' + escapeHtml(t('quick.pin')) + '" aria-label="' + escapeHtml(t('quick.pin')) + '">⌂</button>' : '') +
        '<button class="del" type="button" aria-label="' + escapeHtml(t('places.delete')) + '">×</button>';
      const inp = li.querySelector('input'); inp.value = p.name;
      inp.addEventListener('change', () => {
        const name = inp.value.trim() || p.name;
        setPlaces(getPlaces().map((x) => (x.id === p.id ? { ...x, name } : x)));
        toast(t('places.renamed'));
      });
      li.querySelector('.show').addEventListener('click', () => { showView('setup'); usePlace(p); });
      if (isNative) li.querySelector('.pin').addEventListener('click', () => pinPlace(p));
      li.querySelector('.del').addEventListener('click', () => {
        setPlaces(getPlaces().filter((x) => x.id !== p.id));
        toast(t('places.deleted', { name: p.name }));
      });
      ul.appendChild(li);
    });
    // Snabbstart: genvägar när man håller fingret på appikonen
    if (isNative && Shortcuts) Shortcuts.setPlaces({ places: places.slice(0, 4).map((p) => ({ id: p.id, name: p.name })) }).catch(() => {});
  }

  // ---------- Snabbstart ----------
  async function pinPlace(p) {
    try {
      const r = await Shortcuts.pin({ id: p.id, name: p.name });
      toast(r && r.supported === false ? t('quick.pinUnsupported') : t('quick.pinAsked', { name: p.name }), 5000);
    } catch { toast(t('quick.pinUnsupported')); }
  }
  /** Startar larmet direkt till en sparad plats (genväg på hemskärmen eller ?start=<id>). */
  async function quickStart(placeId) {
    const p = getPlaces().find((x) => x.id === placeId);
    if (!p) { toast(t('quick.missing'), 5000); return; }
    if (state.startPromise) { try { await state.startPromise; } catch { /* ignore */ } }
    const a = state.active;
    if (a && Math.abs(a.dest.lat - p.lat) < 1e-6 && Math.abs(a.dest.lon - p.lon) < 1e-6) { showView('active'); return; }
    if (a) await stopAlarm();
    const s = getSettings();
    setMode(s.mode); setRadius(s.radius); setMinutes(s.minutes); setDest(p, false);
    state.startPromise = startAlarm({ dest: p, mode: s.mode, radius: s.radius, minutes: s.minutes });
    toast(t('quick.started', { name: p.name }));
  }
  function usePlace(p) { setDest(p); $('searchInput').value = ''; $('results').hidden = true; }

  function savePlace() {
    if (!state.dest) return;
    const places = getPlaces();
    const same = places.find((p) => haversine(p.lat, p.lon, state.dest.lat, state.dest.lon) < 15);
    if (same) { toast(t('places.exists', { name: same.name })); return; }
    places.unshift({ id: newId(), name: state.dest.name, sub: state.dest.sub, lat: state.dest.lat, lon: state.dest.lon });
    setPlaces(places.slice(0, 100));
    window.GeoMotion.haptic('success');
    toast(t('places.saved'));
  }

  // ---------- Export / import ----------
  function exportData() {
    const { soundUri, soundTitle, ...settings } = getSettings(); // ljudet är knutet till telefonen
    return { app: 'GeoLarm', format: 1, exportedAt: new Date().toISOString(), settings, places: getPlaces().map(({ id, name, sub, lat, lon }) => ({ id, name, sub, lat, lon })) };
  }
  function importData(text) {
    let data;
    try { data = JSON.parse(text); } catch { throw new Error(t('import.invalidJson')); }
    if (Array.isArray(data)) data = { places: data };
    if (!data || typeof data !== 'object') throw new Error(t('import.noData'));
    const incoming = Array.isArray(data.places) ? data.places.filter(validPlace) : [];
    if (!incoming.length && !data.settings) throw new Error(t('import.noPlaces'));
    const places = getPlaces();
    let added = 0;
    incoming.forEach((p) => {
      const lat = +p.lat, lon = +p.lon;
      if (places.some((x) => haversine(x.lat, x.lon, lat, lon) < 15)) return;
      places.push({ id: newId(), name: String(p.name).slice(0, 60), sub: String(p.sub || '').slice(0, 200), lat, lon });
      added++;
    });
    setPlaces(places);
    if (data.settings && typeof data.settings === 'object') {
      const s = data.settings, patch = {};
      if (s.mode === 'time' || s.mode === 'distance') patch.mode = s.mode;
      if (isFinite(+s.radius)) patch.radius = +s.radius;
      if (isFinite(+s.minutes)) patch.minutes = +s.minutes;
      if (typeof s.lang === 'string' && (s.lang === 'auto' || I18N[s.lang])) patch.lang = s.lang;
      if (['auto', 'light', 'dark'].includes(s.theme)) patch.theme = s.theme;
      setSettings(patch); renderSettings(); applyDefaults(); applyTheme();
    }
    return { added, skipped: incoming.length - added };
  }

  function showJsonBox(text, forImport) {
    $('jsonBox').hidden = false;
    $('jsonText').value = text;
    $('jsonText').readOnly = !forImport;
    $('applyJsonBtn').hidden = !forImport;
    $('copyJsonBtn').hidden = forImport;
    $('jsonHint').textContent = forImport
      ? t('move.importHint')
      : t('move.exportHint');
  }

  async function copyText(text) {
    try { await navigator.clipboard.writeText(text); return true; } catch { /* fall tillbaka */ }
    const ta = $('jsonText'); ta.readOnly = false; ta.select();
    let ok = false; try { ok = document.execCommand('copy'); } catch { /* ignore */ }
    ta.readOnly = true; return ok;
  }

  // ---------- Google Maps: koordinater, delning och Takeout ----------
  /** Letar efter koordinater i en Google Maps-länk eller text. */
  function coordsFromString(str) {
    if (!str) return null;
    let t = str;
    try { t = decodeURIComponent(str); } catch { /* behåll */ }
    const pats = [
      /!3d(-?\d{1,2}\.\d+)!4d(-?\d{1,3}\.\d+)/,
      /@(-?\d{1,2}\.\d{3,}),\s*(-?\d{1,3}\.\d{3,})/,
      /[?&](?:q|query|ll|center|destination|daddr|sll)=(-?\d{1,2}\.\d+)\s*,\s*(-?\d{1,3}\.\d+)/,
      /geo:(-?\d{1,2}\.\d+),(-?\d{1,3}\.\d+)/,
      /^\s*(-?\d{1,2}\.\d{3,})\s*,\s*(-?\d{1,3}\.\d{3,})\s*$/m,
    ];
    for (const re of pats) {
      const m = t.match(re);
      if (m) {
        const lat = +m[1], lon = +m[2];
        if (Math.abs(lat) <= 90 && Math.abs(lon) <= 180 && !(lat === 0 && lon === 0)) return { lat, lon };
      }
    }
    return null;
  }
  function nameFromMapsUrl(url) {
    const m = (url || '').match(/\/maps\/place\/([^/@?]+)/);
    if (!m) return '';
    try { return decodeURIComponent(m[1].replace(/\+/g, ' ')); } catch { return m[1]; }
  }

  async function geocodeOne(q) {
    if (!q || q.trim().length < 2) return null;
    const c = map.getCenter();
    const url = 'https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&accept-language=' + lang + '&q=' + encodeURIComponent(q.trim()) +
      '&viewbox=' + [c.lng - 3, c.lat + 2, c.lng + 3, c.lat - 2].join(',');
    try {
      const res = await fetch(url, { headers: { Accept: 'application/json' } });
      if (!res.ok) return null;
      const data = await res.json();
      if (!data.length) return null;
      const r = data[0], { name, sub } = splitName(r);
      return { name, sub, lat: +r.lat, lon: +r.lon };
    } catch { return null; }
  }

  /** Följer en kort Google Maps-länk (maps.app.goo.gl) och returnerar slutadressen och sidan (bara i appen). */
  async function resolveLink(url) {
    if (!isNative || !CapHttp) return null;
    try {
      const r = await CapHttp.request({ url, method: 'GET', headers: { 'User-Agent': 'Mozilla/5.0 (Linux; Android 14) GeoLarm' } });
      return { url: r.url || '', body: typeof r.data === 'string' ? r.data.slice(0, 400000) : '' };
    } catch { return null; }
  }

  /** Tar emot en delning (titel + text, ofta "Namn\nAdress\nhttps://maps.app.goo.gl/..."). */
  async function handleShare(share) {
    const raw = [share.title, share.text, share.url].filter(Boolean).join('\n');
    if (!raw.trim()) return;
    if (state.active) { toast(t('share.activeFirst')); return; }
    showView('setup');
    toast(t('share.reading'), 8000);
    const urls = raw.match(/https?:\/\/\S+/g) || [];
    const lines = raw.split('\n').map((l) => l.trim()).filter((l) => l && !/^https?:\/\//.test(l));
    let name = lines[0] || '';
    const address = lines.slice(1).join(', ');
    let coords = coordsFromString(raw);
    for (const u of urls) {
      if (coords) break;
      if (!name) name = nameFromMapsUrl(u);
      const r = await resolveLink(u);
      if (r) {
        coords = coordsFromString(r.url) || coordsFromString(r.body.match(/https:\/\/www\.google\.[a-z.]+\/maps\/[^"'\s\\]+/)?.[0]);
        if (!name) name = nameFromMapsUrl(r.url);
      }
    }
    let place = null;
    if (coords) place = { name: name || t('place.shared'), sub: address, lat: coords.lat, lon: coords.lon };
    else {
      const g = (address && await geocodeOne(name + ', ' + address)) || await geocodeOne(address) || await geocodeOne(name);
      if (g) place = { name: name || g.name, sub: address || g.sub, lat: g.lat, lon: g.lon };
    }
    if (!place) {
      $('searchInput').value = name;
      toast(t('share.notFound'), 6000);
      return;
    }
    setDest(place);
    const places = getPlaces();
    if (!places.some((p) => haversine(p.lat, p.lon, place.lat, place.lon) < 15)) {
      places.unshift({ id: newId(), ...place });
      setPlaces(places.slice(0, 100));
      toast(t('share.saved', { name: place.name }), 6000);
    } else {
      toast(t('share.existed', { name: place.name }), 5000);
    }
  }

  function parseCsv(text) {
    const rows = []; let row = [], f = '', q = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (q) { if (c === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c; }
      else if (c === '"') q = true;
      else if (c === ',') { row.push(f); f = ''; }
      else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(f); rows.push(row); row = []; f = ''; }
      else f += c;
    }
    if (f || row.length) { row.push(f); rows.push(row); }
    return rows.filter((r) => r.some((x) => x.trim()));
  }

  function addPlaces(list) {
    const places = getPlaces(); let added = 0, skipped = 0;
    list.forEach((p) => {
      if (places.some((x) => haversine(x.lat, x.lon, p.lat, p.lon) < 15)) { skipped++; return; }
      places.push({ id: newId(), name: String(p.name || t('place.default')).slice(0, 60), sub: String(p.sub || '').slice(0, 200), lat: +p.lat, lon: +p.lon });
      added++;
    });
    setPlaces(places);
    return { added, skipped };
  }

  /** Importerar GeoLarm-JSON, Google Takeout GeoJSON (Sparade platser.json) eller Takeout-CSV (Sparade listor). */
  async function importAny(text) {
    const trimmed = text.replace(/^\uFEFF/, '').trim();
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      let data;
      try { data = JSON.parse(trimmed); } catch { throw new Error(t('import.invalidJson')); }
      if (data && data.type === 'FeatureCollection' && Array.isArray(data.features)) {
        const list = [];
        data.features.forEach((f) => {
          const pr = f.properties || {}, loc = pr.location || {};
          let lat = f.geometry && f.geometry.coordinates ? +f.geometry.coordinates[1] : NaN;
          let lon = f.geometry && f.geometry.coordinates ? +f.geometry.coordinates[0] : NaN;
          if (!isFinite(lat) || !isFinite(lon) || (lat === 0 && lon === 0)) {
            const c = coordsFromString(pr.google_maps_url || pr['Google Maps URL'] || '');
            if (c) { lat = c.lat; lon = c.lon; }
          }
          if (!isFinite(lat) || !isFinite(lon) || (lat === 0 && lon === 0)) return;
          list.push({ name: loc.name || pr.Title || pr.name || loc.address || t('place.default'), sub: loc.address || pr.address || '', lat, lon });
        });
        if (!list.length) throw new Error(t('import.noCoords'));
        return { ...addPlaces(list), failed: data.features.length - list.length };
      }
      return { ...importData(trimmed), failed: 0 };
    }
    // CSV från Google Takeout ("Sparade"): Title, Note, URL, …
    const rows = parseCsv(trimmed);
    if (rows.length < 2) throw new Error(t('import.unknownType'));
    const head = rows[0].map((h) => h.trim().toLowerCase());
    const ti = head.findIndex((h) => h === 'title' || h === 'titel' || h === 'namn' || h === 'name');
    const ui = head.findIndex((h) => h === 'url' || h === 'webbadress');
    if (ti < 0) throw new Error(t('import.csvNoTitle'));
    const body = rows.slice(1).slice(0, 60);
    const list = []; let failed = 0;
    for (let i = 0; i < body.length; i++) {
      const name = (body[i][ti] || '').trim(), url = ui >= 0 ? (body[i][ui] || '') : '';
      if (!name && !url) continue;
      const c = coordsFromString(url);
      if (c) { list.push({ name: name || nameFromMapsUrl(url) || t('place.default'), sub: '', lat: c.lat, lon: c.lon }); continue; }
      toast(t('import.lookingUp', { n: i + 1, total: body.length, name }), 4000);
      const g = await geocodeOne(name || nameFromMapsUrl(url));
      if (g) list.push({ name: name || g.name, sub: g.sub, lat: g.lat, lon: g.lon }); else failed++;
      await new Promise((r) => setTimeout(r, 1100)); // Nominatim: max en sökning per sekund
    }
    if (!list.length) throw new Error(t('import.noneFound'));
    return { ...addPlaces(list), failed };
  }

  // ---------- Position (webb + native) ----------
  function getCurrentPosition() {
    return new Promise((resolve, reject) => {
      if (isNative) {
        let id = null, done = false;
        const finish = (fn, v) => { if (done) return; done = true; if (id) BgGeo.removeWatcher({ id }); fn(v); };
        BgGeo.addWatcher({ requestPermissions: true, stale: true }, (loc, err) => {
          if (err) finish(reject, err);
          else if (loc && isFinite(loc.latitude)) finish(resolve, { lat: loc.latitude, lon: loc.longitude, accuracy: loc.accuracy });
        }).then((wid) => { id = wid; if (done) BgGeo.removeWatcher({ id }); });
        setTimeout(() => finish(reject, new Error('timeout')), 20000);
      } else {
        if (!navigator.geolocation) return reject(new Error(t('pos.noGps')));
        navigator.geolocation.getCurrentPosition(
          (p) => resolve({ lat: p.coords.latitude, lon: p.coords.longitude, accuracy: p.coords.accuracy }),
          reject, { enableHighAccuracy: true, timeout: 20000, maximumAge: 30000 });
      }
    });
  }

  /** Startar positionsbevakning. Anropar onFix({lat, lon, accuracy, speed, time}). Returnerar stopp-funktion. */
  async function startTracking(label, onFixCb, onError) {
    if (isNative) {
      const id = await BgGeo.addWatcher({
        backgroundTitle: t('active.notifTitle'),
        backgroundMessage: t('active.notifText', { name: label }),
        requestPermissions: true,
        stale: false,
        distanceFilter: 0,
      }, (loc, err) => {
        if (err) { onError(err); return; }
        if (loc && isFinite(loc.latitude) && isFinite(loc.longitude)) onFixCb({ lat: loc.latitude, lon: loc.longitude, accuracy: loc.accuracy, speed: loc.speed, time: loc.time || Date.now() });
      });
      state.watchId = id;
      state.setRate = (tier) => BgGeo.setRate({ id, interval: tier.interval, priority: tier.priority }).catch(() => {});
      state.setLive = (title, message, progress) => BgGeo.updateNotification({ id, title, message, progress }).catch(() => {});
      return () => { state.setRate = state.setLive = null; state.watchId = null; return BgGeo.removeWatcher({ id }); };
    }
    if (!navigator.geolocation) throw new Error(t('pos.noGps'));
    let id = null;
    const watch = (high, maxAge) => {
      if (id != null) navigator.geolocation.clearWatch(id);
      id = navigator.geolocation.watchPosition(
        (p) => onFixCb({ lat: p.coords.latitude, lon: p.coords.longitude, accuracy: p.coords.accuracy, speed: p.coords.speed, time: p.timestamp || Date.now() }),
        (e) => onError(e),
        { enableHighAccuracy: high, maximumAge: maxAge, timeout: 90000 });
    };
    watch(true, 5000);
    // Webbläsaren kan inte styra intervallet, men kan välja bort GPS:en när du är långt bort
    state.setRate = (tier) => watch(tier.priority === 'high', Math.min(tier.interval, 30000));
    return () => { state.setRate = null; if (id != null) navigator.geolocation.clearWatch(id); id = null; };
  }

  /** Meter kvar till punkten där larmet går (ungefär, för batterisparläget). */
  function distToTrigger(d, a) {
    if (a.fired || a.snooze) return 0;
    if (a.mode === 'distance') return d - a.radius;
    // tidsläget: räkna med minst 72 km/h så att vi hellre kollar för ofta än för sällan
    const v = Math.max(avgSpeed() || 0, 20);
    return d - Math.max(TIME_MODE_SAFETY_M, v * a.minutes * 60);
  }
  function adjustRate(d) {
    const a = state.active; if (!a || !state.setRate) return;
    const R = distToTrigger(d, a);
    let tier = getSettings().batterySaver ? RATE_TIERS.findIndex((x) => R > x.above) : RATE_TIERS.length - 1;
    if (tier === state.rateTier) return;
    // tröghet: gå bara till ett glesare läge om vi är klart utanför gränsen
    if (state.rateTier != null && tier < state.rateTier && R < RATE_TIERS[tier].above * 1.2) return;
    state.rateTier = tier;
    state.setRate(RATE_TIERS[tier]);
  }
  // Vakt: kommer ingen position på länge i glest läge, gå över till tätt läge med GPS
  setInterval(() => {
    if (!state.active || !state.setRate || state.rateTier == null) return;
    const tier = RATE_TIERS[state.rateTier];
    if (tier.interval > 1000 && Date.now() - (state.lastFixAt || 0) > tier.interval * 3 + 15000) {
      state.rateTier = RATE_TIERS.length - 1; state.setRate(RATE_TIERS[state.rateTier]);
    }
  }, 15000);

  /** Live-status i den pågående notisen (syns på låsskärmen). */
  let liveLast = { text: '', at: 0 };
  function updateLive(title, text, progress) {
    if (!state.setLive) return;
    const now = Date.now();
    if (text === liveLast.text && now - liveLast.at < 60000) return;
    if (now - liveLast.at < 3000) return;
    liveLast = { text, at: now };
    state.setLive(title, text, Math.round(clamp(progress, 0, 1) * 100));
  }

  // ---------- Skärmen tänd (webb) ----------
  let wakeLock = null;
  async function keepAwake(on) {
    if (isNative) return;
    try {
      if (on && 'wakeLock' in navigator && document.visibilityState === 'visible') {
        if (!wakeLock) { wakeLock = await navigator.wakeLock.request('screen'); wakeLock.addEventListener('release', () => { wakeLock = null; }); }
      } else if (!on && wakeLock) { await wakeLock.release(); wakeLock = null; }
    } catch { /* inte kritiskt */ }
  }
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && state.active) keepAwake(true);
  });

  // ---------- Ljud ----------
  let audioCtx = null, beepTimer = null, vibTimer = null;
  function unlockAudio() {
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      if (!audioCtx) audioCtx = new AC();
      if (audioCtx.state === 'suspended') audioCtx.resume();
      const o = audioCtx.createOscillator(), g = audioCtx.createGain();
      g.gain.value = 0.0001; o.connect(g).connect(audioCtx.destination); o.start(); o.stop(audioCtx.currentTime + 0.05);
    } catch { /* ignore */ }
  }
  let beepStartedAt = 0, beepRamp = RAMP_SECONDS;
  function beepBurst() {
    if (!audioCtx) return;
    // stigande volym
    const lvl = beepRamp > 0 ? Math.min(1, 0.15 + 0.85 * (Date.now() - beepStartedAt) / (beepRamp * 1000)) : 1;
    const peak = Math.max(0.001, 0.6 * lvl * lvl);
    if (audioCtx.state === 'suspended') audioCtx.resume();
    const t0 = audioCtx.currentTime;
    [0, 0.25, 0.5].forEach((dt, i) => {
      const o = audioCtx.createOscillator(), g = audioCtx.createGain();
      o.type = 'square'; o.frequency.value = i === 2 ? 1320 : 990;
      g.gain.setValueAtTime(0.0001, t0 + dt);
      g.gain.exponentialRampToValueAtTime(peak, t0 + dt + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + dt + 0.2);
      o.connect(g).connect(audioCtx.destination); o.start(t0 + dt); o.stop(t0 + dt + 0.22);
    });
  }
  let nativeSoundOn = false;
  function startBeeps(ramp) {
    beepStartedAt = Date.now(); beepRamp = ramp;
    beepBurst(); beepTimer = setInterval(beepBurst, 1100);
    if (navigator.vibrate) { navigator.vibrate([700, 300, 700, 300, 700]); vibTimer = setInterval(() => navigator.vibrate([700, 300, 700, 300, 700]), 3200); }
  }
  /** Startar larmljudet. Returnerar true om telefonens eget larmljud spelas (Android). */
  async function startSound(ramp = RAMP_SECONDS) {
    stopSound();
    if (isNative && AlarmSound) {
      try {
        const r = await AlarmSound.play({ uri: getSettings().soundUri, vibrate: true, rampSeconds: ramp });
        if (r && r.playing) { nativeSoundOn = true; return true; }
      } catch { /* fall tillbaka till pip */ }
    }
    startBeeps(ramp);
    return false;
  }
  function stopSound() {
    clearInterval(beepTimer); clearInterval(vibTimer); beepTimer = vibTimer = null;
    if (navigator.vibrate) navigator.vibrate(0);
    if (isNative && AlarmSound) { AlarmSound.stop().catch(() => {}); }
    nativeSoundOn = false;
  }
  const soundPlaying = () => nativeSoundOn || !!beepTimer;

  // ---------- Notiser ----------
  async function prepareNotifications() {
    if (isNative) {
      try {
        let p = await LocalNotif.checkPermissions();
        if (p.display !== 'granted') p = await LocalNotif.requestPermissions();
        await LocalNotif.createChannel({
          id: ALARM_CHANNEL, name: t('alarm.channelName'), description: t('alarm.channelDesc'),
          importance: 5, visibility: 1, vibration: true, sound: 'alarm.wav', lights: true, lightColor: '#EF4444',
        });
        return p.display === 'granted';
      } catch { return false; }
    }
    if (!('Notification' in window)) return false;
    if (Notification.permission === 'default') { try { await Notification.requestPermission(); } catch { /* ignore */ } }
    return Notification.permission === 'granted';
  }

  async function notifyAlarm(title, body, soundIsPlaying) {
    if (isNative) {
      const now = Date.now();
      const notifications = [];
      // Spelas larmljudet redan räcker en notis, annars upprepas den tills larmet stängs av
      const repeats = soundIsPlaying ? 1 : ALARM_REPEATS;
      for (let i = 0; i < repeats; i++) {
        notifications.push({
          id: 1000 + i, title, body, channelId: ALARM_CHANNEL, sound: 'alarm.wav',
          schedule: { at: new Date(now + 300 + i * ALARM_REPEAT_MS), allowWhileIdle: true },
          autoCancel: true,
        });
      }
      try { await LocalNotif.schedule({ notifications }); } catch (e) { console.warn('notis misslyckades', e); }
      return;
    }
    if (!('Notification' in window) || Notification.permission !== 'granted') return;
    const opts = { body, tag: 'geolarm', renotify: true, requireInteraction: true, vibrate: [700, 300, 700, 300, 700], icon: 'icons/icon-192.png', badge: 'icons/icon-192.png' };
    try {
      const reg = navigator.serviceWorker && await navigator.serviceWorker.getRegistration();
      if (reg) await reg.showNotification(title, opts); else new Notification(title, opts);
    } catch { /* ignore */ }
  }

  async function clearAlarmNotifications() {
    if (isNative) {
      const ids = Array.from({ length: ALARM_REPEATS }, (_, i) => ({ id: 1000 + i }));
      try { await LocalNotif.cancel({ notifications: ids }); } catch { /* ignore */ }
      try { await LocalNotif.removeAllDeliveredNotifications(); } catch { /* ignore */ }
      return;
    }
    try {
      const reg = navigator.serviceWorker && await navigator.serviceWorker.getRegistration();
      if (reg) (await reg.getNotifications({ tag: 'geolarm' })).forEach((n) => n.close());
    } catch { /* ignore */ }
  }

  // ---------- Restid (tidsläget) ----------
  /** Hämtar körtid längs vägnätet från OSRM (OpenStreetMap). Hålls sparsam: max en gång per minut. */
  async function maybeFetchRoute(fix) {
    const a = state.active; if (!a || state.routeBusy) return;
    const now = Date.now();
    const r = state.route;
    const moved = r ? haversine(r.lat, r.lon, fix.lat, fix.lon) : Infinity;
    const age = now - (r ? r.fetchedAt : 0);
    // ny rutt om ingen finns, om vi flyttat oss en bra bit (min 1/min), eller långt jämfört med sträckan (min var 10:e s)
    const due = !r || (age > 60000 && moved > 200) || age > 180000 || (age > 10000 && moved > Math.max(300, 0.25 * r.straight));
    if (!due || now - state.routeFailedAt < 60000) return;
    state.routeBusy = true;
    try {
      const url = ROUTE_URL + fix.lon.toFixed(6) + ',' + fix.lat.toFixed(6) + ';' + a.dest.lon.toFixed(6) + ',' + a.dest.lat.toFixed(6) + '?overview=false&alternatives=false&steps=false';
      const data = await getJson(url);
      const route = data && data.code === 'Ok' && data.routes && data.routes[0];
      if (!route) throw new Error('ingen rutt');
      state.route = {
        duration: route.duration, distance: route.distance, fetchedAt: now, lat: fix.lat, lon: fix.lon,
        straight: Math.max(1, haversine(fix.lat, fix.lon, a.dest.lat, a.dest.lon)),
      };
      if (state.lastFix) evaluate(state.lastFix);
    } catch (e) {
      state.routeFailedAt = now;
    } finally {
      state.routeBusy = false;
    }
  }

  /** Genomsnittsfart (m/s) över de senaste minuterna, mer stabil än momentan fart för en buss som stannar. */
  function avgSpeed() {
    const h = state.history;
    if (h.length >= 2) {
      const span = (h[h.length - 1].time - h[0].time) / 1000;
      if (span >= 60) {
        let len = 0;
        for (let i = 1; i < h.length; i++) len += haversine(h[i - 1].lat, h[i - 1].lon, h[i].lat, h[i].lon);
        return len / span;
      }
    }
    return state.speedEma;
  }

  /** Uppskattar sekunder kvar till ankomst. Returnerar { sec, source } eller null. Väljer den tidigaste (säkraste). */
  function estimateRemaining(d, fix) {
    let r = state.route;
    // använd bara rutten om den räknades ut nära där vi är nu (annars blir skalningen fel)
    if (r && fix && haversine(r.lat, r.lon, fix.lat, fix.lon) > Math.max(300, 0.25 * r.straight)) r = null;
    const scale = r ? d / r.straight : null;
    const roadDist = r ? r.distance * scale : d * DETOUR_FACTOR;
    const est = [];
    if (r) est.push({ sec: r.duration * scale, source: 'route' });
    const v = avgSpeed();
    if (v != null && v > 2) est.push({ sec: roadDist / v, source: 'speed' });
    if (!est.length) return null;
    return est.reduce((m, x) => (x.sec < m.sec ? x : m));
  }

  // ---------- Larmflöde ----------
  async function startAlarm(cfg, resumed = false) {
    unlockAudio();
    const notifOk = await prepareNotifications();
    state.active = { dest: cfg.dest, mode: cfg.mode, radius: cfg.radius, minutes: cfg.minutes, startedAt: resumed && cfg.startedAt ? cfg.startedAt : Date.now(), fired: false,
      snooze: resumed && cfg.snooze ? cfg.snooze : null, snoozes: resumed ? (cfg.snoozes || 0) : 0 };
    save(LS.active, state.active);
    state.lastFix = null; state.speedEma = null; state.history = []; state.route = null; state.routeFailedAt = 0; startDistance = null; startEta = null;
    state.rateTier = null; state.lastFixAt = 0; liveLast = { text: '', at: 0 };
    showView('active');
    keepAwake(true);
    if (!isNative && !notifOk && 'Notification' in window && Notification.permission === 'denied') {
      toast(t('active.notifOff'));
    }
    try {
      state.stopTracking = await startTracking(cfg.dest.name, onFix, onTrackError);
    } catch (e) {
      onTrackError(e);
    }
  }

  async function stopAlarm() {
    if (state.stopTracking) { try { await state.stopTracking(); } catch { /* ignore */ } }
    state.stopTracking = null;
    state.active = null; save(LS.active, null);
    stopSound(); clearAlarmNotifications(); keepAwake(false);
    state.alarmRinging = false;
    $('alarmOverlay').hidden = true;
    showView('setup');
  }

  function onTrackError(err) {
    const code = err && (err.code || err.message);
    let msg = t('pos.readFailed');
    if (code === 1 || code === 'NOT_AUTHORIZED') {
      msg = t('pos.noAccess');
      if (isNative && BgGeo) setTimeout(() => { if (window.confirm(msg + '\n\n' + t('pos.openSettings'))) BgGeo.openSettings(); }, 50);
    } else if (code === 3) {
      msg = t('pos.waiting');
    }
    const s = $('statusLine'); s.textContent = msg; s.classList.add('warn');
  }

  function onFix(fix) {
    if (!state.active) return;
    state.lastFixAt = Date.now();
    // hastighet: GPS-hastighet om den finns, annars beräknad, utjämnad
    const h = state.history, prev = h[h.length - 1];
    let v = (typeof fix.speed === 'number' && fix.speed >= 0) ? fix.speed : null;
    if (v == null && prev && fix.time - prev.time >= 5000) v = haversine(prev.lat, prev.lon, fix.lat, fix.lon) / ((fix.time - prev.time) / 1000);
    if (v != null && isFinite(v) && v < 70) state.speedEma = state.speedEma == null ? v : state.speedEma * 0.7 + v * 0.3;
    if (!prev || fix.time - prev.time >= 5000) {
      if (fix.accuracy == null || fix.accuracy < 200) h.push({ lat: fix.lat, lon: fix.lon, time: fix.time });
      while (h.length && fix.time - h[0].time > 10 * 60000) h.shift();
    }
    evaluate(fix);
    if (state.active && state.active.mode === 'time' && !state.active.fired) maybeFetchRoute(fix);
  }

  function evaluate(fix) {
    const a = state.active; if (!a) return;
    const d = haversine(fix.lat, fix.lon, a.dest.lat, a.dest.lon);
    const eta = estimateRemaining(d, fix);
    state.lastFix = { ...fix, distance: d, eta };
    renderActive();
    adjustRate(d);
    if (a.fired) return;
    if (a.snooze) {
      // snooze: larma igen när halva avståndet som var kvar återstår (eller när du är framme)
      if (a.snooze === 'pending' || typeof a.snooze.target !== 'number') { a.snooze = { target: d * snoozeShare() }; save(LS.active, a); return; }
      const good = fix.accuracy == null || fix.accuracy <= 100;
      if (good && (d <= a.snooze.target || d <= 50)) fireAlarm(d, eta);
      return;
    }
    const accurate = fix.accuracy == null || fix.accuracy <= Math.max(MAX_TRIGGER_ACCURACY, a.radius);
    if (!accurate) return;
    if (a.mode === 'distance' && d <= a.radius) fireAlarm(d, eta);
    else if (a.mode === 'time' && (d <= TIME_MODE_SAFETY_M || (eta && eta.sec <= a.minutes * 60))) fireAlarm(d, eta);
  }

  function fireAlarm(distance, eta) {
    if (!state.active || state.alarmRinging) return;
    state.active.fired = true; save(LS.active, state.active);
    state.alarmRinging = true;
    const name = state.active.dest.name;
    const text = eta && eta.sec > 60
      ? t('alarm.textTime', { time: fmtDuration(eta.sec), name, dist: fmtDistStr(distance) })
      : t('alarm.textDistance', { dist: fmtDistStr(distance), name });
    $('alarmTitle').textContent = t('alarm.title');
    $('alarmText').textContent = text;
    $('snoozeBtn').textContent = t('alarm.snooze', { dist: fmtDistStr(distance * snoozeShare()) });
    // bild, ljud och vibration startar i samma ögonblick
    showAlarmOverlay();
    startSound().then((nativeOn) => notifyAlarm(t('alarm.notifTitle'), text, nativeOn));
    // positionen fortsätter läsas så att snooze fungerar; den stängs av när larmet stängs av
    state.rateTier = RATE_TIERS.length - 1; if (state.setRate) state.setRate(RATE_TIERS[state.rateTier]);
    if (state.setLive) { liveLast.at = 0; updateLive(t('live.title', { name }), t('alarm.title'), 1); }
  }

  function showAlarmOverlay() {
    const el = $('alarmOverlay'), inner = el.querySelector('.alarm-inner');
    el.hidden = false;
    const reduce = window.GeoMotion.reducedMotion();
    window.GeoMotion.spring({
      from: 0, to: 1, damping: 1, response: 0.4,
      onUpdate: (p) => {
        el.style.opacity = Math.min(1, p * 1.4);
        if (!reduce) inner.style.transform = 'scale(' + (0.94 + 0.06 * p).toFixed(4) + ')';
      },
    });
  }

  /** Snooze: tystar larmet och larmar igen när halva avståndet som var kvar återstår. */
  function snoozeAlarm() {
    const a = state.active; if (!a) { stopAlarm(); return; }
    stopSound(); clearAlarmNotifications();
    state.alarmRinging = false;
    $('alarmOverlay').hidden = true;
    window.GeoMotion.haptic('light');
    const f = state.lastFix;
    a.fired = false;
    a.snooze = f ? { target: f.distance * snoozeShare() } : 'pending';
    a.snoozes = (a.snoozes || 0) + 1;
    save(LS.active, a);
    if (!state.stopTracking) startTracking(a.dest.name, onFix, onTrackError).then((s) => { state.stopTracking = s; }).catch(onTrackError);
    liveLast.at = 0;
    renderActive();
    toast(t('alarm.snoozed', { dist: fmtDistStr(f ? f.distance * snoozeShare() : 0) }));
  }

  // ---------- Vyer ----------
  // ---------- Navigering: undersidor glider in från höger och ut samma väg ----------
  const VIEW_DEPTH = { setup: 0, active: 0, settings: 1, tips: 2, msh: 2 };
  const ViewEl = (n) => $(n + 'View');
  let navStack = ['setup'];
  let ignorePop = 0;
  const scrollMem = {};
  let navAnim = null;     // { under, over, mode, p, target, spring }
  const M = window.GeoMotion;

  function showView(name) {
    const from = navStack[navStack.length - 1];
    if (name === from) { viewEntered(name); return; }
    const idx = navStack.indexOf(name);
    let dir;
    if (VIEW_DEPTH[name] === 0) {
      const k = navStack.length - 1;
      if (k > 0) { ignorePop++; history.go(-k); }
      dir = VIEW_DEPTH[from] > 0 ? -1 : 0;
      navStack = [name];
    } else if (idx >= 0) {
      const k = navStack.length - 1 - idx;
      ignorePop++; history.go(-k);
      navStack.length = idx + 1; dir = -1;
    } else if (VIEW_DEPTH[name] > VIEW_DEPTH[from]) {
      navStack.push(name);
      try { history.pushState({ geolarm: navStack.length }, ''); } catch { /* ignore */ }
      dir = 1;
    } else {
      navStack[navStack.length - 1] = name;
      try { history.replaceState({ geolarm: navStack.length }, ''); } catch { /* ignore */ }
      dir = -1;
    }
    viewTransition(from, name, dir);
    viewEntered(name);
  }
  function goBack() {
    if (navStack.length < 2) { showView('setup'); return; }
    // byt sida direkt (ingen väntan på webbläsarens historik), historiken följer efter
    const from = navStack.pop();
    const to = navStack[navStack.length - 1];
    ignorePop++; history.back();
    viewTransition(from, to, -1);
    viewEntered(to);
  }
  window.addEventListener('popstate', () => {
    if (ignorePop > 0) { ignorePop--; return; }
    if (navStack.length < 2) return;
    const from = navStack.pop();
    const to = navStack[navStack.length - 1];
    viewTransition(from, to, -1);
    viewEntered(to);
  });

  /** Det som ska hända när en vy visas (oberoende av animationen). */
  function viewEntered(name) {
    $('settingsBtn').hidden = name === 'active';
    if (name === 'setup') setTimeout(() => map.invalidateSize(), 50);
    if (name === 'active') setupActiveView();
    if (name === 'settings') { renderSettings(); $('jsonBox').hidden = true; }
    if (name !== 'settings' && name !== 'tips' && name !== 'msh' && !state.alarmRinging && nativeSoundOn) stopSound();
  }

  function layer(el, role, scrollY) {
    el.hidden = false;
    el.classList.add('nav-layer', role);
    el.style.top = document.querySelector('.topbar').getBoundingClientRect().bottom + 'px';
    el.scrollTop = scrollY;
  }
  function unlayer(el) {
    el.classList.remove('nav-layer', 'under', 'over');
    el.style.top = el.style.transform = el.style.opacity = '';
  }
  function paintNav(a, p) {
    a.p = p;
    if (a.mode === 'fade') { a.over.style.opacity = Math.max(0, Math.min(1, p)); return; }
    const W = window.innerWidth;
    a.over.style.transform = 'translate3d(' + ((1 - p) * W).toFixed(2) + 'px,0,0)';
    a.under.style.transform = 'translate3d(' + (-0.28 * W * p).toFixed(2) + 'px,0,0)';
    a.under.style.opacity = String(1 - 0.12 * Math.max(0, Math.min(1, p)));
  }
  function finishNav(a) {
    if (a.spring) a.spring.stop();
    const visible = a.target >= 0.5 ? a.over : a.under;
    const hidden = visible === a.over ? a.under : a.over;
    const y = visible.scrollTop;
    unlayer(a.under); unlayer(a.over);
    hidden.hidden = true; visible.hidden = false;
    window.scrollTo(0, y);
    if (navAnim === a) navAnim = null;
  }
  function animateNav(a, target, velocity, opts) {
    a.target = target;
    if (a.spring) a.spring.stop();
    a.spring = M.spring({
      from: a.p, to: target, velocity: velocity || 0,
      damping: 1, response: a.mode === 'fade' ? 0.28 : 0.4, ...(opts || {}),
      onUpdate: (v) => paintNav(a, v),
      onDone: () => finishNav(a),
    });
  }
  function viewTransition(from, to, dir) {
    const fromEl = ViewEl(from), toEl = ViewEl(to);
    // avbrytbart: går man tillbaka mitt i en rörelse vänder samma rörelse, från där den är nu
    if (navAnim) {
      const a = navAnim;
      if (a.mode === 'slide' && a.under === toEl && a.over === fromEl) { animateNav(a, 0, a.spring ? a.spring.velocity : 0); return; }
      if (a.mode === 'slide' && a.over === toEl && a.under === fromEl) { animateNav(a, 1, a.spring ? a.spring.velocity : 0); return; }
      finishNav(a);
    }
    scrollMem[from] = window.scrollY;
    const toY = dir < 0 ? (scrollMem[to] || 0) : 0;
    const instant = document.visibilityState === 'hidden' || !fromEl || fromEl.hidden;
    if (instant) {
      Object.keys(VIEW_DEPTH).forEach((n) => { ViewEl(n).hidden = n !== to; });
      window.scrollTo(0, toY);
      return;
    }
    const mode = dir === 0 || M.reducedMotion() ? 'fade' : 'slide';
    let a;
    if (dir >= 0) {
      a = { under: fromEl, over: toEl, mode };
      layer(fromEl, 'under', scrollMem[from]); layer(toEl, 'over', toY);
      paintNav(a, 0); navAnim = a; animateNav(a, 1);
    } else {
      a = { under: toEl, over: fromEl, mode };
      layer(toEl, 'under', toY); layer(fromEl, 'over', scrollMem[from]);
      paintNav(a, 1); navAnim = a; animateNav(a, 0);
    }
    window.scrollTo(0, 0);
  }

  // Svep åt höger på en undersida för att gå tillbaka; sidan följer fingret 1:1
  (function swipeBack() {
    let g = null;
    document.addEventListener('pointerdown', (e) => {
      if (navStack.length < 2 || state.alarmRinging || e.pointerType === 'mouse' && e.button !== 0) return;
      if (e.target.closest('input, textarea, select, .map, .leaflet-container')) return;
      if (e.clientX > window.innerWidth * 0.5) return;
      g = { id: e.pointerId, x0: e.clientX, y0: e.clientY, active: false, hist: [] };
    }, { passive: true });
    document.addEventListener('pointermove', (e) => {
      if (!g || e.pointerId !== g.id) return;
      const dx = e.clientX - g.x0, dy = e.clientY - g.y0;
      if (!g.active) {
        if (Math.abs(dy) > 10 && Math.abs(dy) > Math.abs(dx)) { g = null; return; }
        if (dx < 10 || dx < 1.5 * Math.abs(dy)) return;
        // starta gesten: lägg föregående sida under den nuvarande
        if (navAnim) finishNav(navAnim);
        const from = navStack[navStack.length - 1], to = navStack[navStack.length - 2];
        scrollMem[from] = window.scrollY;
        const a = { under: ViewEl(to), over: ViewEl(from), mode: 'slide', to, from };
        layer(a.under, 'under', scrollMem[to] || 0); layer(a.over, 'over', scrollMem[from]);
        window.scrollTo(0, 0);
        navAnim = a; g.active = true; g.a = a; g.x0 = e.clientX - 10;   // respektera var fingret tog tag
        document.body.classList.add('swiping');
      }
      const W = window.innerWidth;
      let x = e.clientX - g.x0;
      if (x < 0) x = M.rubberband(x, W);
      paintNav(g.a, 1 - x / W);
      g.hist.push({ x: e.clientX, t: e.timeStamp }); if (g.hist.length > 6) g.hist.shift();
    }, { passive: true });
    const end = (e) => {
      if (!g || e.pointerId !== g.id) return;
      const gg = g; g = null;
      if (!gg.active) return;
      document.body.classList.remove('swiping');
      const h = gg.hist, W = window.innerWidth;
      let v = 0;
      if (h.length >= 2) { const a = h[0], b = h[h.length - 1]; v = (b.x - a.x) / Math.max(1, (b.t - a.t)) * 1000; }
      const x = (1 - gg.a.p) * W;
      const projected = x + M.project(v);
      const commit = e.type !== 'pointercancel' && projected > W / 2;
      animateNav(gg.a, commit ? 0 : 1, -v / W);
      if (commit) {
        navStack.pop(); ignorePop++; history.back();
        viewEntered(gg.a.to);
      }
    };
    document.addEventListener('pointerup', end, { passive: true });
    document.addEventListener('pointercancel', end, { passive: true });
  })();

  function setupActiveView() {
    const { dest, mode, radius, minutes } = state.active;
    $('activeName').textContent = dest.name;
    $('activeWebNote').hidden = isNative;
    const s = $('statusLine'); s.textContent = t('active.waitingGps'); s.classList.remove('warn');
    ['bigVal', 'distVal', 'speedVal', 'etaVal'].forEach((id) => { $(id).textContent = '–'; });
    $('toAlarm').textContent = mode === 'time' ? t('active.minBefore', { min: minutes }) : t('active.atRadius', { radius: fmtRadius(radius) });
    $('bigUnit').textContent = ''; $('progressBar').style.width = '0';
    $('bigCaption').textContent = mode === 'time' ? t('active.captionTime', { min: minutes }) : t('active.captionDistance', { radius: fmtRadius(radius) });

    if (!activeMap) {
      activeMap = L.map('activeMap', { zoomControl: false }).setView([dest.lat, dest.lon], 14);
      L.tileLayer(tileUrl, tileOpts).addTo(activeMap);
    }
    const ll = [dest.lat, dest.lon];
    if (aDest) { aDest.remove(); aCircle.remove(); }
    if (aMe) { aMe.remove(); aMe = null; }
    aDest = L.marker(ll).addTo(activeMap);
    aCircle = L.circle(ll, { radius: mode === 'time' ? TIME_MODE_SAFETY_M : radius, color: '#ef4444', weight: 2, fillOpacity: 0.1, dashArray: mode === 'time' ? '6 6' : null }).addTo(activeMap);
    aFitted = false;
    setTimeout(() => { activeMap.invalidateSize(); activeMap.fitBounds(L.latLng(ll).toBounds(2 * aCircle.getRadius()), { padding: [20, 20], maxZoom: 15 }); }, 50);
  }

  let startDistance = null, startEta = null;
  function snoozeText(a, f) {
    if (!a.snooze || typeof a.snooze.target !== 'number') return t('active.snoozed');
    const left = Math.max(0, f.distance - a.snooze.target);
    return t('active.snoozedIn', { value: fmtDistStr(left) });
  }
  function renderActive() {
    const f = state.lastFix, a = state.active; if (!f || !a) return;
    const eta = f.eta;
    $('distVal').textContent = fmtDistStr(f.distance);
    const v = avgSpeed();
    $('speedVal').textContent = v != null ? Math.round(v * 3.6) + ' km/h' : '–';
    $('etaVal').textContent = eta ? t('active.etaAbout', { time: fmtTime(new Date(Date.now() + eta.sec * 1000)) }) : (f.distance < 50 ? t('active.arrived') : t('active.calculating'));

    let progress;
    if (a.mode === 'time') {
      if (eta) {
        const [val, unit] = eta.sec < 60 ? ['< 1', t('unit.min')] : eta.sec >= 3600 ? [fmtDuration(eta.sec), ''] : [String(Math.round(eta.sec / 60)), t('unit.min')];
        $('bigVal').textContent = val; $('bigUnit').textContent = unit;
        const left = eta.sec - a.minutes * 60;
        $('toAlarm').textContent = a.fired ? t('active.fired') : left <= 0 ? t('active.now') : t('active.in', { value: fmtDuration(left) });
        if (startEta == null || startEta < eta.sec) startEta = eta.sec;
        progress = 1 - Math.max(0, left) / Math.max(1, startEta - a.minutes * 60);
      } else {
        $('bigVal').textContent = '…'; $('bigUnit').textContent = '';
        progress = 0;
      }
      if (a.snooze) $('toAlarm').textContent = snoozeText(a, f);
    } else {
      const [val, unit] = fmtDist(f.distance);
      $('bigVal').textContent = val; $('bigUnit').textContent = unit;
      const toAlarm = Math.max(0, f.distance - a.radius);
      $('toAlarm').textContent = a.snooze ? snoozeText(a, f) : a.fired ? t('active.fired') : toAlarm === 0 ? t('active.now') : t('active.in', { value: fmtDistStr(toAlarm) });
      if (startDistance == null || startDistance < f.distance) startDistance = f.distance;
      progress = 1 - toAlarm / Math.max(1, startDistance - a.radius);
    }
    $('progressBar').style.width = clamp(progress * 100, 0, 100) + '%';

    const s = $('statusLine'); s.classList.remove('warn');
    let src = '';
    if (a.mode === 'time') src = !eta ? t('active.srcFetching') : eta.source === 'route' ? t('active.srcRoute') : t('active.srcSpeed');
    const tier = state.rateTier != null ? RATE_TIERS[state.rateTier] : null;
    const saver = tier && tier.interval > 1000 ? t('active.saver', { sec: Math.round(tier.interval / 1000) }) : '';
    s.textContent = t('active.updated', { time: fmtTime(new Date(f.time)), acc: Math.round(f.accuracy || 0) }) + src + saver;

    // låsskärmen: avstånd, restid och när larmet går
    const parts = [t('live.left', { dist: fmtDistStr(f.distance) })];
    if (eta) parts.push(t('live.eta', { time: fmtTime(new Date(Date.now() + eta.sec * 1000)) }));
    const when = $('toAlarm').textContent;
    parts.push(a.snooze || a.fired ? when : t('live.alarm', { when: when.charAt(0).toLowerCase() + when.slice(1) }));
    updateLive(t('live.title', { name: a.dest.name }), parts.join(' · '), progress);

    const me = [f.lat, f.lon];
    if (!aMe) aMe = L.marker(me, { icon: L.divIcon({ className: '', html: '<div class="me-dot"></div>', iconSize: [18, 18], iconAnchor: [9, 9] }) }).addTo(activeMap);
    else aMe.setLatLng(me);
    if (!aFitted || !activeMap.getBounds().contains(me)) { activeMap.fitBounds(L.latLngBounds([me, aDest.getLatLng()]).pad(0.2), { maxZoom: 16 }); aFitted = true; }
  }

  // ---------- Inställningsvy ----------
  function renderSettings() {
    const s = getSettings();
    document.querySelectorAll('#defModeSeg button').forEach((b) => b.classList.toggle('on', b.dataset.mode === s.mode));
    $('defRadius').value = s.radius; $('defRadiusOut').textContent = fmtRadius(s.radius);
    $('defMinutes').value = s.minutes; paintRange($('defMinutes')); paintRange($('defRadius')); $('defMinutesOut').textContent = s.minutes + ' ' + t('unit.min');
    const sel = $('langSelect');
    sel.innerHTML = '<option value="auto">' + escapeHtml(t('settings.languageAuto')) + '</option>' +
      Object.values(I18N).map((l) => '<option value="' + l.code + '">' + escapeHtml(l.name) + '</option>').join('');
    sel.value = I18N[s.lang] ? s.lang : 'auto';
    $('batterySaver').checked = s.batterySaver;
    $('snoozePct').value = s.snoozePct; paintRange($('snoozePct')); $('snoozePctOut').textContent = s.snoozePct + ' %';
    $('aboutVersion').textContent = t('about.version', { version: VERSION });
    $('soundNative').hidden = !isNative; $('soundWeb').hidden = isNative;
    if (isNative) {
      if (s.soundTitle) $('soundName').textContent = s.soundTitle;
      else {
        $('soundName').textContent = t('sound.phoneDefault');
        AlarmSound.getDefault().then((r) => { if (r && r.title) $('soundName').textContent = t('sound.defaultNamed', { name: r.title }); }).catch(() => {});
      }
    }
  }
  function applyDefaults() {
    const s = getSettings();
    setMode(s.mode); setRadius(s.radius); setMinutes(s.minutes);
  }

  let meMarker = null;
  async function locateMe(silent) {
    if (!silent) toast(t('pos.getting'), 2000);
    try {
      const p = await getCurrentPosition();
      if (!state.dest || !silent) map.setView([p.lat, p.lon], 15);
      if (!meMarker) meMarker = L.circleMarker([p.lat, p.lon], { radius: 7, color: '#fff', weight: 3, fillColor: '#2f6bd8', fillOpacity: 1 }).addTo(map);
      else meMarker.setLatLng([p.lat, p.lon]);
      if (!silent) toast(t('pos.here'));
    } catch (e) {
      const denied = e && (e.code === 1 || e.code === 'NOT_AUTHORIZED');
      if (denied) toast(t('pos.denied'), 6000);
      else if (!silent) toast(t('pos.failed'));
    }
  }

  // ---------- Händelser ----------
  $('searchInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); search(e.target.value); e.target.blur(); } });
  $('searchInput').addEventListener('search', (e) => { if (e.target.value) search(e.target.value); else $('results').hidden = true; });

  $('myPosBtn').addEventListener('click', () => locateMe(false));

  document.querySelectorAll('#setupView .segmented button').forEach((b) => b.addEventListener('click', () => { setMode(b.dataset.mode); fitDest(); }));
  $('radius').addEventListener('input', (e) => setRadius(+e.target.value));
  document.querySelectorAll('#radiusChips button').forEach((b) => b.addEventListener('click', () => { setRadius(+b.dataset.r); fitDest(); }));
  $('minutes').addEventListener('input', (e) => setMinutes(+e.target.value));
  document.querySelectorAll('#minuteChips button').forEach((b) => b.addEventListener('click', () => setMinutes(+b.dataset.m)));

  $('startBtn').addEventListener('click', () => {
    if (state.dest) window.GeoMotion.haptic('light');
    if (state.dest) state.startPromise = startAlarm({ dest: state.dest, mode: state.mode, radius: state.radius, minutes: state.minutes });
  });
  $('stopBtn').addEventListener('click', stopAlarm);
  $('dismissBtn').addEventListener('click', stopAlarm);
  $('snoozeBtn').addEventListener('click', snoozeAlarm);
  $('snoozePct').addEventListener('input', (e) => {
    const v = +e.target.value; $('snoozePctOut').textContent = v + ' %'; setSettings({ snoozePct: v });
  });
  $('batterySaver').addEventListener('change', (e) => {
    setSettings({ batterySaver: e.target.checked });
    state.rateTier = null; if (state.lastFix) adjustRate(state.lastFix.distance);
  });
  $('saveBtn').addEventListener('click', savePlace);

  $('testBtn').addEventListener('click', async () => {
    unlockAudio();
    if (soundPlaying()) { stopSound(); $('testBtn').textContent = t('setup.test'); return; }
    await startSound(0); $('testBtn').textContent = t('setup.testStop');
    await prepareNotifications();
    setTimeout(() => { if (!state.alarmRinging) { stopSound(); $('testBtn').textContent = t('setup.test'); } }, 5000);
  });

  $('settingsBtn').addEventListener('click', () => { if (navStack[navStack.length - 1] === 'settings') goBack(); else showView('settings'); });
  $('homeBtn').addEventListener('click', () => { if (!state.active) showView('setup'); });
  $('addPlaceBtn').addEventListener('click', () => { showView('setup'); $('searchInput').focus(); toast(t('places.addToast')); });

  document.querySelectorAll('#defModeSeg button').forEach((b) => b.addEventListener('click', () => {
    setSettings({ mode: b.dataset.mode }); renderSettings(); setMode(b.dataset.mode);
  }));
  $('defRadius').addEventListener('input', (e) => { $('defRadiusOut').textContent = fmtRadius(+e.target.value); });
  $('defRadius').addEventListener('change', (e) => { setSettings({ radius: +e.target.value }); setRadius(+e.target.value); toast(t('settings.radiusSaved')); });
  $('defMinutes').addEventListener('input', (e) => { $('defMinutesOut').textContent = e.target.value + ' ' + t('unit.min'); });
  $('defMinutes').addEventListener('change', (e) => { setSettings({ minutes: +e.target.value }); setMinutes(+e.target.value); toast(t('settings.minutesSaved')); });
  $('langSelect').addEventListener('change', (e) => {
    setSettings({ lang: e.target.value });
    setLanguage(e.target.value);
    renderAfterLanguage();
  });

  $('moreTipsBtn').addEventListener('click', () => showView('tips'));
  $('openTipsBtn').addEventListener('click', () => showView('tips'));
  $('tipsBackBtn').addEventListener('click', goBack);

  if (isNative) {
    $('pickSoundBtn').addEventListener('click', async () => {
      stopSound(); $('previewSoundBtn').textContent = t('sound.listen');
      try {
        const r = await AlarmSound.pick({ current: getSettings().soundUri });
        if (r && r.uri) { setSettings({ soundUri: r.uri, soundTitle: r.title || t('sound.custom') }); renderSettings(); toast(t('sound.saved')); }
      } catch { toast(t('sound.pickFailed')); }
    });
    $('previewSoundBtn').addEventListener('click', async () => {
      if (nativeSoundOn) { stopSound(); $('previewSoundBtn').textContent = t('sound.listen'); return; }
      await startSound(0); $('previewSoundBtn').textContent = t('sound.stop');
      setTimeout(() => { if (!state.alarmRinging && nativeSoundOn) { stopSound(); $('previewSoundBtn').textContent = t('sound.listen'); } }, 8000);
    });
  }

  $('exportBtn').addEventListener('click', () => {
    const json = JSON.stringify(exportData(), null, 2);
    showJsonBox(json, false);
    if (!isNative) {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
      a.download = t('move.fileName') + '-' + new Date().toISOString().slice(0, 10) + '.json';
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    } else {
      $('jsonHint').textContent = t('move.exportHintNative');
    }
  });
  $('copyJsonBtn').addEventListener('click', async () => {
    toast((await copyText($('jsonText').value)) ? t('move.copied') : t('move.copyManual'));
  });
  $('importBtn').addEventListener('click', () => { showJsonBox('', true); $('importFile').click(); });
  $('importFile').addEventListener('change', async (e) => {
    const file = e.target.files && e.target.files[0]; e.target.value = '';
    if (!file) return;
    const text = await file.text();
    $('jsonText').value = text.length > 20000 ? text.slice(0, 20000) + '\n…' : text;
    runImport(text);
  });
  $('applyJsonBtn').addEventListener('click', () => runImport($('jsonText').value));
  async function runImport(text) {
    try {
      const { added, skipped, failed } = await importAny(text);
      toast((added === 1 ? t('import.result1') : t('import.result', { added })) + (skipped ? t('import.skipped', { n: skipped }) : '') +
        (failed ? t('import.failedN', { n: failed }) : ''), 6000);
      $('jsonBox').hidden = true;
    } catch (err) {
      toast(err.message || t('import.failed'), 5000);
    }
  }

  // ---------- Mitt Smarta Hem: reklamruta och om-sida ----------
  function renderPromo() {
    const c = window.GEOLARM_CONFIG || {};
    const link = (id, url) => { const el = $(id); if (!el) return; el.hidden = !url; if (url) el.href = url; };
    link('youtubeLink', c.youtubeUrl); link('websiteLink', c.websiteUrl); link('supportLink', c.supportUrl);
    link('mshYoutube', c.youtubeUrl); link('mshWebsite', c.websiteUrl); link('mshCoffee', c.supportUrl);
    link('sourceLink', c.sourceUrl);
    $('promoCard').hidden = !c.showPromo || !(c.youtubeUrl || c.websiteUrl || c.supportUrl);
  }
  // Klick på själva reklamrutan (inte på en knapp) öppnar om-sidan
  $('promoCard').addEventListener('click', (e) => { if (!e.target.closest('a')) showView('msh'); });
  $('openMshBtn').addEventListener('click', () => showView('msh'));
  $('mshBadge').addEventListener('click', () => { if (!state.active) showView('msh'); });
  $('mshBackBtn').addEventListener('click', goBack);
  // Licenstexterna är långa och läses in först när de öppnas
  $('licenses').addEventListener('toggle', async () => {
    const pre = $('licensesText');
    if (!$('licenses').open || pre.dataset.loaded) return;
    try {
      const res = await fetch('licenses.txt');
      if (!res.ok) throw new Error('HTTP ' + res.status);
      pre.textContent = await res.text(); pre.dataset.loaded = '1';
    } catch { pre.textContent = t('license.failed'); }
  });
  // I Android-appen öppnas externa länkar i telefonens webbläsare
  if (isNative) {
    document.addEventListener('click', (e) => {
      const a = e.target.closest('a[href^="http"]');
      if (!a) return;
      e.preventDefault();
      window.location.href = a.href;
    });
  }

  // ---------- Tema (ljust / mörkt) ----------
  const darkQuery = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
  function applyTheme() {
    const pref = getSettings().theme;
    const dark = pref === 'dark' || (pref === 'auto' && darkQuery && darkQuery.matches);
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', dark ? '#0e1012' : '#f4f3ef');
    if (StatusBar) StatusBar.setStyle({ style: dark ? 'DARK' : 'LIGHT' }).catch(() => {});
    document.querySelectorAll('#themeSeg button').forEach((b) => b.classList.toggle('on', b.dataset.themeOpt === pref));
  }
  if (darkQuery) {
    const onChange = () => { if (getSettings().theme === 'auto') applyTheme(); };
    if (darkQuery.addEventListener) darkQuery.addEventListener('change', onChange); else darkQuery.addListener(onChange);
  }
  document.querySelectorAll('#themeSeg button').forEach((b) => b.addEventListener('click', () => {
    setSettings({ theme: b.dataset.themeOpt }); applyTheme();
  }));

  /** Uppdaterar texter som byggs i koden när språket ändras. */
  function renderAfterLanguage() {
    setMinutes(state.minutes); setRadius(state.radius);
    if (!isNative) $('gmapsTip').innerHTML = t('setup.gmapsTipWeb_html');
    renderPlaces(); renderSettings();
    if (state.dest) setDest(state.dest, false);
    if (state.active) setupActiveView(), renderActive();
  }

  // Fyll reglagens spår fram till handtaget (Apple-stil)
  function paintRange(el) {
    const min = +el.min || 0, max = +el.max || 100;
    el.style.setProperty('--fill', ((+el.value - min) / (max - min)) * 100 + '%');
  }
  const paintAllRanges = () => document.querySelectorAll('input[type=range]').forEach(paintRange);
  document.addEventListener('input', (e) => { if (e.target.matches && e.target.matches('input[type=range]')) paintRange(e.target); });

  // Kantlinje under toppfältet bara när innehållet rullat in under det
  const topbarEl = document.querySelector('.topbar');
  const onScroll = () => topbarEl.classList.toggle('scrolled', window.scrollY > 2);
  window.addEventListener('scroll', onScroll, { passive: true }); onScroll();

  // ---------- Start ----------
  setLanguage(getSettings().lang);
  applyTheme();
  renderPromo();
  $('webNote').hidden = isNative;
  $('webShareNote').hidden = isNative;
  $('quickHint').hidden = !isNative;
  if (!isNative) $('gmapsTip').innerHTML = t('setup.gmapsTipWeb_html');
  applyDefaults();
  renderPlaces();

  if (isNative && LocalNotif) {
    LocalNotif.addListener('localNotificationActionPerformed', () => { if (state.alarmRinging) $('alarmOverlay').hidden = false; });
  }

  const saved = load(LS.active, null);
  if (saved && saved.dest && !saved.fired) {
    setMode(saved.mode); setRadius(saved.radius); setMinutes(saved.minutes || state.minutes); setDest(saved.dest);
    state.startPromise = startAlarm(saved, true);
    if (!isNative) {
      toast(t('active.resumed'), 6000);
      document.addEventListener('pointerdown', unlockAudio, { once: true });
    }
  } else {
    if (saved) save(LS.active, null);
    // Fråga om platsbehörighet direkt och visa var användaren är
    locateMe(true);
  }

  // Delning från andra appar: Android-appen via ShareReceiver, webbappen via Web Share Target (?share_text=…)
  if (isNative && ShareReceiver) {
    ShareReceiver.addListener('share', (d) => handleShare(d || {}));
    ShareReceiver.getPending().then((r) => { if (r && r.share) handleShare(r.share); }).catch(() => {});
  } else {
    const qp = new URLSearchParams(location.search);
    if (qp.has('share_text') || qp.has('share_url') || qp.has('share_title')) {
      const share = { title: qp.get('share_title') || '', text: qp.get('share_text') || '', url: qp.get('share_url') || '' };
      history.replaceState(null, '', location.pathname);
      handleShare(share);
    }
    if (qp.has('start')) { const id = qp.get('start'); history.replaceState(null, '', location.pathname); quickStart(id); }
  }
  // Snabbstart från genväg på hemskärmen / appikonen
  if (isNative && Shortcuts) {
    try {
      Shortcuts.addListener('start', (d) => { if (d && d.placeId) quickStart(d.placeId); });
      Shortcuts.getPending().then((r) => { if (r && r.start && r.start.placeId) quickStart(r.start.placeId); }).catch(() => {});
    } catch { /* äldre app utan genvägsstöd */ }
  }

  if (!isNative && 'serviceWorker' in navigator && location.protocol !== 'file:') {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }

  // för automatiska tester
  window.__geolarm = { VERSION, state, haversine, onFix, estimateRemaining, exportData, importData, importAny, coordsFromString, handleShare, t, setLanguage };
})();
