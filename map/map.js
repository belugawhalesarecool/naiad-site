// Naiad river map. MapLibre GL (vector tiles, smooth zoom) on OpenFreeMap's
// OpenStreetMap basemap, recolored to match the naiad site in light and dark.
// Loads data/survey.geojson (real runs) or data/demo.geojson (simulated).
(function () {
  const BASE = new URL('.', document.currentScript.src);
  const $ = (id) => document.getElementById(id);
  const root = document.documentElement;
  const css = (n) => getComputedStyle(root).getPropertyValue(n).trim();
  const darkMq = matchMedia('(prefers-color-scheme: dark)');
  const still = matchMedia('(prefers-reduced-motion: reduce)');
  const phone = matchMedia('(max-width: 720px)');
  const isDark = () => (root.dataset.theme ? root.dataset.theme === 'dark' : darkMq.matches);
  const styleUrl = () => 'https://tiles.openfreemap.org/styles/' + (isDark() ? 'dark' : 'positron');

  const LABEL = { green: 'healthy', yellow: 'worth a look', red: 'outside a standard', unknown: 'no data' };
  const PARAMS = [
    { k: 'do_mg_l', name: 'dissolved oxygen', unit: 'mg/L', nd: 1, min: 0, max: 14,
      ok: [[5, 14]], near: [[4, 5]], std: 'NJ standard: never under 4.0 · daily average 5.0 or more' },
    { k: 'ph', name: 'pH', unit: '', nd: 2, min: 5, max: 10,
      ok: [[6.8, 8.2]], near: [[6.5, 6.8], [8.2, 8.5]], std: 'NJ standard: 6.5 to 8.5' },
    { k: 'ec_us_cm', name: 'conductivity', unit: 'µS/cm', nd: 0, min: 0, max: 2500,
      ok: [[0, 770]], near: [[770, 1500]], std: 'no NJ limit · over ~770 is worth a look' },
    { k: 'temp_c', name: 'temperature', unit: '°C', nd: 1, min: 0, max: 35,
      ok: [[0, 28]], near: [[28, 31]], std: 'NJ standard: under 31 °C' },
  ];
  const ICON = {
    source: '<svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="3" fill="#1b1500"/></svg>',
    debris: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M6 2h4M6.5 2v2.2C5 5 4.5 6 4.5 7.5V13a1 1 0 0 0 1 1h5a1 1 0 0 0 1-1V7.5c0-1.5-.5-2.5-2-3.3V2"/></svg>',
    sheen: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M8 2.5S4 7 4 9.8a4 4 0 0 0 8 0C12 7 8 2.5 8 2.5z"/></svg>',
  };

  let data = null, demo = false, styleReady = false, introDone = false;
  let hovered = null, selected = null, srcMarkers = [];

  // ------------------------------------------------------------------ map --
  const map = new maplibregl.Map({
    container: 'map', style: styleUrl(), center: [-74.302, 40.655], zoom: 12.4,
    attributionControl: { compact: true }, dragRotate: false, pitchWithRotate: false, touchPitch: false,
    maxZoom: 19, minZoom: 9, fadeDuration: 250,
  });
  map.touchZoomRotate.disableRotation();
  map.keyboard.disableRotation();

  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmt = (v, nd) => (v === null || v === undefined ? '–' : Number(v).toLocaleString(undefined, { minimumFractionDigits: nd, maximumFractionDigits: nd }));
  const when = (t) => (t && !demo ? new Date(t * 1000).toLocaleString(undefined, { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' }) : '');

  function hav(a, b) {
    const R = 6371008.8, r = Math.PI / 180;
    const dp = (b[1] - a[1]) * r, dl = (b[0] - a[0]) * r;
    const h = Math.sin(dp / 2) ** 2 + Math.cos(a[1] * r) * Math.cos(b[1] * r) * Math.sin(dl / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(h));
  }
  // MapLibre hands back array properties as JSON strings
  const labelsOf = (p) => (typeof p.labels === 'string' ? JSON.parse(p.labels) : p.labels || []);
  const lineLen = (c) => c.slice(1).reduce((s, p, i) => s + hav(c[i], p), 0);

  function bounds(features) {
    const b = new maplibregl.LngLatBounds();
    features.forEach((f) => {
      const g = f.geometry;
      (g.type === 'Point' ? [g.coordinates] : g.coordinates).forEach((c) => b.extend(c));
    });
    return b;
  }

  function padding() {
    const card = $('card').getBoundingClientRect(), shell = document.querySelector('.shell').getBoundingClientRect();
    if (phone.matches) return { top: 70, left: 30, right: 30, bottom: Math.min(card.height, shell.height * 0.5) + 30 };
    return { top: 50, bottom: 50, right: 90, left: card.right - shell.left + 40 };
  }
  const dur = (ms) => (still.matches ? 0 : ms);

  // -------------------------------------------------------------- styling --
  function tint() {
    const d = isDark();
    const set = (id, prop, val) => { if (map.getLayer(id)) try { map.setPaintProperty(id, prop, val); } catch (e) { /* layer lacks prop */ } };
    set('background', 'background-color', css('--bg'));
    set('water', 'fill-color', d ? '#0f2f2c' : '#bcdcd7');
    set('waterway', 'line-color', d ? '#1a4843' : '#9bcac3');
    ['park', 'landuse_park', 'landcover_wood'].forEach((id) => set(id, 'fill-color', d ? '#0e1d1a' : '#dbe7e0'));
    set('landuse_residential', 'fill-color', d ? '#0d1716' : '#e3e9e8');
    set('building', 'fill-color', d ? '#121f1e' : '#dde5e4');
  }

  function statusColor() {
    return ['match', ['get', 'status'], 'green', css('--good'), 'yellow', css('--warn'), 'red', css('--bad'), css('--none')];
  }

  function addLayers() {
    if (!data || !styleReady || map.getSource('survey')) return;
    tint();
    map.addSource('survey', { type: 'geojson', data, generateId: true });
    const seg = ['==', ['get', 'kind'], 'segment'];
    const pin = ['in', ['get', 'kind'], ['literal', ['debris', 'sheen']]];
    const sel = ['boolean', ['feature-state', 'selected'], false];
    const hov = ['boolean', ['feature-state', 'hover'], false];
    map.addLayer({ id: 'seg-glow', type: 'line', source: 'survey', filter: seg,
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': statusColor(), 'line-blur': ['interpolate', ['linear'], ['zoom'], 12, 4, 17, 12],
        'line-width': ['interpolate', ['exponential', 1.6], ['zoom'], 11, 7, 15, 14, 19, 28],
        'line-opacity': ['case', sel, 0.45, isDark() ? 0.22 : 0.18] } });
    map.addLayer({ id: 'seg-casing', type: 'line', source: 'survey', filter: seg,
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': css('--panel'), 'line-opacity': ['case', sel, 1, 0.9],
        'line-width': ['interpolate', ['exponential', 1.6], ['zoom'], 11, 4.5, 15, 8.5, 19, 20] } });
    map.addLayer({ id: 'seg', type: 'line', source: 'survey', filter: seg,
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': statusColor(),
        'line-width': ['interpolate', ['exponential', 1.6], ['zoom'], 11, ['case', hov, 4, 2.5], 15, ['case', hov, 8, 5.5], 19, ['case', hov, 18, 14]] } });
    map.addLayer({ id: 'pins', type: 'circle', source: 'survey', filter: pin, minzoom: 12.5,
      paint: { 'circle-color': ['match', ['get', 'kind'], 'sheen', '#9a6ad6', css('--river')],
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 12.5, ['case', hov, 4, 2.5], 16, ['case', hov, 8, 6], 19, ['case', hov, 11, 9]],
        'circle-stroke-color': css('--panel'), 'circle-stroke-width': ['interpolate', ['linear'], ['zoom'], 13, 1, 16, 2.5],
        'circle-opacity': ['interpolate', ['linear'], ['zoom'], 12.5, 0, 13.2, 1],
        'circle-stroke-opacity': ['interpolate', ['linear'], ['zoom'], 12.5, 0, 13.2, 1] } });
    if (selected !== null) map.setFeatureState({ source: 'survey', id: selected }, { selected: true });
    if (!introDone) intro();
  }

  function intro() {
    introDone = true;
    const b = bounds(data.features);
    if (b.isEmpty()) return;
    const cam = map.cameraForBounds(b, { padding: padding() });
    if (!cam) return;
    map.jumpTo({ center: cam.center, zoom: cam.zoom - 1.2 });
    map.easeTo({ center: cam.center, zoom: cam.zoom, duration: dur(1800), easing: (t) => 1 - Math.pow(1 - t, 3) });
  }

  map.on('style.load', () => { styleReady = true; addLayers(); });
  const onTheme = () => {
    styleReady = false;
    map.setStyle(styleUrl(), { diff: false });
  };
  darkMq.addEventListener('change', onTheme);
  new MutationObserver(onTheme).observe(root, { attributes: true, attributeFilter: ['data-theme'] });

  // ---------------------------------------------------------- interaction --
  const tip = $('tip');
  function setHover(id) {
    if (hovered === id) return;
    if (hovered !== null) map.setFeatureState({ source: 'survey', id: hovered }, { hover: false });
    hovered = id;
    if (id !== null) map.setFeatureState({ source: 'survey', id }, { hover: true });
  }
  function tipHtml(p) {
    if (p.kind === 'segment') {
      return `<b><i class="dot ${p.status}"></i>${LABEL[p.status] || 'no data'}</b>DO ${fmt(p.do_mg_l, 1)} mg/L · ${fmt(p.ec_us_cm, 0)} µS/cm`;
    }
    if (p.kind === 'debris') return `<b>floating trash</b>${esc(labelsOf(p).join(', '))}`;
    return '<b>possible sheen</b>camera flag';
  }
  ['seg', 'pins'].forEach((layer) => {
    map.on('mousemove', layer, (e) => {
      const f = e.features[0];
      map.getCanvas().style.cursor = 'pointer';
      setHover(f.id);
      tip.innerHTML = tipHtml(f.properties);
      tip.style.left = e.point.x + 'px';
      tip.style.top = e.point.y + 'px';
      tip.hidden = false;
    });
    map.on('mouseleave', layer, () => { map.getCanvas().style.cursor = ''; setHover(null); tip.hidden = true; });
    map.on('click', layer, (e) => { const f = e.features[0]; select(f.id, f.properties, f.geometry); });
  });
  map.on('click', (e) => {
    if (!map.getLayer('seg')) return;
    if (!map.queryRenderedFeatures(e.point, { layers: ['seg', 'pins'] }).length) overview();
  });
  map.on('movestart', () => { tip.hidden = true; });

  function select(id, props, geom) {
    if (selected !== null && map.getSource('survey')) map.setFeatureState({ source: 'survey', id: selected }, { selected: false });
    selected = id;
    if (id !== null && map.getSource('survey')) map.setFeatureState({ source: 'survey', id }, { selected: true });
    showDetail(props, geom);
    $('card').classList.remove('min');
    requestAnimationFrame(() => {
      if (geom.type === 'Point') {
        map.flyTo({ center: geom.coordinates, zoom: Math.max(map.getZoom(), 16.5), padding: padding(), duration: dur(1400), essential: true });
      } else {
        const b = bounds([{ geometry: geom }]);
        const cam = map.cameraForBounds(b, { padding: padding(), maxZoom: 17.5 });
        map.flyTo({ center: cam.center, zoom: Math.max(map.getZoom(), Math.min(cam.zoom, 16.5)), padding: padding(), duration: dur(1100), essential: true });
      }
    });
  }

  // ---------------------------------------------------------------- panel --
  function track(p, v) {
    const pct = (x) => ((Math.min(Math.max(x, p.min), p.max) - p.min) / (p.max - p.min)) * 100;
    const band = (r, cls) => `<i class="${cls}" style="left:${pct(r[0])}%;width:${pct(r[1]) - pct(r[0])}%"></i>`;
    const tick = v === null || v === undefined ? '' : `<i class="tick" style="left:${pct(v)}%"></i>`;
    return `<span class="track">${p.ok.map((r) => band(r, 'ok')).join('')}${p.near.map((r) => band(r, 'near')).join('')}${tick}</span>`;
  }

  function paramsHtml(props) {
    return PARAMS.map((p) => `<li>
      <span class="name">${p.name}</span>
      <span class="val">${fmt(props[p.k], p.nd)}${p.unit ? `<em>${p.unit}</em>` : ''}</span>
      ${track(p, props[p.k])}
      <span class="std">${p.std}</span></li>`).join('');
  }

  function showDetail(p, geom) {
    const st = p.status || 'unknown';
    const params = $('dParams'), photo = $('dPhoto');
    photo.hidden = true;
    let meta = '';
    if (p.kind === 'segment') {
      $('dKind').textContent = `river stretch · ${Math.round(lineLen(geom.coordinates))} m · ${p.n} readings`;
      $('dStatus').innerHTML = `<i class="dot ${st}"></i>${LABEL[st]}`;
      params.innerHTML = paramsHtml(p);
      meta = when(p.t_start);
    } else if (p.kind === 'source') {
      $('dKind').textContent = 'traced pollution source';
      $('dStatus').innerHTML = `<i class="dot ${st}"></i>${LABEL[st]}`;
      params.innerHTML = paramsHtml(p);
      meta = `the plume ends here · peak ${esc(p.signal === 'ec' ? 'conductivity' : p.signal || '')} ${fmt(p.peak_signal, 0)} µS/cm · readings taken after a 60 s hold`;
      if (when(p.t)) meta += ' · ' + when(p.t);
    } else {
      const trash = p.kind === 'debris';
      $('dKind').textContent = trash ? 'floating trash · spotted by the camera' : 'possible oil sheen · spotted by the camera';
      const labels = labelsOf(p);
      $('dStatus').textContent = trash ? labels.join(' + ') || 'trash' : 'possible sheen';
      params.innerHTML = '';
      meta = trash ? 'Flagged for the next Project Agos cleanup.' : 'The sheen detector is experimental. Check the photo before trusting it.';
      if (when(p.t)) meta += ' · ' + when(p.t);
      if (p.photo) { photo.src = p.photo; photo.alt = $('dStatus').textContent; photo.hidden = false; }
    }
    $('dMeta').textContent = meta;
    $('overview').hidden = true;
    $('detail').hidden = false;
    $('card').scrollTop = 0;
  }

  function overview() {
    if (selected !== null && map.getSource('survey')) map.setFeatureState({ source: 'survey', id: selected }, { selected: false });
    selected = null;
    $('detail').hidden = true;
    $('overview').hidden = false;
  }
  $('back').addEventListener('click', overview);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') overview(); });
  $('grab').addEventListener('click', () => $('card').classList.toggle('min'));

  $('zin').addEventListener('click', () => map.zoomIn({ duration: dur(450) }));
  $('zout').addEventListener('click', () => map.zoomOut({ duration: dur(450) }));
  $('fit').addEventListener('click', () => {
    if (!data) return;
    map.fitBounds(bounds(data.features), { padding: padding(), duration: dur(1200) });
  });

  function summarize() {
    const segs = data.features.filter((f) => f.properties.kind === 'segment');
    const len = { green: 0, yellow: 0, red: 0, unknown: 0 };
    let total = 0, readings = 0;
    segs.forEach((f) => {
      const l = lineLen(f.geometry.coordinates);
      len[f.properties.status in len ? f.properties.status : 'unknown'] += l;
      total += l;
      readings += f.properties.n || 0;
    });
    $('sDist').innerHTML = total >= 1000 ? `${fmt(total / 1000, 1)}<em>km</em>` : `${fmt(total, 0)}<em>m</em>`;
    $('sReadings').textContent = fmt(readings, 0);
    const sources = data.features.filter((f) => f.properties.kind === 'source');
    $('sSources').textContent = sources.length;

    const order = ['green', 'yellow', 'red', 'unknown'];
    $('bar').innerHTML = order.filter((k) => len[k] > 0).map((k) => `<i class="${k}" style="width:${(len[k] / total) * 100}%" title="${LABEL[k]}"></i>`).join('');
    $('barKey').innerHTML = order.filter((k) => len[k] > 0)
      .map((k) => `<li><i class="dot ${k}"></i><b>${Math.round((len[k] / total) * 100)}%</b>&nbsp;${LABEL[k]}</li>`).join('');
    if (!total) $('health').hidden = true;

    // Things worth flying to: sources first, then camera finds.
    const finds = data.features
      .map((f, i) => ({ f, i }))
      .filter(({ f }) => f.properties.kind !== 'segment')
      .sort((a, b) => ['source', 'sheen', 'debris'].indexOf(a.f.properties.kind) - ['source', 'sheen', 'debris'].indexOf(b.f.properties.kind));
    $('finds').innerHTML = finds.length ? finds.map(({ f, i }) => {
      const p = f.properties;
      const title = p.kind === 'source' ? 'traced pollution source' : p.kind === 'sheen' ? 'possible oil sheen' : 'floating trash';
      const sub = p.kind === 'source' ? `${fmt(p.ec_us_cm, 0)} µS/cm · DO ${fmt(p.do_mg_l, 1)} mg/L` : p.kind === 'debris' ? esc(labelsOf(p).join(', ')) : 'camera flag';
      return `<li><button type="button" data-i="${i}"><span class="ico ${p.kind}">${ICON[p.kind]}</span><span>${title}<small>${sub}</small></span><span class="go" aria-hidden="true">→</span></button></li>`;
    }).join('') : '<li class="fine">nothing flagged yet</li>';
    $('finds').querySelectorAll('button').forEach((b) => b.addEventListener('click', () => {
      const i = +b.dataset.i, f = data.features[i];
      select(i, f.properties, f.geometry);  // generateId numbers features in order
    }));

    sources.forEach((f) => {
      const el = document.createElement('div');
      el.className = 'src-marker';
      el.setAttribute('role', 'button');
      el.setAttribute('aria-label', 'traced pollution source');
      el.addEventListener('click', (e) => { e.stopPropagation(); select(data.features.indexOf(f), f.properties, f.geometry); });
      srcMarkers.push(new maplibregl.Marker({ element: el }).setLngLat(f.geometry.coordinates).addTo(map));
    });
  }

  function load(name) {
    return fetch(new URL('data/' + name, BASE)).then((r) => (r.ok ? r.json() : Promise.reject(new Error(name + ' ' + r.status))));
  }
  load('survey.geojson')
    .catch(() => load('demo.geojson'))
    .then((fc) => {
      data = fc;
      demo = !!(fc.properties && fc.properties.demo);
      $('demo').hidden = !demo;
      if (fc.properties && fc.properties.river) $('where').textContent = fc.properties.river.toLowerCase().replace(', ', ' · ');
      summarize();
      addLayers();
    })
    .catch((e) => {
      console.error('could not load map data', e);
      $('sDist').textContent = '–';
    });

  phone.addEventListener('change', () => map.resize());
})();
