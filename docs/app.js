'use strict';

const $ = id => document.getElementById(id);
const formatters = [0, 1, 2, 3].map(maximumFractionDigits => new Intl.NumberFormat('id-ID', { maximumFractionDigits }));
const fmt = (value, digits = 1) => formatters[digits].format(value);
const distanceText = (value, signed = false) =>
  (signed && value > 0 ? '+' : '') + fmt(value) + ' cm';

const DEMO = Object.freeze({
  reference_cm: 40,
  thresholds_cm: [10, 20, 30],
  overflow_cm: 35,
  offset_cm: 0,
  visual_height_cm: 40,
  visual_base_cm: 0,
  mode: 'relative',
});
const LABELS = [
  'Distance (cm)', 'Water Level (cm)', 'Water Level (%)', 'Rising Rate (cm/min)',
  'Flood Risk Status', 'Predicted Water Level (cm)', 'Time to Danger (min)', 'Sensor Anomaly',
];
const RISKS = ['Normal', 'Waspada', 'Siaga', 'Bahaya'];
const FEED = 'https://api.thingspeak.com/channels/3610584/feeds.json';
const POLL_MS = 15_000;
const STALE_MS = 60_000;
const FORECAST_MS = 60_000;
const ETA_DISPLAY_LIMIT_MINUTES = 60;
const fullTime = new Intl.DateTimeFormat('id-ID', {
  timeZone: 'Asia/Jakarta', dateStyle: 'medium', timeStyle: 'medium',
});
const shortTime = new Intl.DateTimeFormat('id-ID', {
  timeZone: 'Asia/Jakarta', hour: '2-digit', minute: '2-digit',
});
const svgNS = 'http://www.w3.org/2000/svg';
let rows = [];
let config = null;
let lastRead = null;
let connection = 'Menghubungkan';

function number(raw) {
  if (typeof raw !== 'number' && (typeof raw !== 'string' || !raw.trim())) return null;
  const value = Number(raw);
  return Number.isFinite(value) ? value : null;
}

function parseRow(entry) {
  const time = typeof entry.created_at === 'string' ? Date.parse(entry.created_at) : NaN;
  return {
    time, id: number(entry.entry_id),
    distance: number(entry.field1), level: number(entry.field2),
    percent: number(entry.field3), rate: number(entry.field4),
    risk: number(entry.field5), prediction: number(entry.field6),
    eta: number(entry.field7), anomaly: number(entry.field8),
    tag: typeof entry.status === 'string' ? entry.status : '',
  };
}

function parseConfiguration(metadata) {
  if (metadata == null || (typeof metadata === 'string' && !metadata.trim())) return DEMO;
  try {
    const { river } = JSON.parse(metadata);
    const { mode, reference_cm, thresholds_cm, overflow_cm, offset_cm,
      visual_height_cm, visual_base_cm } = river;
    const numbers = [reference_cm, overflow_cm, offset_cm, visual_height_cm, visual_base_cm];
    if (mode !== 'relative' || !numbers.every(Number.isFinite)
      || reference_cm <= 0 || visual_height_cm <= 0
      || !Array.isArray(thresholds_cm) || thresholds_cm.length !== 3
      || !thresholds_cm.every(Number.isFinite)) return null;
    const [watch, alert, danger] = thresholds_cm;
    if (!(0 < watch && watch < alert && alert < danger && danger <= overflow_cm)) return null;
    return { mode, reference_cm, thresholds_cm, overflow_cm, offset_cm,
      visual_height_cm, visual_base_cm };
  } catch {
    return null;
  }
}

function validateRow(row, profile) {
  if (!row || row.level === null || row.distance === null) return 'Belum ada pembacaan yang dapat divalidasi.';
  const tag = /^v32_[a-f0-9]+_\d+_(relative|absolute)_(-?\d+(?:\.\d+)?)$/i.exec(row.tag);
  if (!tag || tag[1] !== profile.mode || Math.abs(Number(tag[2]) - profile.reference_cm) > 0.002)
    return 'Mode atau referensi pada metadata entri berbeda atau tidak tersedia.';
  if (Math.abs(row.level - (profile.reference_cm - row.distance + profile.offset_cm)) > 0.005)
    return 'Level dan jarak menunjukkan referensi atau offset berbeda.';
  if (row.percent === null || Math.abs(row.percent - 100 * row.level / profile.thresholds_cm[2])
    > 0.002 + 0.05 / profile.thresholds_cm[2])
    return 'Persentase cloud tidak dapat mengonfirmasi ambang bahaya.';
  return '';
}

function setTime(element, time) {
  element.textContent = time === null ? '—' : fullTime.format(time);
  if (time === null) element.removeAttribute('datetime');
  else element.dateTime = new Date(time).toISOString();
}

function renderStatus(row) {
  const age = row ? Date.now() - row.time : Infinity;
  const stale = age >= STALE_MS;
  const status = stale ? 'Data Tidak Terbaru' : age < -POLL_MS ? 'Waktu Data Tidak Valid' : 'Data Terbaru';
  $('connection').textContent = connection;
  $('connection').className = 'pill ' + (connection === 'Cloud Terhubung' ? 'good' : 'warn');
  const freshness = $('freshness');
  freshness.textContent = row || lastRead !== null ? status : 'Menunggu data';
  freshness.className = row && status !== 'Data Terbaru' ? 'risk1' : '';
  $('risk-label').textContent = row && status !== 'Data Terbaru' ? 'Risiko terakhir tercatat' : 'Risiko banjir';
  setTime($('last-sample'), row?.time ?? null);
  setTime($('last-read'), lastRead);
  const notices = [];
  if (stale && row) notices.push('Menampilkan pembacaan terakhir yang tersedia.');
  if (stale && !row && lastRead !== null) notices.push('Channel belum mengembalikan pembacaan.');
  if (connection !== 'Cloud Terhubung' && connection !== 'Menghubungkan') {
    notices.push('Akses baca ThingSpeak belum berhasil. Dashboard akan mencoba lagi.');
  }
  if (row && !config) notices.push('Skala penampang dijeda sampai konfigurasi sesuai.');
  $('notice').hidden = notices.length === 0;
  $('notice').textContent = notices.join(' ');
}

function renderValues(row, channel) {
  const show = (id, value, unit) => {
    $(id).textContent = value == null ? '—' : fmt(value, 2) + ' ' + unit;
  };
  show('level', row?.level, 'cm');
  show('distance', row?.distance, 'cm');
  show('rate', row?.rate, 'cm/menit');
  show('prediction', row?.prediction, 'cm');
  const eta = row?.eta;
  $('eta').textContent = eta == null || eta < 0 ? '?' : eta > ETA_DISPLAY_LIMIT_MINUTES
    ? 'Estimasi kurang andal (> 60 menit)' : fmt(eta, 2) + ' menit';
  show('percent', row?.percent, '%');
  $('prediction-time').textContent = row?.prediction == null ? '—' : fullTime.format(row.time + FORECAST_MS);
  const risk = row?.risk;
  $('risk').textContent = RISKS[risk] ?? '—';
  $('risk').className = RISKS[risk] ? 'value risk' + risk : 'value';
  $('anomaly').textContent = row?.anomaly === 0 ? 'Tidak terdeteksi'
    : row?.anomaly === 1 ? 'Terdeteksi' : '—';

  const candidate = parseConfiguration(channel.metadata);
  const mismatch = candidate ? validateRow(row, candidate) : 'Metadata konfigurasi tidak didukung atau tidak valid.';
  config = mismatch ? null : candidate;
  const metadataMessage = mismatch || (candidate === DEMO
    ? 'Profil demonstrasi · mode, referensi, offset, dan ambang bahaya cocok dengan entri terakhir.'
    : 'Profil metadata channel cocok dengan entri terakhir.');
  $('metadata').textContent = metadataMessage;
  paintRiver(config ? {
    water_level_cm: row.level,
    visual_fill_ratio: Math.min(1, Math.max(0, (row.level - config.visual_base_cm) / config.visual_height_cm)),
    distance_valid: row.distance > 0,
    overflow: row.level >= config.overflow_cm,
    overflow_threshold_cm: config.overflow_cm,
    calibration_mode: config.mode,
  } : null, config);
  if (route === 'dashboard') drawVisibleCharts();
}

function addSVG(parent, name, attributes, label) {
  const node = document.createElementNS(svgNS, name);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
  if (label !== undefined) node.textContent = label;
  parent.append(node);
}

const chartDay = new Intl.DateTimeFormat('id-ID', {
  timeZone: 'Asia/Jakarta', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit',
});
const CHARTS = {
  chart: { field: 'level', forecast: true, unit: 'cm' },
  'history-level': { field: 'level', unit: 'cm' },
  'history-distance': { field: 'distance', unit: 'cm' },
  'history-compare': { field: 'level', forecast: true, unit: 'cm' },
  'history-risk': { field: 'risk', unit: 'kode risiko' },
};

function renderChart(id, selection) {
  const chart = $(id);
  const { field, forecast, unit } = CHARTS[id];
  const riskChart = field === 'risk';
  const values = selection.map(row => row[field]);
  const predictions = forecast ? selection.filter(row => row.prediction !== null) : [];
  const points = values.filter(value => riskChart ? RISKS[value] !== undefined : value !== null)
    .concat(predictions.map(row => row.prediction));
  chart.toggleAttribute('hidden', points.length === 0);
  $(id + '-empty').hidden = points.length > 0;
  if (id === 'chart') {
    $('chart-empty').textContent = lastRead === null ? 'Menunggu data ThingSpeak.' : 'Belum ada level atau prediksi pada rentang ini.';
  }
  if (!points.length || chart.clientWidth === 0) {
    chart.replaceChildren();
    return;
  }
  const width = chart.clientWidth, height = chart.clientHeight;
  const left = 49, right = width - 30, top = 23, bottom = height - 29;
  const start = selection[0].time;
  const lastForecastTime = predictions.length ? predictions.at(-1).time + FORECAST_MS : start;
  const end = Math.max(start + POLL_MS, selection.at(-1).time, lastForecastTime);
  const minimum = Math.min(...points), maximum = Math.max(...points);
  const margin = Math.max((maximum - minimum) * 0.08, 0.1);
  const low = riskChart ? -0.15 : minimum - margin;
  const high = riskChart ? 3.15 : maximum + margin;
  const x = t => left + (t - start) / (end - start) * (right - left);
  const y = v => bottom - (v - low) / (high - low) * (bottom - top);
  chart.setAttribute('viewBox', [0, 0, width, height].join(' '));
  const graphic = document.createDocumentFragment();
  addSVG(graphic, 'text', { x: 4, y: 13 }, unit);
  const ticks = riskChart ? [0, 1, 2, 3] : Array.from({ length: 5 }, (_, i) => low + (high - low) * i / 4);
  for (const value of ticks) {
    addSVG(graphic, 'line', { x1: left, x2: right, y1: y(value), y2: y(value), class: 'gridline' });
    addSVG(graphic, 'text', { x: left - 7, y: y(value) + 4, 'text-anchor': 'end' }, fmt(value, 2));
  }
  const acrossDays = wibISO(start).slice(0, 10) !== wibISO(end).slice(0, 10);
  const timeFormat = acrossDays ? chartDay : shortTime;
  const tickCount = width < 350 || acrossDays ? 2 : 4;
  for (let i = 0; i <= tickCount; i++) {
    const time = start + (end - start) * i / tickCount;
    const anchor = i === 0 ? 'start' : i === tickCount ? 'end' : 'middle';
    addSVG(graphic, 'text', { x: x(time), y: height - 9, 'text-anchor': anchor }, timeFormat.format(time));
  }

  const segments = [], dots = [], diamonds = [];
  let previous = null;
  for (const row of selection) {
    const value = row[field];
    if (value === null || (riskChart && !RISKS[value])) {
      previous = null;
      continue;
    }
    const px = x(row.time).toFixed(2), py = y(value).toFixed(2);
    const connected = previous && row.time - previous.time < STALE_MS;
    segments.push(!connected ? 'M' + px + ' ' + py
      : riskChart ? 'H' + px + 'V' + py : 'L' + px + ' ' + py);
    dots.push('M' + px + ' ' + py + 'h.01');
    previous = row;
  }
  for (const row of predictions) {
    const px = x(row.time + FORECAST_MS).toFixed(2), py = y(row.prediction).toFixed(2);
    diamonds.push('M' + px + ' ' + py + 'm0 -2.7 2.7 2.7 -2.7 2.7 -2.7 -2.7Z');
  }
  if (segments.length) {
    addSVG(graphic, 'path', { d: segments.join(' '), class: 'actual chart-line', fill: 'none' });
    addSVG(graphic, 'path', { d: dots.join(' '), class: 'actual chart-dots' });
  }
  if (diamonds.length) addSVG(graphic, 'path', { d: diamonds.join(' '), class: 'forecast' });
  chart.replaceChildren(graphic);
}

async function readFeed(url) {
  const response = await fetch(url, {
    method: 'GET', cache: 'no-store', credentials: 'omit', signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error('Cloud Tidak Terjangkau');
  const { channel, feeds } = await response.json();
  if (channel?.id !== 3610584 || !Array.isArray(feeds)
    || !LABELS.every((label, index) => channel['field' + (index + 1)] === label)) {
    throw new Error('Skema Cloud Berubah');
  }
  const parsed = feeds.filter(entry => entry && typeof entry === 'object').map(parseRow)
    .filter(row => Number.isFinite(row.time))
    .sort((a, b) => a.time - b.time || a.id - b.id);
  return { channel, parsed };
}

async function refresh() {
  let reading;
  try {
    reading = await readFeed(FEED + '?results=300&status=true&metadata=true');
    rows = reading.parsed;
    lastRead = Date.now();
    connection = 'Cloud Terhubung';
  } catch (error) {
    connection = error.message === 'Skema Cloud Berubah' ? error.message : 'Cloud Tidak Terjangkau';
  }
  if (reading) {
    renderValues(rows.at(-1), reading.channel);
    if (historyFromLive) updateHistoryFromLive();
  }
  renderStatus(rows.at(-1));
}

const ROUTES = { dashboard: 'Dasbor', history: 'Riwayat dan Prediksi', configuration: 'Konfigurasi Demonstrasi' };
const PAGE_SIZE = 25;
const WIB_MS = 7 * 60 * 60 * 1000;
const NUMERIC_FIELDS = ['distance', 'level', 'percent', 'rate', 'risk', 'prediction', 'eta', 'anomaly'];
let route = '';
let historyRows = [];
let page = 0;
let historyRequest = 0;
let historyFromLive = false;
let liveHistoryLimit = 120;

function setNavigation(open) {
  document.body.classList.toggle('collapsed', open);
  $('sidebar-toggle').setAttribute('aria-expanded', String(open));
  $('sidebar-toggle').setAttribute('aria-label', open ? 'Tutup navigasi' : 'Buka navigasi');
}

function navigate() {
  const key = location.hash.slice(1);
  const next = Object.hasOwn(ROUTES, key) ? key : 'dashboard';
  if (route === next) return;
  const transition = Boolean(route);
  route = next;
  for (const name of Object.keys(ROUTES)) {
    const active = name === route;
    $('page-' + name).hidden = !active;
    const link = document.querySelector('nav a[href="#' + name + '"]');
    link.classList.toggle('active', active);
    if (active) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  document.title = ROUTES[route] + ' · FloodWatch AI';
  $('page-title').textContent = ROUTES[route];
  setNavigation(false);
  window.scrollTo(0, 0);
  if (transition) $('title-' + route).focus({ preventScroll: true });
  if (route === 'history' && !historyRequest) applyHistoryFilters();
  drawVisibleCharts();
}

function wibISO(time) {
  return new Date(time + WIB_MS).toISOString().slice(0, 19);
}

function showHistoryRows() {
  const total = historyRows.length;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  page = Math.min(page, pages - 1);
  const visible = historyRows.slice(Math.max(0, total - (page + 1) * PAGE_SIZE), total - page * PAGE_SIZE).reverse();
  const body = $('history-rows');
  body.replaceChildren();
  if (!visible.length) {
    const cell = body.insertRow().insertCell();
    cell.colSpan = 9;
    cell.textContent = 'Tidak ada entri untuk ditampilkan.';
  }
  for (const sample of visible) {
    const row = body.insertRow();
    row.insertCell().textContent = fullTime.format(sample.time);
    for (const field of NUMERIC_FIELDS) {
      const value = sample[field];
      const cell = row.insertCell();
      if (field === 'risk' && RISKS[value]) {
        cell.textContent = RISKS[value];
        cell.className = 'risk' + value;
      } else if (field === 'anomaly' && (value === 0 || value === 1)) {
        cell.textContent = value === 0 ? 'Sehat' : 'Gangguan';
      } else {
        cell.textContent = value === null ? '—' : fmt(value, 3);
      }
    }
  }
  $('history-page').textContent = total ? 'Halaman ' + fmt(page + 1) + ' dari ' + fmt(pages) : '0 entri';
  $('history-prev').disabled = page === 0;
  $('history-next').disabled = page + 1 >= pages;
  $('download-csv').disabled = total === 0;
}

function drawVisibleCharts() {
  if (route === 'dashboard') {
    renderChart('chart', rows.slice(-Number($('range').value)));
  } else if (route === 'history') {
    for (const id of ['history-level', 'history-distance', 'history-compare', 'history-risk']) {
      renderChart(id, historyRows);
    }
  }
}

function displayHistory(result, limit) {
  historyRows = result;
  let summary = result.length ? fmt(result.length) + ' entri · ' + fullTime.format(result[0].time)
    + ' hingga ' + fullTime.format(result.at(-1).time) + ' WIB' : 'Tidak ada entri pada rentang yang dipilih.';
  if (result.length === limit) summary += ' · Batas jumlah entri tercapai.';
  $('history-status').textContent = summary;
  showHistoryRows();
  if (route === 'history') drawVisibleCharts();
}

function updateHistoryFromLive() {
  const result = rows.slice(-liveHistoryLimit);
  const unchanged = historyRows.length === result.length
    && historyRows.at(-1)?.id === result.at(-1)?.id && historyRows.at(-1)?.time === result.at(-1)?.time;
  if (!unchanged || !result.length) displayHistory(result, liveHistoryLimit);
}

async function applyHistoryFilters() {
  const start = $('history-start').value;
  const end = $('history-end').value;
  const limit = Number($('history-limit').value);
  const request = ++historyRequest;
  historyFromLive = false;
  // The end date includes the entire selected minute.
  const from = start ? Date.parse(start + ':00+07:00') : null;
  const to = end ? Date.parse(end + ':59+07:00') : null;
  if ((from !== null && !Number.isFinite(from)) || (to !== null && !Number.isFinite(to))
    || (from !== null && to !== null && from > to)) {
    $('history-status').textContent = 'Waktu awal harus mendahului atau sama dengan waktu akhir. Hasil sebelumnya tetap ditampilkan.';
    return;
  }
  $('history-status').textContent = 'Memuat riwayat ThingSpeak…';
  if (!start && !end && limit <= 300 && lastRead !== null && connection === 'Cloud Terhubung') {
    historyFromLive = true;
    liveHistoryLimit = limit;
    page = 0;
    displayHistory(rows.slice(-limit), limit);
    return;
  }
  const query = new URLSearchParams({ results: String(limit) });
  if (from !== null) query.set('start', new Date(from).toISOString().slice(0, 19).replace('T', ' '));
  if (to !== null) query.set('end', new Date(to).toISOString().slice(0, 19).replace('T', ' '));
  try {
    const { parsed } = await readFeed(FEED + '?' + query);
    if (request !== historyRequest) return;
    historyFromLive = !start && !end && limit <= 300;
    liveHistoryLimit = limit;
    page = 0;
    displayHistory(parsed.filter(row => (from === null || row.time >= from) && (to === null || row.time <= to)).slice(-limit), limit);
  } catch {
    if (request !== historyRequest) return;
    $('history-status').textContent = historyRows.length
      ? 'Riwayat gagal dimuat. Hasil sebelumnya tetap tersedia.'
      : 'Riwayat gagal dimuat. Terapkan filter untuk mencoba kembali.';
  }
}

function downloadCSV() {
  if (!historyRows.length) return;
  const header = ['timestamp_wib', 'field1_jarak_cm', 'field2_level_cm', 'field3_level_persen',
    'field4_laju_cm_per_mnt', 'field5_risiko', 'field6_prediksi_cm', 'field7_eta_mnt', 'field8_anomali'];
  const records = historyRows.map(row => [wibISO(row.time) + '+07:00', ...NUMERIC_FIELDS.map(field => row[field] ?? '')]);
  const csv = [header, ...records].map(record => record.join(',')).join('\r\n') + '\r\n';
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'floodwatch-3610584-riwayat.csv';
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

history.scrollRestoration = 'manual';
window.addEventListener('hashchange', navigate);
$('sidebar-toggle').addEventListener('click', () => setNavigation(!document.body.classList.contains('collapsed')));
document.querySelectorAll('#sidebar a').forEach(link => link.addEventListener('click', () => {
  setNavigation(false);
  if (link.hash === location.hash) window.scrollTo(0, 0);
}));
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && document.body.classList.contains('collapsed')) {
    setNavigation(false);
    $('sidebar-toggle').focus();
  }
});
$('range').addEventListener('change', drawVisibleCharts);
$('history-filter').addEventListener('submit', event => {
  event.preventDefault();
  applyHistoryFilters();
});
$('history-filter').addEventListener('reset', () => setTimeout(applyHistoryFilters, 0));
$('history-prev').addEventListener('click', () => { page--; showHistoryRows(); });
$('history-next').addEventListener('click', () => { page++; showHistoryRows(); });
$('download-csv').addEventListener('click', downloadCSV);
new ResizeObserver(drawVisibleCharts).observe($('main'));
showHistoryRows();
navigate();
refresh();
setInterval(refresh, POLL_MS);



function paintRiver(row, config){
 const level=row?.water_level_cm, ratio=row?.visual_fill_ratio;
 const available=Number.isFinite(level);
 const wet=available&&Number.isFinite(ratio)&&ratio>0;
 const surface=$('river-surface');
 surface.setAttribute('visibility',wet?'visible':'hidden');
 $('river-pulse').setAttribute('visibility',row?.distance_valid?'visible':'hidden');

 const fill=wet?ratio:0, near=336-117*fill, far=174-70*fill;
 const left=236-66*fill, right=495+66*fill;
 const profile=`M${left} ${near} C${left-25} ${near-53} 257 ${far+34} 301 ${far} Q367 ${far-13} 433 ${far} C469 ${far+34} ${right+18} ${near-57} ${right} ${near} Q366 ${near+17} ${left} ${near} Z`;
 $('river-water').setAttribute('d',profile);
 $('water-clip-shape').setAttribute('d',profile);
 $('river-front').setAttribute('d',`M${left} ${near} Q366 ${near+17} ${right} ${near} L497 338 Q365 355 232 338 Z`);
 $('river-reflection').setAttribute('d',`M314 ${far+2} Q344 ${far+12} 357 ${near+3} L402 ${near+2} Q378 ${far+34} 426 ${far+1} Z`);
 $('river-glints').setAttribute('d',`M218 ${near-21} Q365 ${near-12} 540 ${near-28} M239 ${near-52} Q365 ${near-45} 525 ${near-56} M274 ${far+28} Q342 ${far+35} 481 ${far+23}`);
 const echoY=near-(near-far)*.49;
 $('echo-beam').setAttribute('d',`M335 198V${Math.max(199,echoY)}`);
 $('echo-marker').setAttribute('cy',Math.max(199,echoY));

 const spilling=wet&&row.overflow===true;
 const spill=$('river-overflow');
 spill.classList.toggle('wet',spilling);
 spill.classList.toggle('dry',!wet);
 spill.setAttribute('visibility',spilling?'visible':'hidden');
 const excess=spilling?Math.min(1,(level-row.overflow_threshold_cm)/8):0;
 spill.style.setProperty('--spread',String(.66+excess*.34));
 $('spill-water').setAttribute('d','M175 266Q147 262 152 256T187 245Q206 240 230 226L224 255Q198 271 175 266ZM526 232Q551 240 574 242Q610 250 587 263Q557 265 530 253Z');
 $('river-level').textContent=available?`${distanceText(level,row.calibration_mode==='relative')} · Tinggi visual ${fmt(ratio*100,1)}%${spilling?' · Luapan ilustratif':''}`:'Muka air belum tersedia';

 const limits=config?.thresholds_cm;
 $('river-scale').innerHTML=limits?.length?limits.map((value,i)=>`<span class="risk${i+1}">${['Waspada','Siaga','Bahaya'][i]} ${distanceText(value)}</span>`).join(''):'Ambang belum tersedia';
 const ruler=$('river-ruler');
 if (!config) { ruler.replaceChildren(); return; }
 const height=config.visual_height_cm, base=config.visual_base_cm;
 const ticks=Array.from({length:5},(_,i)=>base+i*height/4);
 const markup='<path d="M682 219V336" stroke="#b2c5b8"/>'+ticks.map((v,i)=>{
  const y=336-i*117/4;
  return `<path d="M677 ${y}h11" stroke="#b2c5b8"/><text x="693" y="${y+3}">${fmt(v, height%4===0?0:1)}</text>`;
 }).join('')+'<text x="693" y="203">cm</text>';
 if(ruler.innerHTML!==markup)ruler.innerHTML=markup;
}

