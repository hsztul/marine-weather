'use strict';

/* ============================================================
   Marine Weather — Long Island Sound
   Static client-side app. Free, key-less, CORS-friendly APIs:
   - NWS api.weather.gov  (forecast text + active alerts)
   - Open-Meteo           (wind/gust/visibility/temp + hourly)
   - Open-Meteo Marine    (wave height/period + water temp)
   - NOAA Tides&Currents  (high/low tides + The Race/Plum Gut currents)
   ============================================================ */

const NWS_UA = 'marine-weather-web/1.0 (Long Island Sound PWA)'; // NWS asks for an identifying UA; generic on purpose, no personal contact

// Boating areas. Each preset drives the top-of-page conditions, NWS marine
// zone, nearest tide station, and nearest predicting tidal-current station.
// Mamaroneck (home port) is the default.
const LOCATIONS = [
  { id: 'mamaroneck', name: 'Mamaroneck',       lat: 40.948, lon: -73.732, zone: 'ANZ335', tide: '8518091', tideName: 'Rye Beach',  current: 'ACT3201', currentName: 'Off Mamaroneck',  obs: '8516945', obsName: 'Kings Point' },
  { id: 'central',    name: 'Central LI Sound', lat: 41.10,  lon: -73.10,  zone: 'ANZ335', tide: '8467150', tideName: 'Bridgeport', current: 'LIS1027', currentName: 'Stratford Shoal', obs: '8467150', obsName: 'Bridgeport' },
  { id: 'east',       name: 'Eastern LI Sound', lat: 41.18,  lon: -72.55,  zone: 'ANZ332', tide: '8461490', tideName: 'New London', current: 'LIS1001', currentName: 'The Race',       obs: '8461490', obsName: 'New London' },
];

// Small Craft Advisory-style thresholds (NWS marine criteria)
const TH = {
  windRed: 25, gustRed: 25, waveRed: 5, visRedNm: 1,   // no-go
  windYel: 20, gustYel: 18, waveYel: 3, visYelNm: 3,   // caution
};

let state = {
  loc: LOCATIONS[0],
  tab: 'now',
  data: null,
  forecastZones: [],
};

/* ---------------- small helpers ---------------- */
const $ = (id) => document.getElementById(id);
const fmtTime = (d) => d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const compass = (deg) => ['N','NNE','NE','ENE','E','ESE','SE','SSE','S','SSW','SW','WSW','W','WNW','NW','NNW']
  [Math.round(((deg % 360) / 22.5)) % 16];
const cToF = (c) => (c == null ? null : c * 9 / 5 + 32);
const mToNm = (m) => (m == null ? null : m / 1852);
const round = (n, d = 0) => (n == null || isNaN(n) ? null : Number(n.toFixed(d)));

async function getJSON(url, opts = {}) {
  const res = await fetch(url, opts);
  if (!res.ok) throw new Error(`${res.status} ${url}`);
  return res.json();
}

/* ---------------- data fetching ---------------- */
const tzParam = (loc) => (loc.here ? 'auto' : 'America%2FNew_York');
async function fetchOpenMeteo(loc) {
  const base = 'https://api.open-meteo.com/v1/forecast?latitude=' + loc.lat + '&longitude=' + loc.lon +
    '&current=wind_speed_10m,wind_gusts_10m,wind_direction_10m,temperature_2m,visibility,weather_code' +
    '&hourly=wind_speed_10m,wind_gusts_10m,wind_direction_10m,visibility,precipitation_probability,weather_code,temperature_2m,cloud_cover,surface_pressure' +
    '&wind_speed_unit=kn&temperature_unit=fahrenheit&timezone=' + tzParam(loc) + '&forecast_days=3';
  return getJSON(base);
}

async function fetchMarine(loc) {
  const url = 'https://marine-api.open-meteo.com/v1/marine?latitude=' + loc.lat + '&longitude=' + loc.lon +
    '&current=wave_height,wave_period,wave_direction,sea_surface_temperature' +
    '&hourly=wave_height,wave_period' +
    '&length_unit=imperial&timezone=' + tzParam(loc) + '&forecast_days=3';
  return getJSON(url).catch(() => null); // marine model can be sparse; degrade gracefully
}

async function fetchTides(loc, days = 8) {
  if (!loc.tide) return [];
  const begin = ymd(new Date()), end = ymd(new Date(Date.now() + days * 86400000));
  const url = 'https://api.tidesandcurrents.noaa.gov/api/prod/datagetter?product=predictions&datum=MLLW' +
    '&station=' + loc.tide + '&time_zone=lst_ldt&units=english&interval=hilo&format=json' +
    '&begin_date=' + begin + '&end_date=' + end;
  return getJSON(url).then((d) => d.predictions || []).catch(() => []);
}

// Default to a full spring-neap cycle so the average-peak normalization in the
// fishing model is stable and matches the multi-day Fish tab (payload is tiny).
async function fetchCurrent(station, days = 16) {
  const begin = ymd(new Date()), end = ymd(new Date(Date.now() + days * 86400000));
  const url = 'https://api.tidesandcurrents.noaa.gov/api/prod/datagetter?product=currents_predictions' +
    '&station=' + station + '&time_zone=lst_ldt&units=english&interval=MAX_SLACK&format=json' +
    '&begin_date=' + begin + '&end_date=' + end;
  return getJSON(url).then((d) => (d.current_predictions && d.current_predictions.cp) || []).catch(() => []);
}

// Observed conditions from a NOAA CO-OPS met station (reliable, CORS-friendly,
// permanent — used instead of the seasonal NDBC LIS buoys which go offline).
async function fetchObs(station) {
  if (!station) return null;
  const co = (product) => 'https://api.tidesandcurrents.noaa.gov/api/prod/datagetter?product=' + product +
    '&station=' + station + '&time_zone=lst_ldt&units=english&format=json&date=latest';
  const [water, wind] = await Promise.all([
    getJSON(co('water_temperature')).catch(() => null),
    getJSON(co('wind')).catch(() => null),
  ]);
  const wd = water && water.data && water.data[0];
  const nd = wind && wind.data && wind.data[0];
  return {
    waterF: wd ? parseFloat(wd.v) : null,
    waterTime: wd ? wd.t : null,
    obsWind: nd ? parseFloat(nd.s) : null,
    obsGust: nd ? parseFloat(nd.g) : null,
    obsWindDir: nd ? parseFloat(nd.d) : null,
  };
}

const NWS = { headers: { 'User-Agent': NWS_UA } };
async function fetchAlerts(query) {
  return getJSON('https://api.weather.gov/alerts/active?' + query, NWS)
    .then((d) => (d.features || []).map((f) => f.properties))
    .catch(() => []);
}
// The Open-Meteo marine model snaps to the nearest sea grid cell and reports its
// coordinates; using that point (rather than where you stand on shore) lets NWS
// lookups land in the marine zone.
function seaPoint(marine, loc) {
  const ok = marine && marine.latitude != null && Math.abs(marine.latitude - loc.lat) < 0.5 && Math.abs(marine.longitude - loc.lon) < 0.5;
  return (ok ? marine.latitude.toFixed(3) + ',' + marine.longitude.toFixed(3) : loc.lat + ',' + loc.lon);
}
// NWS coastal/marine zone containing a point -> { zone, office } or null
async function fetchMarineZone(point) {
  const d = await getJSON('https://api.weather.gov/zones?type=coastal&point=' + point, NWS).catch(() => null);
  const p = d && d.features && d.features[0] && d.features[0].properties;
  return p ? { zone: p.id, office: (p.cwa && p.cwa[0]) || null } : null;
}

async function fetchCwfText(office) {
  const list = await getJSON('https://api.weather.gov/products?type=CWF&location=' + office, NWS);
  const latest = (list['@graph'] || [])[0];
  if (!latest) throw new Error('No CWF product available');
  const prod = await getJSON(latest['@id'], NWS);
  return prod.productText || '';
}

/* ---------------- "My location": nearest NOAA stations ---------------- */
const MDAPI = 'https://api.tidesandcurrents.noaa.gov/mdapi/prod/webapi/stations.json?type=';
function kmBetween(lat1, lon1, lat2, lon2) {
  const r = Math.PI / 180, a = Math.sin((lat2 - lat1) * r / 2) ** 2 + Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.sin((lon2 - lon1) * r / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(a));
}
async function nearestStation(type, lat, lon, maxKm, keep) {
  const d = await getJSON(MDAPI + type).catch(() => null);
  let best = null, bd = maxKm;
  for (const st of (d && d.stations) || []) {
    if (st.lat == null || st.lng == null || (keep && !keep(st))) continue;
    const km = kmBetween(lat, lon, st.lat, st.lng);
    if (km < bd) { bd = km; best = st; }
  }
  if (!best) return null;
  let name = String(best.name || '').split(',')[0].trim();
  if (name === name.toUpperCase()) name = name.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase()); // "NEWPORT" -> "Newport"
  return { id: String(best.id), name };
}
// Build a location like the presets from a lat/lon: nearest tide-prediction,
// tidal-current and water-temperature stations (each only if reasonably close).
async function resolveHere(lat, lon, label) {
  const [tide, cur, obs] = await Promise.all([
    nearestStation('tidepredictions', lat, lon, 80),
    nearestStation('currentpredictions', lat, lon, 30, (st) => st.type !== 'W'), // W = weak/variable, no predictions
    nearestStation('watertemp', lat, lon, 80),
  ]);
  return {
    id: 'here', here: true, lat: +lat.toFixed(3), lon: +lon.toFixed(3), zone: null,
    name: label || (tide ? 'Near ' + tide.name : 'My location'), gps: !label,
    tide: tide && tide.id, tideName: tide ? tide.name : '',
    current: cur && cur.id, currentName: cur ? cur.name : '',
    obs: obs && obs.id, obsName: obs ? obs.name : '',
  };
}

function ymd(d) {
  return d.getFullYear() + String(d.getMonth() + 1).padStart(2, '0') + String(d.getDate()).padStart(2, '0');
}
// NOAA returns "YYYY-MM-DD HH:MM" in local station time; parse as local clock time
function parseNoaa(t) { return new Date(t.replace(' ', 'T')); }

/* ---------------- shared bits ---------------- */
const DIRWORD = { N: 'north', NE: 'northeast', E: 'east', SE: 'southeast', S: 'south', SW: 'southwest', W: 'west', NW: 'northwest' };
const compass8 = (deg) => ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][Math.round((((deg % 360) + 360) % 360) / 45) % 8];
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const clamp01 = (x) => Math.max(0, Math.min(1, x));
const CHEV = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>';
const FISH = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 12c3-5 9-6 14-1l4-3v8l-4-3c-5 5-11 4-14-1z"/></svg>';
const arrowSvg = (deg) => deg == null ? '' :
  `<svg viewBox="-15 -15 30 30" style="transform:rotate(${Math.round(deg) + 180}deg)" aria-hidden="true"><path d="M0 11V-9M-6 -3L0 -10L6 -3"/></svg>`;
const starCount = (p) => (p >= 74 ? 5 : p >= 64 ? 4 : p >= 55 ? 3 : p >= 45 ? 2 : 1); // ~45 poor, ~60 decent, ~72 good, ~82 excellent
const dots = (n) => `<span class="dots" role="img" aria-label="${n} of 5">${[0, 1, 2, 3, 4].map((i) => `<i${i < n ? ' class="on"' : ''}></i>`).join('')}</span>`;
const isRain = (c) => c != null && ((c >= 51 && c <= 67) || (c >= 80 && c <= 82) || c >= 95);
const isSnow = (c) => c != null && ((c >= 71 && c <= 77) || c === 85 || c === 86);
const isFog = (c) => c === 45 || c === 48;
function skyWord(code, cloud, night) {
  if (isRain(code)) return code >= 95 ? 'thunderstorms' : 'rain';
  if (isSnow(code)) return 'snow';
  if (isFog(code)) return 'fog';
  if (cloud == null) return '';
  return cloud >= 85 ? 'overcast' : cloud >= 60 ? 'cloudy' : cloud >= 25 ? 'partly cloudy' : night ? 'clear' : 'sunny';
}
// One plain-English line for a snapshot { wind, dir, wave, code }.
function describe(s) {
  if (s.wind == null) return 'Conditions unavailable.';
  const w = s.wind, ft = s.wave, dw = s.dir != null ? DIRWORD[compass8(s.dir)] : '';
  const sea = ft == null ? '' : ft < 0.5 ? 'Glassy water' : ft < 1.5 ? 'Light chop' : ft < 3 ? 'Moderate chop' : ft < 5 ? 'Steep chop' : 'Rough seas';
  const air = w < 4 ? 'calm air' : w < 8 ? `light ${dw} air` : w < 13 ? `gentle ${dw} breeze` : w < 18 ? `moderate ${dw} breeze`
    : w < 22 ? `fresh ${dw} breeze` : w < 28 ? `strong ${dw} wind` : `${dw} gale`;
  const wx = isRain(s.code) ? (s.code >= 95 ? ' Thunderstorms.' : ' Rain.') : isSnow(s.code) ? ' Snow.' : isFog(s.code) ? ' Fog.' : '';
  const line = (sea ? sea + ', ' + air : air.trim()).replace(/\s+/g, ' ').trim();
  return line[0].toUpperCase() + line.slice(1) + '.' + wx;
}
// index of the Open-Meteo hourly slot nearest `ms`
function hourIndex(om, ms) {
  if (!om || !om.hourly) return -1;
  let best = -1, bd = Infinity;
  om.hourly.time.forEach((t, i) => { const dd = Math.abs(new Date(t).getTime() - ms); if (dd < bd) { bd = dd; best = i; } });
  return best;
}
function sunFor(ms, loc) {
  const dt = new Date(ms);
  return sunTimes(new Date(dt.getFullYear(), dt.getMonth(), dt.getDate(), 12), loc.lat, loc.lon);
}

/* ---------------- the living scene ----------------
   Sky, sun/moon, rain and sea are painted from a snapshot
   { wind, gust, wave, cloud, code, ms } — the current conditions on Now,
   or whichever hour is under the finger on the 48 h timeline. */
const PAL = {
  calm:   { sky: ['#07304f', '#0f5878', '#2a7f9a'], sea: ['#2b86a0', '#156a88', '#0c4e6b', '#052a40'] },
  breezy: { sky: ['#0b2c5e', '#1c5596', '#3f7db5'], sea: ['#3a78b0', '#215f99', '#12447a', '#07224a'] },
  storm:  { sky: ['#14181f', '#272e3a', '#4a525f'], sea: ['#56616e', '#3a4552', '#27313d', '#0c1117'] },
  golden: { sky: ['#1a2548', '#4d3559', '#a3564f'], sea: ['#6b4a60', '#3f3554', '#262a4a', '#0b1028'] },
  night:  { sky: ['#04070f', '#0a1426', '#14263f'], sea: ['#16304a', '#0e2238', '#081828', '#03080f'] },
};
function mixHex(a, b, t) {
  const pa = parseInt(a.slice(1), 16), pb = parseInt(b.slice(1), 16);
  const ch = (sh) => Math.round(((pa >> sh) & 255) + (((pb >> sh) & 255) - ((pa >> sh) & 255)) * t);
  return '#' + ((1 << 24) | (ch(16) << 16) | (ch(8) << 8) | ch(0)).toString(16).slice(1);
}
const mixPal = (a, b, t) => ({ sky: a.sky.map((c, i) => mixHex(c, b.sky[i], t)), sea: a.sea.map((c, i) => mixHex(c, b.sea[i], t)) });
// 0 = flat calm … 1 = at/over the no-go thresholds
function severity(s) {
  const raw = Math.max((s.wind || 0) / TH.windRed, (s.gust || 0) / (TH.gustRed * 1.3), (s.wave || 0) / TH.waveRed);
  return clamp01((raw - 0.2) / 0.7);
}
function wavePath(y0, amp, cycles, phase, steep, open) {
  let d = '';
  for (let x = 0; x <= 2000; x += 10) {
    const t = (x / 1000) * 2 * Math.PI * cycles + phase;
    const y = y0 - amp * (Math.sin(t) + steep * 0.35 * Math.sin(2 * t + 1.3));
    d += (d ? ' L' : 'M') + x + ' ' + y.toFixed(1);
  }
  return open ? d : d + ' L2000 600 L0 600 Z';
}
function paintScene(s) {
  if (!s || s.wind == null) return;
  const ms = s.ms || Date.now(), sun = sunFor(ms, state.loc), t = severity(s);
  const day = ms > sun.sunrise && ms < sun.sunset;
  const glow = Math.max(triWin(ms, sun.sunrise, 45 * 60000, 75 * 60000), triWin(ms, sun.sunset, 75 * 60000, 45 * 60000));
  const wet = isRain(s.code) || isSnow(s.code);
  const gloom = wet ? 0.55 : s.cloud >= 85 ? 0.3 : 0;
  let pal = t < 0.5 ? mixPal(PAL.calm, PAL.breezy, t * 2) : mixPal(PAL.breezy, PAL.storm, (t - 0.5) * 2);
  pal = mixPal(pal, PAL.storm, gloom * (1 - t));
  pal = mixPal(pal, PAL.golden, glow * (1 - t) * (1 - gloom));
  const nightAmt = day ? 0 : 1 - glow;
  pal = mixPal(pal, PAL.night, nightAmt * 0.85);

  $('sky').style.background = `linear-gradient(180deg, ${pal.sky[0]} 0%, ${pal.sky[1]} 42%, ${pal.sky[2]} 100%)`;
  $('wave1').setAttribute('fill', pal.sea[0]);
  $('wave2').setAttribute('fill', pal.sea[1]);
  $('deep-a').setAttribute('stop-color', pal.sea[2]);
  $('deep-b').setAttribute('stop-color', pal.sea[3]);
  const scene = $('scene');
  scene.style.setProperty('--sea-floor', pal.sea[3]);
  document.body.style.background = pal.sea[3];
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', pal.sky[0]);

  // sea state: amplitude from wave height, steepness and speed from wind
  const ft = s.wave != null ? s.wave : s.wind * 0.12;
  const amp = Math.min(34, 3 + ft * 5.2), steep = clamp01((s.wind - 8) / 14), more = t > 0.6 ? 1 : 0;
  $('wave1').setAttribute('d', wavePath(50, amp * 0.7, 2 + more, 0.4, steep));
  $('wave2').setAttribute('d', wavePath(78, amp * 0.9, 3 + more, 2.1, steep));
  $('wave3').setAttribute('d', wavePath(112, amp, 4 + more, 4.0, steep));
  $('foam').setAttribute('d', wavePath(78, amp * 0.9, 3 + more, 2.1, steep, true));
  $('foam').setAttribute('stroke-opacity', (steep * 0.55).toFixed(2));
  scene.style.setProperty('--swell', (0.6 + s.wind / 10).toFixed(2));

  // sun by day (arcing over the water), moon by night
  const orb = $('orb'), clearish = 1 - clamp01(gloom * 2.2);
  if (day || glow > 0.5) {
    const f = clamp01((ms - sun.sunrise) / (sun.sunset - sun.sunrise));
    orb.style.top = (38 - Math.sin(Math.PI * f) * 23) + 'vh'; // half-sunk at sunrise/sunset
    orb.style.background = glow > 0.2 ? '#ffd9a0' : '#fff3cf';
    orb.style.boxShadow = '0 0 5rem 2.5rem rgba(255,225,166,0.35)';
    orb.style.opacity = (0.95 * clearish).toFixed(2);
  } else {
    orb.style.top = '17vh';
    orb.style.background = '#e6edf5';
    orb.style.boxShadow = '0 0 3rem 1rem rgba(230,237,245,0.18)';
    orb.style.opacity = (0.85 * clearish * (s.cloud >= 85 ? 0 : 1)).toFixed(2);
  }
  $('stars').style.opacity = (nightAmt * (s.cloud >= 60 || wet ? 0.15 : 0.9)).toFixed(2);
  $('rain').style.opacity = wet ? 1 : 0;
}

/* ---------------- Now ---------------- */
function renderHero(d) {
  const has = d && d.wind != null;
  $('hero').innerHTML = `
    <div class="label">Wind</div>
    <div class="hero-row">
      <div class="hero-num${has ? '' : ' skeleton'}">${has ? round(d.wind) : '–'}</div>
      <div class="hero-side">
        <div class="hero-dir">${has ? arrowSvg(d.windDir) : ''}<span>${has && d.windDir != null ? compass(d.windDir) : ''}</span></div>
        <div class="hero-sub">knots${has && d.gust != null ? ` · gusts <b class="strong">${round(d.gust)}</b>` : ''}</div>
      </div>
    </div>
    <p class="hero-line">${has ? esc(describe({ wind: d.wind, dir: d.windDir, wave: d.wave, code: d.code })) : (d ? 'Wind data unavailable.' : 'Reading the water…')}</p>`;
}

function chip(label, value, unit, sub, level) {
  return `<div class="chip${level ? ' ' + level : ''}"><div class="label">${label}</div>
    <b>${value ?? '–'}${value != null && unit ? `<small> ${unit}</small>` : ''}</b><span>${esc(sub || '')}</span></div>`;
}
function renderNow(d) {
  const waveLvl = d.wave >= TH.waveRed ? 'bad' : d.wave >= TH.waveYel ? 'warn' : '';
  const visLvl = d.visNm == null ? '' : d.visNm <= TH.visRedNm ? 'bad' : d.visNm <= TH.visYelNm ? 'warn' : '';
  $('now-grid').innerHTML = [
    chip('Seas', round(d.wave, 1), 'ft', d.wavePeriod ? `${round(d.wavePeriod)} s period` : 'no model data', waveLvl),
    chip('Vis', d.visNm != null ? round(Math.min(d.visNm, 10), d.visNm < 3 ? 1 : 0) + (d.visNm > 10 ? '+' : '') : null, 'nm', visLvl ? 'reduced' : 'clear', visLvl),
    chip('Water', d.waterF != null ? round(d.waterF) + '°' : null, '', d.waterSrc ? (d.waterSrc === 'model' ? 'model est.' : d.waterSrc) : ''),
    chip('Air', d.airF != null ? round(d.airF) + '°' : null, '', skyWord(d.code, d.cloud, d.night)),
  ].join('');
}

function renderAlerts(alerts) {
  const wrap = $('alerts');
  if (!alerts.length) { wrap.innerHTML = ''; return; }
  const isWarn = (a) => /warning/i.test(a.event);
  const top = alerts.find(isWarn) || alerts[0];
  const n = alerts.length;
  const until = top.ends || top.expires;
  const untilTxt = until ? 'until ' + new Date(until).toLocaleString([], { weekday: 'short', hour: 'numeric' }) : '';
  const items = alerts.map((a) => {
    const desc = esc((a.description || '').trim()).replace(/\n{3,}/g, '\n\n').replace(/\n/g, '<br>');
    return `<div class="card deep alert-item"><h3>${esc(a.event)}</h3>
      <p>${esc((a.headline || '').replace(/\s+/g, ' '))}</p>${desc ? `<p>${desc}</p>` : ''}</div>`;
  }).join('');
  wrap.innerHTML = `
    <button id="alerts-toggle" class="alert-pill${alerts.some(isWarn) ? ' warning' : ''}" aria-expanded="false">
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3l10 18H2z"/><path d="M12 10v5M12 18v.5"/></svg>
      <span class="grow">${esc(top.event)}${n > 1 ? ` +${n - 1} more` : ''}</span>
      <span style="font-weight:400;white-space:nowrap">${untilTxt}</span>
      <span class="chev" style="display:flex;width:1.1rem">${CHEV}</span>
    </button>
    <div id="alerts-detail" hidden>${items}</div>`;
  $('alerts-toggle').addEventListener('click', (e) => {
    const open = $('alerts-detail').hidden;
    $('alerts-detail').hidden = !open;
    e.currentTarget.setAttribute('aria-expanded', String(open));
  });
}

function winTime(w) { return `${fmtTime(new Date(w.start))} – ${fmtTime(new Date(w.end + 3600000))}`; }
function winReasons(w, n) {
  let rs = [...w.reasons].filter((r) => r !== 'too windy');
  if (rs.includes('dawn') || rs.includes('dusk')) rs = rs.filter((r) => r !== 'night'); // dawn/dusk supersede night
  return rs.slice(0, n).join(' · ') || 'favorable mix';
}
const biteDay = (ms) => { const l = dayLabel(ms); return l === 'Today' || l === 'Tomorrow' ? l.toLowerCase() : l; };
function renderBite(f) {
  const best = f && f.windows[0];
  $('bite-card').innerHTML = `<button id="bite-btn" class="card bite">${FISH}
      <span class="grow">${best
        ? `<span class="t">Best bite ${biteDay(best.start)} ${winTime(best)}</span><br><span class="s">${esc(winReasons(best, 3))}</span>`
        : `<span class="t">No standout bite in the next 48 h</span><br><span class="s" style="text-transform:none">Fish moving water around the tide changes</span>`}</span>
      ${dots(best ? starCount(best.peak) : 1)}</button>`;
  $('bite-btn').addEventListener('click', () => showTab('hourly'));
}

// Smooth tide curve through the NOAA high/low predictions (cosine between turns).
function tideModel(preds) {
  const ev = (preds || []).map((p) => ({ t: parseNoaa(p.t).getTime(), type: p.type, v: parseFloat(p.v) })).sort((a, b) => a.t - b.t);
  const pts = ev.length >= 2 ? [{ t: ev[0].t - 6.21 * 3600000, v: ev[1].v }, ...ev] : ev; // phantom turn before the first
  const at = (ms) => {
    for (let k = 0; k < pts.length - 1; k++) if (ms >= pts[k].t && ms <= pts[k + 1].t) {
      const f = (ms - pts[k].t) / (pts[k + 1].t - pts[k].t);
      return pts[k].v + (pts[k + 1].v - pts[k].v) * (1 - Math.cos(Math.PI * f)) / 2;
    }
    return null;
  };
  return { ev, at };
}
function durTxt(ms) { const m = Math.round(ms / 60000); return (m >= 60 ? Math.floor(m / 60) + ' h ' : '') + (m % 60) + ' m'; }

// Sun card: the day's arc over the horizon, where the sun is now, and the times that matter.
function renderSun(loc) {
  const card = $('sun-card'), now = Date.now(), rad = Math.PI / 180;
  const sun = sunFor(now, loc), noon = (sun.sunrise + sun.sunset) / 2;
  if (!isFinite(noon)) { card.innerHTML = '<div class="label">Sun</div><p class="small">No sunrise or sunset here today</p>'; return; }
  const d0 = new Date(now); d0.setHours(0, 0, 0, 0);
  const doy = Math.round((d0 - new Date(d0.getFullYear(), 0, 1)) / 86400000) + 1;
  const dec = -23.44 * rad * Math.cos(2 * Math.PI * (doy + 10) / 365), lat = loc.lat * rad;
  const alt = (ms) => Math.asin(Math.sin(lat) * Math.sin(dec) + Math.cos(lat) * Math.cos(dec) * Math.cos((ms - noon) / 3600000 * 15 * rad)) / rad;
  // civil twilight (sun 6 degrees below the horizon) = usable first and last light
  const cw = Math.acos(Math.max(-1, Math.min(1, (Math.sin(-6 * rad) - Math.sin(lat) * Math.sin(dec)) / (Math.cos(lat) * Math.cos(dec))))) / rad / 15 * 3600000;
  const first = noon - cw, last = noon + cw, T = (ms) => fmtTime(new Date(ms));
  const W = 318, HZ = 50, t0 = d0.getTime(), X = (ms) => ((ms - t0) / 86400000) * W;
  const top = Math.max(5, alt(noon)), bot = Math.max(5, -alt(noon + 12 * 3600000));
  const Y = (a) => (a >= 0 ? HZ - (a / top) * 40 : HZ + (-a / bot) * 9);
  const seg = (from, to) => { let p = ''; for (let ms = from; ms <= to; ms += 10 * 60000) p += (p ? 'L' : 'M') + X(ms).toFixed(1) + ' ' + Y(alt(ms)).toFixed(1); return p + 'L' + X(to).toFixed(1) + ' ' + Y(alt(to)).toFixed(1); };
  const day = seg(sun.sunrise, sun.sunset), up = now > sun.sunrise && now < sun.sunset;
  const status = up ? `${durTxt(sun.sunset - now)} of daylight left`
    : now <= sun.sunrise ? `Sunrise in ${durTxt(sun.sunrise - now)}`
    : `Sunrise in ${durTxt(sunFor(now + 86400000, loc).sunrise - now)}`;
  const m = moonInfo(new Date());
  card.innerHTML = `
    <div class="row"><span class="label">Sun</span><span class="small strong">${status}</span></div>
    <svg class="tide-svg" viewBox="0 0 ${W} 86" role="img" aria-label="Sun path today. Sunrise ${T(sun.sunrise)}, sunset ${T(sun.sunset)}. ${status}">
      <path d="${seg(t0, t0 + 86400000)}" fill="none" stroke="#fff" stroke-opacity="0.35" stroke-width="1.5" stroke-dasharray="2 4"/>
      <path d="${day} Z" fill="#ffd27a" fill-opacity="0.2"/>
      <path d="${day}" fill="none" stroke="#ffd27a" stroke-width="2" stroke-linecap="round"/>
      <line x1="0" y1="${HZ}" x2="${W}" y2="${HZ}" stroke="#fff" stroke-opacity="0.5"/>
      <circle cx="${X(now).toFixed(1)}" cy="${Y(alt(now)).toFixed(1)}" r="5.5" fill="${up ? '#ffd27a' : '#0a1a28'}" stroke="#fff" stroke-width="2"/>
      <text x="${Math.max(48, X(sun.sunrise)).toFixed(0)}" y="82" text-anchor="middle">Sunrise ${T(sun.sunrise)}</text>
      <text x="${Math.min(W - 46, X(sun.sunset)).toFixed(0)}" y="82" text-anchor="middle">Sunset ${T(sun.sunset)}</text>
    </svg>
    <div class="row rule small"><span>First light ${T(first)}</span><span>Last light ${T(last)}</span></div>
    <div class="row rule small"><span>Day length ${durTxt(sun.sunset - sun.sunrise)}</span><span>${m.name}</span></div>`;
}

function renderTides(preds, cp, loc) {
  const card = $('tides-card'), now = Date.now(), tm = tideModel(preds);
  const next = tm.ev.filter((e) => e.t > now);
  if (!next.length) {
    card.innerHTML = `<div class="label">Tide${loc.tideName ? ' · ' + esc(loc.tideName) : ''}</div><p class="small">${loc.tide ? 'Tide data unavailable' : 'No NOAA tide station near this spot'}</p>`;
    return;
  }
  // curve: 3 h back to 21 h ahead
  const W = 318, t0 = now - 3 * 3600000, span = 24 * 3600000, X = (ms) => ((ms - t0) / span) * W;
  const samples = [];
  for (let ms = t0; ms <= t0 + span; ms += 15 * 60000) { const v = tm.at(ms); if (v != null) samples.push({ ms, v }); }
  const vs = samples.map((p) => p.v), lo = Math.min(...vs), hi = Math.max(...vs), Y = (v) => 58 - ((v - lo) / Math.max(0.1, hi - lo)) * 50;
  const line = samples.map((p, i) => (i ? 'L' : 'M') + X(p.ms).toFixed(1) + ' ' + Y(p.v).toFixed(1)).join(' ');
  const area = samples.length ? `${line} L${X(samples[samples.length - 1].ms).toFixed(1)} 62 L${X(samples[0].ms).toFixed(1)} 62 Z` : '';
  const nowV = tm.at(now);
  let lastX = -99;
  const labels = next.filter((e) => e.t < t0 + span).map((e) => {
    const x = Math.max(44, Math.min(W - 44, X(e.t)));
    if (x - lastX < 92) return '';
    lastX = x;
    return `<text x="${x.toFixed(0)}" y="82" text-anchor="middle">${e.type === 'H' ? 'High' : 'Low'} ${fmtTime(new Date(e.t))}</text>`;
  }).join('');
  const rising = next[0].type === 'H';
  const status = `${rising ? 'Rising' : 'Falling'} · ${rising ? 'high' : 'low'} in ${durTxt(next[0].t - now)}`;

  // tidal current: next two predicted events (in western LIS flood sets W, ebb sets E)
  const cur = (cp || []).map((c) => ({ when: parseNoaa(c.Time), type: c.Type, vel: c.Velocity_Major })).filter((c) => c.when > now).slice(0, 2)
    .map((c) => (c.type === 'slack' ? 'Slack' : `${c.type === 'flood' ? 'Flood' : 'Ebb'} ${Math.abs(c.vel).toFixed(1)} kt${loc.here ? '' : ', sets ' + (c.type === 'flood' ? 'W' : 'E')}`) + ' ' + fmtTime(c.when));
  const curRow = cur.length ? `<div class="row rule small"><span>Current · ${esc(cur[0])}</span><span>${esc(cur[1] || '')}</span></div>` : '';

  const evRow = (e) => `<div class="row"><span>${e.type === 'H' ? 'High' : 'Low'}</span><span class="strong">${fmtTime(new Date(e.t))}</span><span>${e.v.toFixed(1)} ft</span></div>`;
  const byDay = {};
  next.forEach((e) => { const k = new Date(e.t).toDateString(); (byDay[k] = byDay[k] || []).push(e); });
  const week = Object.keys(byDay).slice(0, 7).map((k) => {
    const evs = byDay[k];
    return `<h4>${dayLabel(evs[0].t)} <span style="font-weight:300">${new Date(evs[0].t).toLocaleDateString([], { month: 'short', day: 'numeric' })}</span></h4>${evs.map(evRow).join('')}`;
  }).join('');

  card.innerHTML = `
    <div class="row"><span class="label">Tide · ${esc(loc.tideName)}</span><span class="small strong">${status}</span></div>
    <svg class="tide-svg" viewBox="0 0 ${W} 86" role="img" aria-label="Tide curve for the next day. ${status}">
      <path d="${area}" fill="#fff" fill-opacity="0.16"/>
      <path d="${line}" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round"/>
      ${nowV != null ? `<line x1="${X(now).toFixed(1)}" y1="4" x2="${X(now).toFixed(1)}" y2="62" stroke="#fff" stroke-opacity="0.5" stroke-dasharray="2 3"/>
      <circle cx="${X(now).toFixed(1)}" cy="${Y(nowV).toFixed(1)}" r="5.5" fill="#5ee6c8" stroke="#fff" stroke-width="2"/>` : ''}
      ${labels}
    </svg>
    ${curRow}
    <button id="tides-toggle" class="link" aria-expanded="false">7-day tides ${CHEV}</button>
    <div id="tides-week" class="tide-week" hidden>${week}</div>`;
  $('tides-toggle').addEventListener('click', (e) => {
    const open = $('tides-week').hidden;
    $('tides-week').hidden = !open;
    e.currentTarget.setAttribute('aria-expanded', String(open));
  });
}

/* ---------------- 48 h timeline ----------------
   Time runs left to right; each row is one thing you care about. The wind
   ribbon's thickness is the wind speed (pale halo = gusts) and it turns
   amber/red past the caution/no-go gust thresholds. Drag to look ahead —
   the readout, the headline and the scene behind all follow the cursor. */
function buildTimeline(om, marine, tides, fishing) {
  if (!om || !om.hourly) return null;
  const h = om.hourly, now = Date.now(), tm = tideModel(tides), score = (fishing && fishing.scoreByMs) || {};
  const waveByTime = {};
  if (marine && marine.hourly) marine.hourly.time.forEach((t, i) => { waveByTime[t] = marine.hourly.wave_height[i]; });
  const hours = h.time.map((t, i) => ({ ms: new Date(t).getTime(), i })).filter((o) => o.ms > now - 3600000).slice(0, 49).map((o) => ({
    ms: o.ms, wind: h.wind_speed_10m[o.i], gust: h.wind_gusts_10m[o.i], dir: h.wind_direction_10m[o.i],
    wave: waveByTime[h.time[o.i]], pop: h.precipitation_probability[o.i] || 0,
    cloud: h.cloud_cover ? h.cloud_cover[o.i] : null, code: h.weather_code ? h.weather_code[o.i] : null,
    tide: tm.at(o.ms), score: score[o.ms],
  }));
  return hours.length > 1 ? { hours, tm } : null;
}

function renderHourly(tl) {
  const el = $('hourly-content');
  state.tl = tl; state.tlIndex = 0;
  if (!tl) { el.innerHTML = '<div class="card muted center">Hourly data unavailable</div>'; return; }
  const H = tl.hours, n = H.length - 1, W = 350, X = (i) => (i / n) * W;
  const nums = (k) => H.map((o) => o[k]).filter((v) => v != null);
  const maxGust = Math.max(12, ...nums('gust')), kW = Math.min(0.62, 22 / maxGust);
  const waves = nums('wave'), maxWave = Math.max(1, ...waves), kS = 30 / maxWave;
  const tv = nums('tide'), tLo = Math.min(...tv), tHi = Math.max(...tv), TY = (v) => 200 - ((v - tLo) / Math.max(0.1, tHi - tLo)) * 34;
  const band = (key) => {
    let top = '', bot = '';
    H.forEach((o, i) => { const t = (o[key] || 0) * kW; top += (i ? ' L' : 'M') + X(i).toFixed(1) + ' ' + (38 - t).toFixed(1); bot = ' L' + X(i).toFixed(1) + ' ' + (38 + t).toFixed(1) + bot; });
    return top + bot + ' Z';
  };
  const stops = H.map((o, i) => `<stop offset="${(i / n).toFixed(4)}" stop-color="${o.gust >= TH.gustRed ? '#ff8a75' : o.gust >= TH.gustYel ? '#ffb547' : '#ffffff'}"/>`).join('');
  let seas = '';
  if (waves.length) {
    seas = 'M0 116';
    H.forEach((o, i) => { seas += ' L' + X(i).toFixed(1) + ' ' + (116 - (o.wave || 0) * kS).toFixed(1); });
    seas += ` L${W} 116 Z`;
  }
  const rain = H.map((o, i) => o.pop >= 10 ? `<rect x="${(X(i) - 2.4).toFixed(1)}" y="${(148 - o.pop * 0.14).toFixed(1)}" width="4.8" height="${(o.pop * 0.14).toFixed(1)}" fill="#9ad4ff" fill-opacity="${o.pop >= 50 ? 0.95 : 0.55}"/>` : '').join('');
  let tide = '';
  H.forEach((o, i) => { if (o.tide != null) tide += (tide ? ' L' : 'M') + X(i).toFixed(1) + ' ' + TY(o.tide).toFixed(1); });
  const bites = H.map((o, i) => o.score >= 52 ? `<rect x="${(X(i) - 3.7).toFixed(1)}" y="213" width="7.4" height="12" fill="#5ee6c8" fill-opacity="${o.score >= 64 ? 1 : 0.5}"/>` : '').join('');
  // night shading + axis labels
  let nights = '', axis = '';
  const t0 = H[0].ms, span = H[n].ms - t0, XT = (ms) => Math.max(0, Math.min(W, ((ms - t0) / span) * W));
  for (let dms = t0 - M_DAYMS; dms <= H[n].ms + M_DAYMS; dms += M_DAYMS) {
    const a = sunFor(dms, state.loc).sunset, b = sunFor(dms + M_DAYMS, state.loc).sunrise, x1 = XT(a), x2 = XT(b);
    if (x2 > x1) nights += `<rect x="${x1.toFixed(1)}" y="0" width="${(x2 - x1).toFixed(1)}" height="236" fill="#000" fill-opacity="0.22"/>`;
  }
  H.forEach((o, i) => {
    const d = new Date(o.ms), hr = d.getHours();
    if (i === 0 || (hr !== 0 && hr !== 12) || X(i) < 34 || X(i) > W - 16) return;
    axis += `<line x1="${X(i).toFixed(1)}" y1="236" x2="${X(i).toFixed(1)}" y2="240" stroke="#fff"/>
      <text x="${X(i).toFixed(1)}" y="253" text-anchor="middle">${hr === 0 ? d.toLocaleDateString([], { weekday: 'short' }) : 'Noon'}</text>`;
  });
  const rng = (a, dp) => a.length ? round(Math.min(...a), dp) + '–' + round(Math.max(...a), dp) : '–';
  const maxPop = Math.max(...H.map((o) => o.pop));

  el.innerHTML = `
    <div class="tl-head">
      <div class="tl-when"><span class="label" id="tl-time"></span><button class="pill" id="tl-now" hidden>Back to now</button></div>
      <p class="tl-line" id="tl-line"></p>
    </div>
    <div class="chips" id="tl-chips"></div>
    <div class="card deep">
      <svg id="tl-svg" class="tl-svg" viewBox="0 0 ${W} 258" tabindex="0" role="slider" aria-label="48 hour timeline" aria-valuemin="0" aria-valuemax="${n}" aria-valuenow="0">
        <defs><linearGradient id="tl-wind" x1="0" x2="1" y1="0" y2="0">${stops}</linearGradient></defs>
        ${nights}
        <g stroke="#fff" stroke-opacity="0.22"><line x1="0" y1="64" x2="${W}" y2="64"/><line x1="0" y1="118" x2="${W}" y2="118"/><line x1="0" y1="150" x2="${W}" y2="150"/><line x1="0" y1="206" x2="${W}" y2="206"/></g>
        <line x1="0" y1="236" x2="${W}" y2="236" stroke="#fff" stroke-width="1.5"/>
        <path d="${band('gust')}" fill="url(#tl-wind)" fill-opacity="0.28"/>
        <path d="${band('wind')}" fill="url(#tl-wind)"/>
        ${seas ? `<path d="${seas}" fill="#6fc3e8"/>` : ''}
        ${rain}
        ${tide ? `<path d="${tide} L${W} 204 L0 204 Z" fill="#fff" fill-opacity="0.12"/><path d="${tide}" fill="none" stroke="#fff" stroke-width="1.8"/>` : ''}
        ${bites}
        <text class="lab" x="4" y="12">WIND ${rng(nums('wind'), 0)} KT</text>
        <text class="lab" x="4" y="78">SEAS ${waves.length ? rng(waves, 1) + ' FT' : '· NO DATA'}</text>
        <text class="lab" x="4" y="131">RAIN ${maxPop >= 10 ? 'UP TO ' + maxPop + '%' : '· NONE'}</text>
        <text class="lab" x="4" y="162">TIDE</text>
        <text class="lab" x="4" y="223">BITE</text>
        <text x="0" y="253" font-weight="600">Now</text>
        ${axis}
        <g id="tl-cursor"><line x1="0" y1="0" x2="0" y2="240" stroke="#fff" stroke-width="2"/><circle cx="0" cy="38" r="4.5" fill="#fff"/></g>
      </svg>
      <div class="tl-hint">Drag across the timeline to look ahead. Shaded bands are night.</div>
    </div>`;

  const svg = $('tl-svg');
  const pick = (e) => { const r = svg.getBoundingClientRect(); selectHour(Math.round(clamp01((e.clientX - r.left) / r.width) * n)); };
  let drag = false;
  svg.addEventListener('pointerdown', (e) => { drag = true; try { svg.setPointerCapture(e.pointerId); } catch (x) {} pick(e); });
  svg.addEventListener('pointermove', (e) => { if (drag || e.pointerType === 'mouse') pick(e); });
  ['pointerup', 'pointercancel'].forEach((ev) => svg.addEventListener(ev, () => { drag = false; }));
  svg.addEventListener('keydown', (e) => {
    const step = { ArrowRight: 1, ArrowLeft: -1, PageDown: 6, PageUp: -6 }[e.key];
    if (e.key === 'Home') selectHour(0); else if (e.key === 'End') selectHour(n); else if (step) selectHour(Math.max(0, Math.min(n, state.tlIndex + step))); else return;
    e.preventDefault();
  });
  $('tl-now').addEventListener('click', () => selectHour(0));
  selectHour(0, true);
}

function selectHour(i, quiet) {
  const tl = state.tl;
  if (!tl) return;
  if (i === state.tlIndex && !quiet) return;
  state.tlIndex = i;
  const H = tl.hours, o = H[i], n = H.length - 1, when = new Date(o.ms);
  const stamp = when.toLocaleString([], { weekday: 'short', hour: 'numeric' });
  $('tl-time').textContent = i === 0 ? 'Now · ' + stamp : stamp + ' · in ' + i + ' h';
  $('tl-now').hidden = i === 0;
  $('tl-line').textContent = describe(o);
  const next = H[Math.min(n, i + 1)], prev = H[Math.max(0, i - 1)];
  const trend = o.tide == null || next.tide == null ? '' : (next.tide - prev.tide >= 0 ? 'rising' : 'falling');
  $('tl-chips').innerHTML = [
    chip('Wind', round(o.wind), 'kt', `${o.dir != null ? compass(o.dir) : ''} · gusts ${round(o.gust)}`, o.gust >= TH.gustRed ? 'bad' : o.gust >= TH.gustYel ? 'warn' : ''),
    chip('Seas', round(o.wave, 1), 'ft', o.wave == null ? 'no model data' : o.wave < 1 ? 'smooth' : o.wave < 3 ? 'choppy' : 'rough', o.wave >= TH.waveRed ? 'bad' : o.wave >= TH.waveYel ? 'warn' : ''),
    chip('Tide', o.tide != null ? o.tide.toFixed(1) : null, 'ft', trend),
    chip('Rain', o.pop, '%', skyWord(o.code, o.cloud, false) || 'chance'),
  ].join('');
  $('tl-cursor').setAttribute('transform', `translate(${((i / n) * 350).toFixed(1)} 0)`);
  const svg = $('tl-svg');
  svg.setAttribute('aria-valuenow', i);
  svg.setAttribute('aria-valuetext', `${stamp}: wind ${round(o.wind)} knots, gusts ${round(o.gust)}`);
  if (state.tab === 'hourly') paintScene(o);
}

function renderFishing(f) {
  const el = $('fishing-content');
  if (!f) { el.innerHTML = '<div class="small">Fishing outlook unavailable</div>'; return; }
  const m = moonInfo(new Date());
  const rows = f.windows.map((w) => `<div class="win">
      <div class="row"><span class="t">${dayLabel(w.start)} ${winTime(w)}</span>${dots(starCount(w.peak))}</div>
      <div class="s">${esc(winReasons(w, 3))}</div>
      ${w.tides && w.tides.length ? `<div class="s" style="text-transform:none">${tideStr(w)}</div>` : ''}
    </div>`).join('') || '<div class="small">No standout windows in the next 48 h — fish moving water around the tide changes.</div>';
  el.innerHTML = `<div class="row" style="margin-bottom:0.3rem"><span class="label">Best bites</span><span class="small" style="display:inline-flex;align-items:center;gap:0.4rem">${moonSvg(new Date())}${m.name}</span></div>${rows}`;
}

/* ---------------- NWS marine text forecast ---------------- */
function parseForecast(content) {
  return content.split('$$').map(parseZone).filter(Boolean);
}
function parseZone(zoneContent) {
  const lines = zoneContent.trim().split('\n');
  const zoneRegex = /^[A-Z]{2}Z\d{3}(?:[->]\d{3})*-\d{6}-$/;
  if (lines.length < 3 || !zoneRegex.test(lines[0])) return null;
  // The zone name can wrap over several lines; the issue-time line ends the header.
  const timeIdx = lines.findIndex((l, i) => i > 0 && i < 8 && /^\d{3,4} [AP]M [A-Z]{3,4} /.test(l.trim()));
  if (timeIdx < 2) return null; // no name before the time = the area-wide synopsis block
  const name = lines.slice(1, timeIdx).map((l) => l.trim()).join(' ').replace(/-$/, '');
  const zone = { id: lines[0].trim().slice(0, 6), name, updateTime: lines[timeIdx].trim(), advisory: '', forecast: [] };
  let currentDay = '', forecastText = '';
  for (let i = timeIdx + 1; i < lines.length; i++) {
    const line = lines[i].trim();
    if (line.startsWith('...')) { zone.advisory = line.replace(/\./g, '').trim(); }
    else if (line.startsWith('.')) {
      if (currentDay) { zone.forecast.push({ day: currentDay, details: forecastText.trim() }); forecastText = ''; }
      currentDay = line.split('...')[0].replace('.', '').trim();
      forecastText = line.split('...')[1] ? line.split('...')[1].trim() + ' ' : '';
    } else if (currentDay) { forecastText += line + ' '; }
  }
  if (currentDay) zone.forecast.push({ day: currentDay, details: forecastText.trim() });
  return zone;
}
function renderZoneNav(zones) {
  const nav = $('zone-nav');
  const def = Math.max(0, zones.findIndex((z) => z.id === (state.loc.zone || state.hereZone)));
  nav.innerHTML = `<label class="sr-only" for="zone-select">NWS zone</label><select id="zone-select" class="zone-select">
    ${zones.map((z, i) => `<option value="${i}" ${i === def ? 'selected' : ''}>${esc(z.name)}</option>`).join('')}</select>`;
  $('zone-select').addEventListener('change', (e) => showZone(parseInt(e.target.value, 10)));
  showZone(def);
}
function showZone(i) {
  const z = state.forecastZones[i];
  if (!z) return;
  $('zone-forecast').innerHTML = `
    <h2>${esc(z.name)}</h2>
    <p class="small">${esc(z.updateTime)}</p>
    ${z.advisory ? `<p class="adv">${esc(z.advisory)}</p>` : ''}
    ${z.forecast.map((d) => `<h3>${esc(d.day)}</h3><p>${esc(d.details)}</p>`).join('')}`;
}


/* ---------------- sun math (NOAA approximation) ---------------- */
function sunTimes(date, lat, lon) {
  const rad = Math.PI / 180;
  const dayMs = 86400000;
  const J1970 = 2440588, J2000 = 2451545;
  const toJulian = (d) => d.valueOf() / dayMs - 0.5 + J1970;
  const days = toJulian(date) - J2000;
  const M = rad * (357.5291 + 0.98560028 * days);
  const C = rad * (1.9148 * Math.sin(M) + 0.02 * Math.sin(2 * M) + 0.0003 * Math.sin(3 * M));
  const P = rad * 102.9372;
  const L = M + C + P + Math.PI;
  const dec = Math.asin(Math.sin(L) * Math.sin(rad * 23.4397));
  const lw = rad * -lon;
  const n = Math.round(days - 0.0009 - lw / (2 * Math.PI));
  const ds = 0.0009 + lw / (2 * Math.PI) + n;
  const Mn = rad * (357.5291 + 0.98560028 * (ds));
  const Cn = rad * (1.9148 * Math.sin(Mn) + 0.02 * Math.sin(2 * Mn) + 0.0003 * Math.sin(3 * Mn));
  const Ln = Mn + Cn + P + Math.PI;
  const transit = J2000 + ds + 0.0053 * Math.sin(Mn) - 0.0069 * Math.sin(2 * Ln);
  const h0 = rad * -0.833;
  const w0 = Math.acos((Math.sin(h0) - Math.sin(rad * lat) * Math.sin(dec)) / (Math.cos(rad * lat) * Math.cos(dec)));
  const Jset = transit + w0 / (2 * Math.PI);
  const Jrise = transit - w0 / (2 * Math.PI);
  const fromJulian = (j) => (j + 0.5 - J1970) * dayMs;
  return { sunrise: fromJulian(Jrise), sunset: fromJulian(Jset) };
}

/* ---------------- moon position (compact, SunCalc-derived, MIT) ---------------- */
const M_RAD = Math.PI / 180, M_DAYMS = 86400000, M_J1970 = 2440588, M_J2000 = 2451545, M_E = M_RAD * 23.4397;
const mToDays = (date) => date.valueOf() / M_DAYMS - 0.5 + M_J1970 - M_J2000;
const mRA = (l, b) => Math.atan2(Math.sin(l) * Math.cos(M_E) - Math.tan(b) * Math.sin(M_E), Math.cos(l));
const mDec = (l, b) => Math.asin(Math.sin(b) * Math.cos(M_E) + Math.cos(b) * Math.sin(M_E) * Math.sin(l));
const mSidereal = (d, lw) => M_RAD * (280.16 + 360.9856235 * d) - lw;
function mMoonCoords(d) {
  const L = M_RAD * (218.316 + 13.176396 * d), Ma = M_RAD * (134.963 + 13.064993 * d), F = M_RAD * (93.272 + 13.229350 * d);
  const l = L + M_RAD * 6.289 * Math.sin(Ma), b = M_RAD * 5.128 * Math.sin(F);
  return { ra: mRA(l, b), dec: mDec(l, b) };
}
function moonAlt(date, lat, lon) { // radians above horizon
  const lw = M_RAD * -lon, phi = M_RAD * lat, d = mToDays(date), c = mMoonCoords(d), H = mSidereal(d, lw) - c.ra;
  return Math.asin(Math.sin(phi) * Math.sin(c.dec) + Math.cos(phi) * Math.cos(c.dec) * Math.cos(H));
}
function mSunCoords(d) {
  const Ms = M_RAD * (357.5291 + 0.98560028 * d);
  const C = M_RAD * (1.9148 * Math.sin(Ms) + 0.02 * Math.sin(2 * Ms) + 0.0003 * Math.sin(3 * Ms));
  const L = Ms + C + M_RAD * 102.9372 + Math.PI;
  return { ra: mRA(L, 0), dec: mDec(L, 0) };
}
function moonIllum(date) { // illuminated fraction 0(new)..1(full)
  const d = mToDays(date), s = mSunCoords(d), m = mMoonCoords(d);
  const elong = Math.acos(Math.sin(s.dec) * Math.sin(m.dec) + Math.cos(s.dec) * Math.cos(m.dec) * Math.cos(s.ra - m.ra));
  return (1 - Math.cos(elong)) / 2;
}
function moonInfo(date) { // { glyph, name } for a given day
  const f = moonIllum(date), f2 = moonIllum(new Date(date.getTime() + M_DAYMS)), waxing = f2 > f;
  if (f < 0.04) return { glyph: '🌑', name: 'New moon' };
  if (f > 0.96) return { glyph: '🌕', name: 'Full moon' };
  if (Math.abs(f - 0.5) < 0.06) return waxing ? { glyph: '🌓', name: 'First quarter' } : { glyph: '🌗', name: 'Last quarter' };
  const cresc = f < 0.5;
  if (waxing) return cresc ? { glyph: '🌒', name: 'Waxing crescent' } : { glyph: '🌔', name: 'Waxing gibbous' };
  return cresc ? { glyph: '🌘', name: 'Waning crescent' } : { glyph: '🌖', name: 'Waning gibbous' };
}
function moonPhaseName() { const m = moonInfo(new Date()); return m.glyph + ' ' + m.name; }
// Solunar events: major = lunar transit/anti-transit (altitude extrema),
// minor = moonrise/set (altitude horizon crossings), scanned over the window.
function solunarEvents(startMs, hours, lat, lon) {
  const step = 1800000, N = Math.ceil(hours * 3600000 / step) + 2, alt = [];
  for (let k = -1; k <= N; k++) { const t = startMs + k * step; alt.push({ t, a: moonAlt(new Date(t), lat, lon) }); }
  const majors = [], minors = [];
  for (let k = 1; k < alt.length - 1; k++) {
    const p = alt[k - 1].a, c = alt[k].a, n = alt[k + 1].a;
    if ((c - p) * (n - c) < 0) majors.push(alt[k].t);
    if (p * c < 0) minors.push((alt[k - 1].t + alt[k].t) / 2);
  }
  return { majors, minors };
}

/* ---------------- fishing forecast ---------------- */
// Triangular window: 1 at center, linear to 0 at center-before / center+after.
function triWin(ms, center, before, after) {
  if (ms < center) { const dd = center - ms; return dd <= before ? 1 - dd / before : 0; }
  const dd = ms - center; return dd <= after ? 1 - dd / after : 0;
}
function nearestWin(ms, events, half) {
  let best = Infinity;
  for (const e of events) best = Math.min(best, Math.abs(ms - e));
  return best <= half ? 1 - best / half : 0;
}
function windScore(kt) { // fishable-chop sweet spot ~5-12kt
  if (kt == null) return 0.5;
  if (kt >= 22) return 0;
  if (kt >= 12) return 1 - (kt - 12) * (0.9 / 10);     // 12->1.0 .. 22->~0.1
  if (kt >= 5) return 1;                                // 5-12 prime
  return 0.6 + (kt / 5) * 0.4;                          // calm dip 0-5 -> 0.6..1.0
}

// Score every forecast hour within `horizonHrs`. Shared by the 48h panel and
// the multi-day Fish tab. Returns { data:[{ms,score,reasons}], illum } or null.
function buildFishingData(om, tides, currentCp, loc, horizonHrs) {
  if (!om || !om.hourly) return null;
  const H = om.hourly, lat = loc.lat, lon = loc.lon, now = Date.now();
  const hours = H.time.map((t, i) => ({ t: new Date(t).getTime(), i }))
    .filter((o) => o.t >= now - 3600000 && o.t <= now + horizonHrs * 3600000);
  if (!hours.length) return null;
  const startMs = hours[0].t;

  // sun times cached per calendar day — anchor to LOCAL NOON so sunTimes
  // resolves the correct solar day (it otherwise snaps to the nearest noon,
  // returning the previous day's sun for after-midnight hours).
  const sunCache = {};
  const sun = (ms) => {
    const dt = new Date(ms), k = dt.toDateString();
    if (!sunCache[k]) sunCache[k] = sunTimes(new Date(dt.getFullYear(), dt.getMonth(), dt.getDate(), 12), lat, lon);
    return sunCache[k];
  };

  // tide turns (high/low) — keep type so windows can show the corresponding tide
  const tideEvents = (tides || []).map((p) => ({ t: parseNoaa(p.t).getTime(), type: p.type }));
  const turns = tideEvents.map((e) => e.t);
  // current speed model: interpolate |velocity| between slack (~0) and flood/ebb peaks.
  // Normalize by the AVERAGE peak (horizon-independent) so near-term scores don't
  // shift when the fetch window includes stronger spring tides — capped at 1.
  const cur = (currentCp || []).map((c) => ({ t: parseNoaa(c.Time).getTime(), vel: Math.abs(c.Velocity_Major || 0) })).sort((a, b) => a.t - b.t);
  const peaks = cur.filter((c) => c.vel > 0.1).map((c) => c.vel);
  const refVel = peaks.length ? Math.max(0.3, peaks.reduce((a, b) => a + b, 0) / peaks.length) : 0.5;
  const norm = (v) => Math.min(1, v / refVel);
  function currentSpeed(ms) {
    if (cur.length < 2) return 0.5;
    if (ms <= cur[0].t) return norm(cur[0].vel);
    if (ms >= cur[cur.length - 1].t) return norm(cur[cur.length - 1].vel);
    for (let k = 0; k < cur.length - 1; k++) if (ms >= cur[k].t && ms <= cur[k + 1].t) {
      const f = (ms - cur[k].t) / (cur[k + 1].t - cur[k].t);
      return norm(cur[k].vel + f * (cur[k + 1].vel - cur[k].vel));
    }
    return 0.5;
  }
  const turnBonus = (ms) => { let b = Infinity; for (const t of turns) b = Math.min(b, Math.abs(ms - t)); const w = 90 * 60000; return b <= w ? 1 - b / w : 0; };

  const ev = solunarEvents(startMs, horizonHrs, lat, lon);
  const illum = moonIllum(new Date(now));
  const phaseFactor = 0.7 + 0.3 * Math.cos(2 * Math.PI * illum); // new & full boost; quarters lower

  const data = hours.map((o) => {
    const ms = o.t, i = o.i, s = sun(ms);
    const isDay = ms > s.sunrise && ms < s.sunset;
    const dawn = triWin(ms, s.sunrise, 60 * 60000, 90 * 60000);
    const dusk = triWin(ms, s.sunset, 90 * 60000, 60 * 60000);
    let light = Math.max(dawn, dusk, isDay ? 0 : 0.45);
    const cloud = H.cloud_cover ? H.cloud_cover[i] : 0;
    if (isDay && cloud >= 70) light = Math.max(light, 0.5);

    const major = nearestWin(ms, ev.majors, 60 * 60000), minor = nearestWin(ms, ev.minors, 45 * 60000);
    const solunar = Math.max(major, 0.6 * minor, 0.15) * phaseFactor;

    const speed = currentSpeed(ms), turn = turnBonus(ms);
    const tide = 0.6 * speed + 0.4 * turn;
    const wind = windScore(H.wind_speed_10m[i]);

    let pres = 0.5;
    if (H.surface_pressure) { const dp = H.surface_pressure[i] - H.surface_pressure[Math.max(0, i - 4)]; pres = dp <= -2 ? 1 : dp <= -0.5 ? 0.8 : dp < 0.5 ? 0.55 : dp < 2 ? 0.35 : 0.2; }

    let score = 100 * (0.30 * tide + 0.25 * light + 0.20 * solunar + 0.15 * wind + 0.10 * pres);
    if (H.wind_gusts_10m[i] >= TH.gustRed) score = Math.min(score, 25); // unfishable/unsafe cap

    const reasons = [];
    if (dawn > 0.5) reasons.push('dawn'); else if (dusk > 0.5) reasons.push('dusk'); else if (!isDay) reasons.push('night');
    if (turn > 0.5) reasons.push('tide turn'); else if (speed > 0.6) reasons.push('strong current');
    if (major > 0.4) reasons.push('major solunar'); else if (minor > 0.4) reasons.push('minor solunar');
    if (pres >= 0.8) reasons.push('falling barometer');
    if (isDay && cloud >= 70 && dawn < 0.5 && dusk < 0.5) reasons.push('overcast');
    if (wind < 0.25) reasons.push('too windy');
    return { ms, i, score, reasons };
  });

  return { data, illum, tideEvents };
}

// Group consecutive qualifying hours into fishing windows, best peak first.
function findWindows(data, minScore) {
  const windows = [];
  let w = null;
  for (const h of data) {
    if (h.score >= minScore && !h.reasons.includes('too windy')) {
      if (!w) w = { start: h.ms, end: h.ms, peak: h.score, reasons: new Set(h.reasons) };
      else { w.end = h.ms; w.peak = Math.max(w.peak, h.score); h.reasons.forEach((r) => w.reasons.add(r)); }
    } else if (w) { windows.push(w); w = null; }
  }
  if (w) windows.push(w);
  return windows.sort((a, b) => b.peak - a.peak);
}

// Attach the high/low tide change(s) that drive each window's rating
// (those within ±90 min of the window; else the nearest one for context).
function attachTides(windows, tideEvents) {
  if (!tideEvents || !tideEvents.length) return windows;
  const pad = 90 * 60000;
  for (const w of windows) {
    let hits = tideEvents.filter((e) => e.t >= w.start - pad && e.t <= w.end + pad);
    if (!hits.length) {
      const c = (w.start + w.end) / 2;
      hits = [tideEvents.reduce((a, b) => (Math.abs(b.t - c) < Math.abs(a.t - c) ? b : a))];
    }
    w.tides = hits.slice(0, 2);
  }
  return windows;
}

function computeFishing(om, tides, currentCp, loc) {
  const built = buildFishingData(om, tides, currentCp, loc, 48);
  if (!built) return null;
  const scoreByMs = {};
  built.data.forEach((h) => { scoreByMs[h.ms] = h.score; });
  const windows = attachTides(findWindows(built.data, 52), built.tideEvents).slice(0, 3);
  return { scoreByMs, windows, illum: built.illum };
}

// Multi-day outlook for the Fish tab — one entry per calendar day.
function computeFishingDaily(om, tides, currentCp, loc) {
  const built = buildFishingData(om, tides, currentCp, loc, 16 * 24);
  if (!built) return null;
  const windows = attachTides(findWindows(built.data, 52), built.tideEvents);
  const days = {};
  for (const h of built.data) {
    const k = new Date(h.ms).toDateString();
    if (!days[k]) days[k] = { ms: h.ms, peak: h.score, windows: [] };
    else { days[k].peak = Math.max(days[k].peak, h.score); days[k].ms = Math.min(days[k].ms, h.ms); }
  }
  for (const w of windows) { const k = new Date(w.start).toDateString(); if (days[k]) days[k].windows.push(w); }
  const list = Object.values(days).sort((a, b) => a.ms - b.ms);
  list.forEach((d) => d.windows.sort((a, b) => b.peak - a.peak));
  return { days: list, illum: built.illum };
}

function dayLabel(ms) {
  const d = new Date(ms), t = new Date(), tom = new Date(t.getTime() + M_DAYMS);
  if (d.toDateString() === t.toDateString()) return 'Today';
  if (d.toDateString() === tom.toDateString()) return 'Tomorrow';
  return d.toLocaleDateString([], { weekday: 'short' });
}
// The high/low tide change(s) that line up with a window's rating.
function tideStr(w) {
  return (w.tides || []).map((e) => (e.type === 'H' ? 'High' : 'Low') + ' ' + fmtTime(new Date(e.t))).join(' · ');
}
// Small drawn moon: lit fraction on the correct side for waxing/waning.
function moonSvg(date) {
  const f = moonIllum(date), waxing = moonIllum(new Date(date.getTime() + M_DAYMS)) > f;
  const rx = (9 * Math.abs(1 - 2 * f)).toFixed(2);
  const lit = `M0 -9 A9 9 0 0 1 0 9 A${rx} 9 0 0 ${f < 0.5 ? 0 : 1} 0 -9 Z`;
  return `<svg class="moon" viewBox="-10 -10 20 20" width="18" height="18" aria-hidden="true" style="stroke:none">
    <circle r="9" fill="#0a1a28" stroke="#fff" stroke-opacity="0.6" stroke-width="1"/>
    <path d="${lit}" fill="#fff"${waxing ? '' : ' transform="scale(-1 1)"'}/></svg>`;
}

/* ---------------- orchestration ---------------- */
async function loadAll() {
  const loc = state.loc;
  $('refresh-btn').classList.add('busy');
  if (!state.data) renderHero(null);

  const marineP = fetchMarine(loc);
  const [om, marine, tides, alerts, currentCp, obs] = await Promise.all([
    fetchOpenMeteo(loc).catch((e) => { console.error('open-meteo', e); return null; }),
    marineP,
    fetchTides(loc),
    loc.zone ? fetchAlerts('zone=' + loc.zone) : marineP.then((m) => fetchAlerts('point=' + seaPoint(m, loc))),
    loc.current ? fetchCurrent(loc.current) : Promise.resolve([]),
    fetchObs(loc.obs).catch(() => null),
  ]);
  if (loc !== state.loc) return; // location changed mid-flight; a newer load owns the screen
  state.seaPoint = seaPoint(marine, loc);

  // Build the unified "now" snapshot
  const cur = om && om.current ? om.current : {};
  const mc = marine && marine.current ? marine.current : {};
  // Prefer observed water temp from the CO-OPS station; fall back to model SST.
  const waterObs = obs && obs.waterF != null;
  const now = Date.now(), hi = hourIndex(om, now), sun = sunFor(now, loc);
  const d = {
    wind: cur.wind_speed_10m, gust: cur.wind_gusts_10m, windDir: cur.wind_direction_10m,
    airF: cur.temperature_2m, visNm: mToNm(cur.visibility), code: cur.weather_code,
    cloud: hi >= 0 && om.hourly.cloud_cover ? om.hourly.cloud_cover[hi] : null,
    night: now < sun.sunrise || now > sun.sunset,
    wave: mc.wave_height, wavePeriod: mc.wave_period,
    waterF: waterObs ? obs.waterF : cToF(mc.sea_surface_temperature),
    waterSrc: waterObs ? (loc.obsName || 'observed') : (mc.sea_surface_temperature != null ? 'model' : null),
    obsWind: obs ? obs.obsWind : null, obsGust: obs ? obs.obsGust : null, obsWindDir: obs ? obs.obsWindDir : null,
  };
  state.nowScene = { wind: d.wind, gust: d.gust, wave: d.wave, cloud: d.cloud, code: d.code, ms: now };

  renderAlerts(alerts);
  renderHero(d);
  renderNow(d);
  renderTides(tides, currentCp, loc);
  renderSun(loc);
  const fishing = computeFishing(om, tides, currentCp, loc);
  renderBite(fishing);
  renderFishing(fishing);
  renderHourly(buildTimeline(om, marine, tides, fishing));
  if (state.tab !== 'hourly') paintScene(state.nowScene);

  state.data = { d, at: Date.now() };
  try { localStorage.setItem('mw-cache-' + loc.id, JSON.stringify({ at: Date.now(), d })); } catch (e) {}
  updateTimestamp();
  $('refresh-btn').classList.remove('busy');
}

async function loadMarineText() {
  if (state.forecastZones.length) return; // once
  const loc = state.loc;
  try {
    let office = 'OKX';
    if (loc.here) {
      if (!state.data) await new Promise((r) => setTimeout(r, 1500)); // let the first load find the sea point
      const mz = await fetchMarineZone(state.seaPoint || (loc.lat + ',' + loc.lon));
      if (!mz || !mz.office) throw new Error('No NWS marine zone covers this spot.');
      office = mz.office; state.hereZone = mz.zone;
    }
    const text = await fetchCwfText(office);
    if (loc !== state.loc) return;
    state.forecastZones = parseForecast(text);
    if (!state.forecastZones.length) throw new Error('No zones parsed');
    $('marine-loading').hidden = true;
    $('forecast-container').hidden = false;
    renderZoneNav(state.forecastZones);
  } catch (e) {
    console.error('CWF', e);
    $('marine-loading').hidden = true;
    $('marine-error').hidden = false;
    $('marine-error').textContent = 'Could not load NWS forecast text. ' + e.message;
  }
}

function updateTimestamp() {
  if (!state.data) return;
  const mins = Math.round((Date.now() - state.data.at) / 60000);
  $('updated-at').textContent = 'updated ' + (mins < 1 ? 'just now' : mins + 'm ago');
}

/* ---------------- Fish tab: multi-day outlook ---------------- */
const FISH_DAYS = 16; // weather (Open-Meteo) caps the horizon at 16 days

async function loadFishTab() {
  const loc = state.loc;
  if (state.fishLoadedFor === loc.id) return;
  const el = $('fish-content');
  el.innerHTML = '<div class="small skeleton" style="padding:2rem 0;text-align:center">Loading multi-day outlook…</div>';
  const omUrl = 'https://api.open-meteo.com/v1/forecast?latitude=' + loc.lat + '&longitude=' + loc.lon +
    '&hourly=wind_speed_10m,wind_gusts_10m,wind_direction_10m,precipitation_probability,weather_code,cloud_cover,surface_pressure' +
    '&wind_speed_unit=kn&timezone=' + tzParam(loc) + '&forecast_days=' + FISH_DAYS;
  try {
    const [om, tides, currentCp] = await Promise.all([
      getJSON(omUrl),
      fetchTides(loc, FISH_DAYS),
      loc.current ? fetchCurrent(loc.current, FISH_DAYS) : Promise.resolve([]),
    ]);
    renderFishTab(computeFishingDaily(om, tides, currentCp, loc));
    state.fishLoadedFor = loc.id;
  } catch (e) {
    console.error('fish tab', e);
    el.innerHTML = '<div class="small" style="padding:2rem 0;text-align:center">Could not load the multi-day outlook.</div>';
  }
}

function renderFishTab(daily) {
  const el = $('fish-content');
  if (!daily || !daily.days.length) { el.innerHTML = '<div class="small">Outlook unavailable.</div>'; return; }
  const fmtWin = (w) => `${winTime(w)} · ${esc(winReasons(w, 2))}${w.tides && w.tides.length ? ' · <span style="text-transform:none">' + tideStr(w) + '</span>' : ''}`;
  const rows = daily.days.map((d, idx) => {
    const m = moonInfo(new Date(d.ms + 12 * 3600000));
    const best = d.windows[0];
    const detail = best
      ? `<div class="s">${fmtWin(best)}</div>${d.windows[1] ? `<div class="s" style="opacity:0.85">${fmtWin(d.windows[1])}</div>` : ''}`
      : '<div class="s" style="text-transform:none">Slow — work the tide changes</div>';
    return `<div class="day${idx >= 7 ? ' far' : ''}">
      <div class="row">
        <div class="d">${dayLabel(d.ms)} <span>${new Date(d.ms).toLocaleDateString([], { month: 'short', day: 'numeric' })}</span></div>
        ${dots(starCount(d.peak))}
        <span title="${m.name}" style="margin-left:auto;display:flex">${moonSvg(new Date(d.ms + 12 * 3600000))}</span>
      </div>
      ${detail}
    </div>`;
  }).join('');
  el.innerHTML = `
    <div class="label" style="margin-bottom:0.2rem">${FISH_DAYS}-day fishing outlook · ${esc(state.loc.name)}</div>
    ${rows}
    <p class="note">Tides &amp; moon are reliable the whole way out; wind &amp; barometer accuracy fades after ~7 days (later days dimmed). Best window shown per day.</p>`;
}

/* ---------------- UI wiring ---------------- */
function changeLocation(loc) {
  state.loc = loc;
  $('location-select').value = loc.id;
  $('location-name').textContent = loc.name;
  localStorage.setItem('mw-loc', loc.id);
  state.forecastZones = [];
  state.fishLoadedFor = null;
  state.hereZone = null;
  state.radarFor = null;
  $('marine-loading').hidden = false;
  $('forecast-container').hidden = true;
  $('marine-error').hidden = true;
  loadAll();
  if (state.tab === 'marine') loadMarineText();
  if (state.tab === 'fish') loadFishTab();
  if (state.tab === 'maps') showMap(state.map || 'radar');
}

function savedHere() { try { return JSON.parse(localStorage.getItem('mw-here')); } catch (e) { return null; } }

function buildLocationSelect() {
  $('location-select').innerHTML = LOCATIONS.map((l) => `<option value="${l.id}">${l.name}</option>`).join('') +
    '<option value="here">My location</option><option value="search">Search for a place…</option>';
  const saved = localStorage.getItem('mw-loc'), here = savedHere();
  if (saved === 'here' && here && here.lat != null) state.loc = here;
  else if (saved) state.loc = LOCATIONS.find((l) => l.id === saved) || state.loc;
  $('location-select').value = state.loc.id;
  $('location-name').textContent = state.loc.name;
  $('location-select').addEventListener('change', (e) => {
    if (e.target.value === 'here') locateMe();
    else if (e.target.value === 'search') openPlaceSearch('');
    else changeLocation(LOCATIONS.find((l) => l.id === e.target.value) || LOCATIONS[0]);
  });
}

// Use the browser's position: weather comes straight from the coordinates, and
// tides / current / water temp from the nearest NOAA stations.
function locateMe() {
  const fail = (msg) => {
    $('geo-btn').classList.remove('busy');
    $('location-select').value = state.loc.id;
    updateTimestamp();
    openPlaceSearch(msg + '. You can search for a place instead.'); // works without the permission
  };
  if (!navigator.geolocation) { fail('Location is not available in this browser'); return; }
  $('geo-btn').classList.add('busy');
  $('updated-at').textContent = 'Finding you…';
  navigator.geolocation.getCurrentPosition(async (pos) => {
    const { latitude, longitude } = pos.coords, prev = savedHere();
    try {
      // station lookups download big lists, so reuse the last result unless you have moved
      const loc = prev && prev.gps && kmBetween(latitude, longitude, prev.lat, prev.lon) < 2 ? prev : await resolveHere(latitude, longitude);
      localStorage.setItem('mw-here', JSON.stringify(loc));
      $('geo-btn').classList.remove('busy');
      changeLocation(loc);
    } catch (e) { console.error('locate', e); fail('Could not set up your location'); }
  }, (err) => fail(err && err.code === 1 ? 'Location permission denied' : 'Could not get your location'),
  { timeout: 10000, maximumAge: 10 * 60000 });
}

const TABS = ['now', 'hourly', 'marine', 'maps', 'fish'];
function showTab(name) {
  state.tab = name;
  TABS.forEach((p) => { $('tab-' + p).hidden = p !== name; });
  document.querySelectorAll('.tab-btn').forEach((b) => {
    if (b.dataset.tab === name) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
  });
  // dim the scene behind long-form reading; keep it vivid behind Now and the timeline
  document.body.classList.toggle('reading', name === 'marine' || name === 'maps' || name === 'fish');
  if (name === 'hourly' && state.tl) paintScene(state.tl.hours[state.tlIndex || 0]);
  else if (state.nowScene) paintScene(state.nowScene);
  if (name === 'fish') loadFishTab();
  if (name === 'marine') loadMarineText();
  if (name === 'maps') showMap(state.map || 'radar');
  window.scrollTo(0, 0);
}
function setupTabs() {
  document.querySelectorAll('.tab-btn').forEach((b) => b.addEventListener('click', () => showTab(b.dataset.tab)));
  document.querySelectorAll('.map-btn').forEach((b) => b.addEventListener('click', () => showMap(b.dataset.map)));
  showTab('now');
}

function showMap(which) {
  state.map = which;
  document.querySelectorAll('.map-btn').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.map === which)));
  $('map-radar').hidden = which !== 'radar';
  $('map-windy').hidden = which !== 'windy';
  const radar = $('radar-frame');
  if (which === 'radar' && state.radarFor !== state.loc.id) { // load on first view, re-centre when the location changes
    state.radarFor = state.loc.id;
    radar.src = `https://www.rainviewer.com/map.html?loc=${state.loc.lat},${state.loc.lon},8&oCS=1&c=3&o=83&lm=1&layer=radar&sm=1&sn=1`;
  }
  if (which === 'windy') mountWindy();
  window.dispatchEvent(new Event('resize'));
}

let windyMounted = false;
function mountWindy() {
  if (windyMounted) return;
  windyMounted = true;
  const mount = $('windy-mount');
  mount.innerHTML = '';
  const div = document.createElement('div');
  div.setAttribute('data-windywidget', 'forecast');
  div.setAttribute('data-spotid', '7813759');
  div.setAttribute('data-thememode', 'white');
  div.setAttribute('data-windunit', 'knots');
  div.setAttribute('data-tempunit', 'F');
  div.setAttribute('data-appid', 'b4ecac6222ef833416708274c19725f2');
  mount.appendChild(div);
  const s = document.createElement('script');
  s.async = true; s.dataset.cfasync = 'false';
  s.src = 'https://windy.app/widgets-code/forecast/windy_forecast_async.js?v168';
  mount.appendChild(s);
}

const FONT_SIZES = [16, 18, 20]; // default, large, extra-large (px on <html>)
function setupTextSize() {
  $('textsize-btn').addEventListener('click', () => {
    const cur = parseInt(localStorage.getItem('mw-fontsize') || '16', 10);
    const i = FONT_SIZES.indexOf(cur);
    const next = FONT_SIZES[(i + 1) % FONT_SIZES.length];
    document.documentElement.style.fontSize = next + 'px';
    if (next > 16) document.documentElement.dataset.big = '1'; else delete document.documentElement.dataset.big;
    localStorage.setItem('mw-fontsize', String(next));
  });
}

function setupGeo() { $('geo-btn').addEventListener('click', locateMe); }

/* ---------------- place search (no location permission needed) ---------------- */
const US_STATES = { AL: 'Alabama', AK: 'Alaska', CA: 'California', CT: 'Connecticut', DE: 'Delaware', FL: 'Florida', GA: 'Georgia', HI: 'Hawaii',
  LA: 'Louisiana', ME: 'Maine', MD: 'Maryland', MA: 'Massachusetts', MS: 'Mississippi', NH: 'New Hampshire', NJ: 'New Jersey', NY: 'New York',
  NC: 'North Carolina', OR: 'Oregon', PA: 'Pennsylvania', RI: 'Rhode Island', SC: 'South Carolina', TX: 'Texas', VA: 'Virginia', WA: 'Washington',
  MI: 'Michigan', OH: 'Ohio', IL: 'Illinois', WI: 'Wisconsin', MN: 'Minnesota', IN: 'Indiana', VT: 'Vermont', PR: 'Puerto Rico' };
function openPlaceSearch(msg) {
  $('location-select').value = state.loc.id;
  $('place-msg').textContent = msg || '';
  $('place-results').innerHTML = '';
  const dlg = $('place-dialog');
  if (!dlg.open) dlg.showModal();
  $('place-input').focus();
}
async function searchPlaces(q) {
  const [name, hintRaw] = q.split(',').map((x) => x.trim());
  if (!name) return [];
  const d = await getJSON('https://geocoding-api.open-meteo.com/v1/search?count=20&language=en&format=json&name=' + encodeURIComponent(name));
  let hits = d.results || [];
  if (hintRaw) { // "Newport, RI" -> prefer matches in that state/region/country
    const hint = (US_STATES[hintRaw.toUpperCase()] || hintRaw).toLowerCase();
    const f = hits.filter((r) => [r.admin1, r.country, r.country_code].some((v) => v && v.toLowerCase().startsWith(hint)));
    if (f.length) hits = f;
  }
  return hits.slice(0, 6);
}
function setupPlaceSearch() {
  const out = $('place-results');
  $('place-close').addEventListener('click', () => $('place-dialog').close());
  $('place-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    out.innerHTML = '<p class="small skeleton">Searching…</p>';
    let hits;
    try { hits = await searchPlaces($('place-input').value); } catch (err) { console.error('geocode', err); out.innerHTML = '<p class="small">Search is unavailable right now.</p>'; return; }
    if (!hits.length) { out.innerHTML = '<p class="small">No places found. Try just the town name.</p>'; return; }
    out.innerHTML = hits.map((r, i) => `<button type="button" class="place-hit" data-i="${i}">${esc(r.name)}<span>${esc([r.admin1, r.country].filter(Boolean).join(', '))}</span></button>`).join('');
    out.querySelectorAll('.place-hit').forEach((b) => b.addEventListener('click', async () => {
      const r = hits[+b.dataset.i];
      out.innerHTML = '<p class="small skeleton">Finding the nearest tide and current stations…</p>';
      try {
        const loc = await resolveHere(r.latitude, r.longitude, r.name);
        localStorage.setItem('mw-here', JSON.stringify(loc));
        $('place-dialog').close();
        changeLocation(loc);
      } catch (err) { console.error('place', err); out.innerHTML = '<p class="small">Could not set up that place.</p>'; }
    }));
  });
}

/* ---------------- boot ---------------- */
function boot() {
  buildLocationSelect();
  setupTabs();
  setupTextSize();
  setupGeo();
  setupPlaceSearch();
  $('refresh-btn').addEventListener('click', loadAll);
  loadAll();
  setInterval(updateTimestamp, 30000);
  // refresh when returning to the app
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && state.data && Date.now() - state.data.at > 5 * 60000) loadAll();
  });
  // PWA
  if ('serviceWorker' in navigator) {
    const hadWorker = !!navigator.serviceWorker.controller;
    // when a new version takes over, reload once so its files are the ones on screen
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (hadWorker && !window.__mwReloaded) { window.__mwReloaded = true; location.reload(); }
    });
    navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then((reg) => {
      // an installed app can stay open for days, so look for a new version whenever it comes back
      document.addEventListener('visibilitychange', () => { if (!document.hidden) reg.update().catch(() => {}); });
    }).catch(() => {});
  }
}
boot();
