'use strict';

const $ = id => document.getElementById(id);
const fmt = (value, digits = 1) => new Intl.NumberFormat('id-ID', {
  maximumFractionDigits: digits,
}).format(value);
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
const FEED = 'https://api.thingspeak.com/channels/3610584/feeds.json?results=300&status=true';
const POLL_MS = 15_000;
const STALE_MS = 60_000;
const FORECAST_MS = 60_000;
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
  show('eta', row?.eta, 'menit');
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
  show('ref', candidate?.reference_cm, 'cm');
  $('thresholds').textContent = candidate?.thresholds_cm.map((v, i) => RISKS[i + 1] + ' ' + fmt(v) + ' cm').join(' · ') ?? '—';
  show('overflow', candidate?.overflow_cm, 'cm');
  $('metadata').textContent = metadataMessage;
  paintRiver(config ? {
    water_level_cm: row.level,
    visual_fill_ratio: Math.min(1, Math.max(0, (row.level - config.visual_base_cm) / config.visual_height_cm)),
    distance_valid: row.distance > 0,
    overflow: row.level >= config.overflow_cm,
    overflow_threshold_cm: config.overflow_cm,
    calibration_mode: config.mode,
  } : null, config);
  renderChart();
}

function addSVG(parent, name, attributes, label) {
  const node = document.createElementNS(svgNS, name);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
  if (label !== undefined) node.textContent = label;
  parent.append(node);
}

function renderChart() {
  const chart = $('chart');
  const selection = rows.slice(-Number($('range').value));
  const points = selection.flatMap(row => [row.level, row.prediction]).filter(Number.isFinite);
  chart.replaceChildren();
  chart.toggleAttribute('hidden', points.length === 0);
  $('chart-empty').hidden = points.length > 0;
  if (!points.length) {
    $('chart-empty').textContent = lastRead === null ? 'Menunggu data ThingSpeak.' : 'Belum ada level atau prediksi pada rentang ini.';
    return;
  }
  const width = Math.max(200, chart.clientWidth);
  const height = chart.clientHeight;
  const left = 46, right = width - 26, top = 23, bottom = height - 29;
  const start = selection[0].time;
  const lastForecast = selection.findLast(row => row.prediction !== null);
  const end = Math.max(start + POLL_MS, selection.at(-1).time, (lastForecast?.time ?? start - FORECAST_MS) + FORECAST_MS);
  const margin = Math.max((Math.max(...points) - Math.min(...points)) * 0.08, 0.1);
  const low = Math.min(...points) - margin, high = Math.max(...points) + margin;
  const x = t => left + (t - start) / (end - start) * (right - left);
  const y = v => bottom - (v - low) / (high - low) * (bottom - top);
  chart.setAttribute('viewBox', [0, 0, width, height].join(' '));
  addSVG(chart, 'text', { x: 4, y: 13 }, 'cm');
  for (let i = 0; i <= 4; i++) {
    const level = low + (high - low) * i / 4;
    addSVG(chart, 'line', { x1: left, x2: right, y1: y(level), y2: y(level), class: 'gridline' });
    addSVG(chart, 'text', { x: left - 7, y: y(level) + 4, 'text-anchor': 'end' }, fmt(level, 2));
  }
  const tickCount = width < 350 ? 2 : 4;
  for (let i = 0; i <= tickCount; i++) {
    const time = start + (end - start) * i / tickCount;
    addSVG(chart, 'text', { x: x(time), y: height - 9, 'text-anchor': 'middle' }, shortTime.format(time));
  }
  let previous = null;
  for (const row of selection) {
    if (row.level !== null) {
      if (previous && row.time - previous.time < STALE_MS) {
        addSVG(chart, 'line', { x1: x(previous.time), y1: y(previous.level),
          x2: x(row.time), y2: y(row.level), class: 'actual' });
      }
      addSVG(chart, 'circle', { cx: x(row.time), cy: y(row.level), r: 1.7, class: 'actual' });
    }
    if (row.prediction !== null) {
      const px = x(row.time + FORECAST_MS), py = y(row.prediction);
      addSVG(chart, 'rect', { x: px - 2, y: py - 2, width: 4, height: 4,
        transform: 'rotate(45 ' + px + ' ' + py + ')', class: 'forecast' });
    }
    previous = row.level === null ? null : row;
  }
}

async function refresh() {
  try {
    const response = await fetch(FEED, {
      method: 'GET', cache: 'no-store', credentials: 'omit', signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) throw new Error('HTTP ' + response.status);
    const { channel, feeds } = await response.json();
    if (channel?.id !== 3610584 || !Array.isArray(feeds)
      || !LABELS.every((label, index) => channel['field' + (index + 1)] === label)) {
      connection = 'Skema Cloud Berubah';
      renderStatus(rows.at(-1));
      return;
    }
    const parsed = feeds.filter(entry => entry && typeof entry === 'object').map(parseRow)
      .filter(row => Number.isFinite(row.time))
      .sort((a, b) => a.time - b.time || a.id - b.id);
    rows = parsed;
    lastRead = Date.now();
    connection = 'Cloud Terhubung';
    renderValues(rows.at(-1), channel);
  } catch {
    connection = 'Cloud Tidak Terjangkau';
  }
  renderStatus(rows.at(-1));
}

function setNavigation(open) {
  document.body.classList.toggle('collapsed', open);
  $('sidebar-toggle').setAttribute('aria-expanded', String(open));
  $('sidebar-toggle').setAttribute('aria-label', open ? 'Tutup navigasi' : 'Buka navigasi');
}
$('sidebar-toggle').addEventListener('click', () => setNavigation(!document.body.classList.contains('collapsed')));
document.querySelectorAll('#sidebar a').forEach(link => link.addEventListener('click', () => setNavigation(false)));
document.addEventListener('keydown', event => { if (event.key === 'Escape') setNavigation(false); });
$('range').addEventListener('change', renderChart);
new ResizeObserver(renderChart).observe($('history'));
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

