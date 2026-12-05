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

  const LABEL = { green: 'healthy', yellow: 'worth a closer look', red: 'something\'s wrong', unknown: 'no reading' };
  const PARAMS = [
    { k: 'do_mg_l', name: 'oxygen', unit: 'mg/L', nd: 1, min: 0, max: 14,
      ok: [[5, 14]], near: [[4, 5]], std: 'Fish need at least 4. Healthy water has 5 or more.' },
    { k: 'ph', name: 'pH', unit: '', nd: 2, min: 5, max: 10,
      ok: [[6.8, 8.2]], near: [[6.5, 6.8], [8.2, 8.5]], std: 'Healthy rivers sit between 6.5 and 8.5.' },
    { k: 'ec_us_cm', name: 'dissolved salts', unit: 'µS/cm', nd: 0, min: 0, max: 2500,
      ok: [[0, 770]], near: [[770, 1500]], std: 'Usually under about 770 here. Sewage and road salt push it up.' },
    { k: 'temp_c', name: 'water temperature', unit: '°C', nd: 1, min: 0, max: 35,
      ok: [[0, 28]], near: [[28, 31]], std: 'Should stay under 31 °C.' },
  ];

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
    set('water', 'fill-color', d ? '#10233a' : '#bcd6ec');
    set('waterway', 'line-color', d ? '#1e4066' : '#8fb9e0');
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
      paint: { 'circle-color': ['match', ['get', 'kind'], 'sheen', css('--sheen'), css('--river')],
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
      return `<b><i class="sw ${p.status}"></i>${LABEL[p.status] || 'no reading'}</b>oxygen ${fmt(p.do_mg_l, 1)} mg/L`;
    }
    if (p.kind === 'debris') return `<b>trash</b>${esc(labelsOf(p).join(' and '))}, seen on camera`;
    return '<b>possible oil slick</b>seen on camera';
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
      $('dKind').textContent = `${Math.round(lineLen(geom.coordinates))} m of river · ${p.n} samples`;
      $('dStatus').innerHTML = `<i class="sw ${st}"></i>${LABEL[st]}`;
      params.innerHTML = paramsHtml(p);
      meta = when(p.t_start);
    } else if (p.kind === 'source') {
      $('dKind').textContent = 'where pollution gets in';
      $('dStatus').innerHTML = `<i class="sw ${st}"></i>${LABEL[st]}`;
      params.innerHTML = paramsHtml(p);
      meta = 'Naiad followed the dirty water upstream until it stopped getting stronger, then sat still for a minute to take these readings. We pass spots like this to Union County Parks and NJDEP.';
      if (when(p.t)) meta += ' · ' + when(p.t);
    } else {
      const trash = p.kind === 'debris';
      $('dKind').textContent = trash ? 'trash, seen on camera' : 'seen on camera';
      const labels = labelsOf(p);
      $('dStatus').textContent = trash ? labels.join(' and ') || 'trash' : 'possible oil slick';
      params.innerHTML = '';
      meta = trash ? 'On the list for the next Project Agos cleanup.' : 'The camera is still learning to spot oil, so we check these by eye before reporting them.';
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
      .map((k) => `<li><i class="sw ${k}"></i>${LABEL[k]}<span class="v">${Math.round((len[k] / total) * 100)}%</span></li>`).join('');
    if (!total) $('health').hidden = true;

    // Things worth flying to: sources first, then camera finds.
    const finds = data.features
      .map((f, i) => ({ f, i }))
      .filter(({ f }) => f.properties.kind !== 'segment')
      .sort((a, b) => ['source', 'sheen', 'debris'].indexOf(a.f.properties.kind) - ['source', 'sheen', 'debris'].indexOf(b.f.properties.kind));
    $('findsHead').textContent = 'what we found';
    $('finds').innerHTML = finds.length ? finds.map(({ f, i }) => {
      const p = f.properties;
      const name = p.kind === 'source' ? 'where pollution gets in' : p.kind === 'sheen' ? 'possible oil slick' : esc(labelsOf(p).join(' and ') || 'trash');
      const v = p.kind === 'source' ? 'traced by Naiad' : 'on camera';
      return `<li><button type="button" data-i="${i}"><i class="sw ${p.kind}"></i><span class="n">${name}</span><span class="v">${v}</span></button></li>`;
    }).join('') : '<li>nothing flagged yet</li>';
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
      if (fc.properties && fc.properties.river) $('where').textContent = fc.properties.river.replace(' NJ', ', NJ');
      summarize();
      addLayers();
    })
    .catch((e) => {
      console.error('could not load map data', e);
      $('sDist').textContent = '–';
    });

  phone.addEventListener('change', () => map.resize());

  // ------------------------------------------------- nav pill, like the site --
  // Slides in from whichever tab you came from, and slides out before leaving.
  const pill = $('pill');
  const tabs = [...document.querySelectorAll('.tabs a.tab')];
  const here = tabs.find((t) => t.getAttribute('aria-current') === 'page');
  const rectOf = (a) => ({ x: a.offsetLeft, y: a.offsetTop, w: a.offsetWidth, h: a.offsetHeight });
  const frame = (r) => ({ transform: `translate(${r.x}px,${r.y}px)`, width: r.w + 'px', height: r.h + 'px' });
  const nameOf = (a) => (a.getAttribute('href').split('#')[1] || 'naiad');
  function slide(fromEl, toEl) {
    const to = rectOf(toEl);
    Object.assign(pill.style, frame(to), { opacity: 1 });
    if (!fromEl || still.matches || !pill.animate) return;
    const a = rectOf(fromEl);
    const x0 = Math.min(a.x, to.x), x1 = Math.max(a.x + a.w, to.x + to.w);
    const mid = { x: x0, y: to.y + to.h * 0.08, w: x1 - x0, h: to.h * 0.84 };
    pill.animate([frame(a), Object.assign(frame(mid), { offset: 0.45 }), frame(to)], { duration: 420, easing: 'cubic-bezier(.65,0,.25,1)' });
  }
  let came = null;
  try { came = sessionStorage.getItem('naiad-pill-from'); sessionStorage.removeItem('naiad-pill-from'); } catch (e) { /* storage blocked */ }
  const start = () => slide(tabs.find((t) => t !== here && nameOf(t) === came), here);
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(start); else start();
  window.addEventListener('resize', () => slide(null, tabs.find((t) => t.getAttribute('aria-current') === 'page')));
  window.addEventListener('pageshow', (e) => { if (e.persisted) { document.body.classList.remove('leaving'); slide(null, here); } });
  tabs.concat([document.querySelector('.tabs .mark')]).forEach((t) => t && t.addEventListener('click', (e) => {
    if (t === here || e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
    e.preventDefault();
    const target = t.classList.contains('tab') ? t : tabs[0];
    try { sessionStorage.setItem('naiad-pill-from', 'map'); } catch (err) { /* storage blocked */ }
    here.removeAttribute('aria-current');
    target.setAttribute('aria-current', 'page');
    slide(here, target);
    if (still.matches) { location.href = t.href; return; }
    document.body.classList.add('leaving');
    setTimeout(() => { location.href = t.href; }, 430);
  }));
})();
