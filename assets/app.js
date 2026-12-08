/* 台灣不動產市場觀察 — front end. Reads data/re.json, renders ECharts. */
(() => {
'use strict';
const SER = ['#257de0', '#f47230', '#00b894', '#f2a600', '#ee7fac', '#008a17', '#6a4ce2', '#ec4647'];
const INK = '#1d2b36', INK2 = '#44525e', MUTED = '#7a8490', GRID = '#ece6da', UP = '#c8442f', DOWN = '#2e7d4f';
const SIX = ['臺北市', '新北市', '桃園市', '臺中市', '臺南市', '高雄市'];
const COUNTIES = ['臺北市', '新北市', '桃園市', '臺中市', '臺南市', '高雄市', '基隆市', '新竹市', '新竹縣', '苗栗縣',
  '彰化縣', '南投縣', '雲林縣', '嘉義市', '嘉義縣', '屏東縣', '宜蘭縣', '花蓮縣', '臺東縣', '澎湖縣', '金門縣', '連江縣'];
const MIN_N = 30;
let D = null;
const charts = {};
const state = { county: '全國', range: 10 };

/* ---------- helpers ---------- */
const $ = (s) => document.querySelector(s);
const fmt = (v, d = 0) => v == null || isNaN(v) ? '—' : Number(v).toLocaleString('zh-TW', { minimumFractionDigits: d, maximumFractionDigits: d });
const sgn = (v, d = 1, unit = '%') => v == null || isNaN(v) ? '—' : (Math.abs(v) < 0.5 * 10 ** -d ? `■ ${fmt(0, d)}${unit}` : `${v > 0 ? '▲' : '▼'} ${fmt(Math.abs(v), d)}${unit}`);
const cls = (v) => v == null || isNaN(v) || Math.abs(v) < 0.05 ? 'flat' : v > 0 ? 'up' : 'down';
const keys = (o) => Object.keys(o || {}).sort();
const startYear = () => new Date().getFullYear() - state.range;
const inRange = (k) => +k.slice(0, 4) >= startYear();
const qOf = (ym) => `${ym.slice(0, 4)}Q${Math.floor((+ym.slice(5, 7) - 1) / 3) + 1}`;
const prevQ = (q, n = 4) => { let y = +q.slice(0, 4), i = +q.slice(5); for (let k = 0; k < n; k++) { i--; if (!i) { i = 4; y--; } } return `${y}Q${i}`; };
const ymAdd = (ym, n) => { let y = +ym.slice(0, 4), m = +ym.slice(5, 7) + n; while (m < 1) { m += 12; y--; } while (m > 12) { m -= 12; y++; } return `${y}-${String(m).padStart(2, '0')}`; };

function roll(series, n = 12) {           // rolling n-month sum, requires n consecutive months
  const out = {}; const ks = keys(series);
  ks.forEach((k) => {
    let s = 0, ok = true;
    for (let i = 0; i < n; i++) { const v = series[ymAdd(k, -i)]; if (v == null) { ok = false; break; } s += v; }
    if (ok) out[k] = s;
  });
  return out;
}
function yoy(series, lag = 12) {
  const out = {};
  keys(series).forEach((k) => { const p = series[ymAdd(k, -lag)]; if (p) out[k] = (series[k] / p - 1) * 100; });
  return out;
}
const last = (o) => { const ks = keys(o).filter((k) => o[k] != null); return ks.length ? [ks[ks.length - 1], o[ks[ks.length - 1]]] : [null, null]; };

/* LVR helpers */
const LQ = (area) => (D.lvr && D.lvr.quarterly && D.lvr.quarterly[area]) || {};
const completeQ = () => {            // last quarter whose final month is fully back-filled
  const ct = D.lvr && D.lvr.complete_through; if (!ct) return null;
  const q = qOf(ct); return +ct.slice(5, 7) % 3 === 0 ? q : prevQ(q, 1);
};
function lvrSeries(area, key, minN = MIN_N) {
  const q = LQ(area), out = {}; const cq = completeQ();
  keys(q).filter((k) => !cq || k <= cq).forEach((k) => { const r = q[k]; const n = r[key + '_n']; if (r[key] != null && (n == null || n >= minN)) out[k] = r[key]; });
  return out;
}
/* pooled last-4-quarter median proxy: n-weighted mean of quarterly medians */
function last4(area, key, upto) {
  const q = LQ(area); let s = 0, n = 0; let k = upto || completeQ();
  for (let i = 0; i < 4 && k; i++) { const r = q[k]; if (r && r[key] != null) { const w = r[key + '_n'] ?? r[key.split('_')[0] + '_n'] ?? 0; s += r[key] * w; n += w; } k = prevQ(k, 1); }
  return n >= MIN_N ? s / n : null;
}
function last4n(area, key, upto) {
  const q = LQ(area); let n = 0; let k = upto || completeQ();
  for (let i = 0; i < 4 && k; i++) { const r = q[k]; if (r) n += r[key + '_n'] ?? r[key.split('_')[0] + '_n'] ?? 0; k = prevQ(k, 1); }
  return n;
}
const B = (area, key) => (D.building && D.building[area] && D.building[area][key]) || {};
const P = (which, area, key) => (D[which] && D[which][area] && D[which][area][key]) || {};

/* ---------- chart plumbing ---------- */
function baseOpt(extra) {
  return Object.assign({
    color: SER,
    textStyle: { fontFamily: '"Noto Sans TC","Microsoft JhengHei",system-ui,sans-serif', color: INK2 },
    grid: { left: 8, right: 18, top: 36, bottom: 8, containLabel: true },
    tooltip: { trigger: 'axis', confine: true, backgroundColor: '#fffdf8', borderColor: '#d9d2c3', textStyle: { color: INK, fontSize: 12.5 },
      axisPointer: { type: 'line', lineStyle: { color: '#b9b2a4' } } },
    legend: { top: 0, left: 0, itemWidth: 14, itemHeight: 8, textStyle: { color: INK2, fontSize: 12 }, type: 'scroll' },
  }, extra);
}
const xCat = (data) => ({ type: 'category', data, boundaryGap: false, axisLine: { lineStyle: { color: '#cfc8b9' } }, axisTick: { show: false }, axisLabel: { color: MUTED, hideOverlap: true } });
const yVal = (name, extra) => Object.assign({ type: 'value', name, nameTextStyle: { color: MUTED, align: 'left' }, scale: true, splitLine: { lineStyle: { color: GRID } }, axisLabel: { color: MUTED } }, extra || {});
const line = (name, data, extra) => Object.assign({ name, type: 'line', data, showSymbol: false, symbolSize: 8, lineWidth: 2, lineStyle: { width: 2 }, connectNulls: true, emphasis: { focus: 'series' } }, extra || {});

function prelimArea(xs) {          // shade quarters/months that are still being back-filled
  const cq = completeQ(); if (!cq || !xs.length) return undefined;
  const isQ = xs[0].includes('Q');
  const first = xs.find((x) => (isQ ? x : qOf(x)) > cq);
  if (!first) return undefined;
  return { silent: true, itemStyle: { color: 'rgba(122,132,144,.10)' }, label: { show: true, position: 'insideTop', color: MUTED, fontSize: 11, formatter: '初步' },
    data: [[{ xAxis: first }, { xAxis: xs[xs.length - 1] }]] };
}

function lineChart(id, seriesMap, { unit = '', digits = 1, prelim = false, zero = false, extraSeries = [] } = {}) {
  const xs = [...new Set(Object.values(seriesMap).flatMap((s) => keys(s)))].filter(inRange).sort();
  const series = Object.entries(seriesMap).map(([name, s], i) => line(name, xs.map((x) => s[x] == null ? null : +s[x].toFixed(digits + 1)), { color: SER[i % 8] }));
  if (prelim && series.length) series[0].markArea = prelimArea(xs);
  const single = series.length === 1;
  render(id, baseOpt({
    legend: single ? { show: false } : baseOpt().legend,
    grid: { left: 8, right: 18, top: single ? 18 : 36, bottom: 8, containLabel: true },
    tooltip: Object.assign(baseOpt().tooltip, { valueFormatter: (v) => v == null ? '—' : fmt(v, digits) + unit }),
    xAxis: xCat(xs), yAxis: yVal('', { scale: !zero }), series: series.concat(extraSeries),
  }));
}

function barChart(id, cats, seriesMap, { unit = '', digits = 1, horizontal = false, signed = false, sort = true } = {}) {
  let order = cats.map((c, i) => i);
  const first = Object.values(seriesMap)[0];
  if (sort) order.sort((a, b) => (first[b] ?? -1e9) - (first[a] ?? -1e9));
  const cs = order.map((i) => cats[i]);
  const series = Object.entries(seriesMap).map(([name, arr], si) => ({
    name, type: 'bar', barMaxWidth: 18, barGap: '20%',
    data: order.map((i) => arr[i] == null ? null : {
      value: +(+arr[i]).toFixed(digits + 1),
      itemStyle: { color: signed ? (arr[i] >= 0 ? UP : DOWN) : SER[si], borderRadius: horizontal ? [0, 4, 4, 0] : [4, 4, 0, 0] },
    }),
    label: Object.keys(seriesMap).length === 1 ? { show: true, position: horizontal ? 'right' : 'top', color: INK2, fontSize: 11, formatter: (p) => fmt(p.value, digits) } : undefined,
  }));
  const catAxis = { type: 'category', data: cs, axisTick: { show: false }, axisLine: { lineStyle: { color: '#cfc8b9' } }, axisLabel: { color: INK2, interval: 0, fontSize: 11.5 } };
  const valAxis = yVal('', { scale: false });
  if (horizontal) { catAxis.inverse = true; }
  else { catAxis.axisLabel.rotate = cs.length > 12 ? 40 : 0; }
  const multi = Object.keys(seriesMap).length > 1;
  render(id, baseOpt({
    legend: multi ? baseOpt().legend : { show: false },
    grid: { left: 8, right: horizontal ? 50 : 18, top: multi ? 36 : 22, bottom: 8, containLabel: true },
    tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' }, confine: true, backgroundColor: '#fffdf8', borderColor: '#d9d2c3', textStyle: { color: INK, fontSize: 12.5 }, valueFormatter: (v) => v == null ? '—' : fmt(v, digits) + unit },
    xAxis: horizontal ? valAxis : catAxis, yAxis: horizontal ? catAxis : valAxis, series,
  }));
}

function render(id, opt) {
  const el = document.getElementById(id); if (!el || !window.echarts) return;
  let c = charts[id];
  if (!c) { c = charts[id] = echarts.init(el, null, { renderer: 'canvas' }); addToggle(el, id); }
  c.setOption(opt, true);
  el._opt = opt;
  const tb = el.parentElement.querySelector('.dtable');
  if (tb && !tb.hidden) tb.innerHTML = optTable(opt);
}

/* table view for every chart (accessibility + exact numbers) */
function addToggle(el, id) {
  const h = el.parentElement.querySelector('h3'); if (!h) return;
  const b = document.createElement('button'); b.className = 'tog'; b.type = 'button'; b.textContent = '表格';
  const tb = document.createElement('div'); tb.className = 'dtable'; tb.hidden = true;
  el.after(tb);
  b.onclick = () => {
    tb.hidden = !tb.hidden; el.hidden = !tb.hidden; b.textContent = tb.hidden ? '表格' : '圖表';
    if (!tb.hidden) tb.innerHTML = optTable(el._opt); else charts[id].resize();
  };
  h.appendChild(b);
}
function optTable(opt) {
  if (!opt) return '';
  const cat = [opt.xAxis, opt.yAxis].find((a) => a && a.type === 'category');
  const ser = (opt.series || []).filter((s) => s.type !== 'scatter' || true);
  if (cat) {
    const rows = cat.data.map((c, i) => `<tr><td>${c}</td>${ser.map((s) => { const v = s.data[i]; const x = v && typeof v === 'object' ? v.value : v; return `<td>${x == null ? '—' : fmt(x, 2)}</td>`; }).join('')}</tr>`);
    return `<table><thead><tr><th></th>${ser.map((s) => `<th>${s.name || ''}</th>`).join('')}</tr></thead><tbody>${rows.reverse().join('')}</tbody></table>`;
  }
  const s = ser[0]; if (!s) return '';
  return `<table><thead><tr><th>縣市</th><th>${opt.xAxis.name || 'x'}</th><th>${opt.yAxis.name || 'y'}</th></tr></thead><tbody>${s.data.map((d) => `<tr><td>${d.name}</td><td>${fmt(d.value[0], 1)}</td><td>${fmt(d.value[1], 1)}</td></tr>`).join('')}</tbody></table>`;
}

/* ---------- sections ---------- */
function kpis() {
  const cq = completeQ();
  const nat = LQ('全國');
  const p0 = nat[cq] && nat[cq].s, p1 = nat[prevQ(cq)] && nat[prevQ(cq)].s;
  const sale = B('全國', 'sale');
  const [vm, vv] = last(sale);
  const v12 = roll(sale), v12y = yoy(v12);
  const fb = (D.five_banks || {}).rate || {}; const [rm, rv] = last(fb); const rprev = fb[ymAdd(rm || '2000-01', -12)];
  const ly = (D.loans || {}).mortgage_yoy || {}; const [lm, lv] = last(ly);
  const pa = roll(P('permits_build', '全國', 'res_area')); const pay = yoy(pa); const [pm, pv] = last(pa);
  const au = roll(B('全國', 'auction')); const auy = yoy(au); const [am, av] = last(au);
  const yld = last4('全國', 'r') && last4('全國', 's') ? last4('全國', 'r') * 12 / (last4('全國', 's') * 1e4) * 100 : null;
  const tw = D.twse || {}; const twk = keys(tw); const t0 = tw[twk[twk.length - 1]], t12 = tw[ymAdd(twk[twk.length - 1] || '2000-01', -12)];
  const rel = t0 && t12 ? ((t0.idx / t12.idx) / (t0.taiex / t12.taiex) - 1) * 100 : null;
  const items = [
    ['全國住宅中位單價', fmt(p0, 1), '萬/坪', p0 && p1 ? (p0 / p1 - 1) * 100 : null, `實價登錄 ${cq || ''}，較去年同季`],
    ['建物買賣移轉棟數', fmt(vv), '棟', sale[vm] && sale[ymAdd(vm, -12)] ? (vv / sale[ymAdd(vm, -12)] - 1) * 100 : null, `${vm || ''}，較去年同月；近12月 ${fmt(v12[vm])} 棟（${sgn(v12y[vm])}）`],
    ['五大銀行房貸利率', fmt(rv, 3), '%', rv != null && rprev != null ? (rv - rprev) : null, `${rm || ''} 新承做，較去年同月（百分點）`, 'pt'],
    ['購置住宅貸款餘額年增率', fmt(lv, 2), '%', null, `${lm || ''} 全體金融機構；餘額 ${fmt(((D.loans || {}).mortgage || {})[lm] / 1e4, 2)} 兆元`],
    ['住宅建照樓地板面積', fmt(pv / 1e4, 0), '萬㎡', pay[pm], `近12月累計至 ${pm || ''}，較前12月`],
    ['拍賣移轉棟數', fmt(av), '棟', auy[am], `近12月累計至 ${am || ''}，較前12月`],
    ['全國毛租金收益率', fmt(yld, 2), '%', null, '近四季中位租金 × 12 ÷ 中位單價'],
    ['營建股相對大盤', fmt(rel, 1), '%', null, '建材營造類指數近12月 相對 加權指數'],
  ];
  $('#kpis').innerHTML = items.map(([k, v, u, d, s, kind]) => `<div class="kpi"><div class="k">${k}</div><div class="v">${v}<small>${u}</small></div>` +
    `${d == null ? '' : `<div class="d ${cls(d)}">${kind === 'pt' ? sgn(d, 3, ' 百分點') : sgn(d)}</div>`}<div class="s">${s}</div></div>`).join('');
}

function quadData() {
  const cq = completeQ(); if (!cq) return [];
  return COUNTIES.map((c) => {
    const p0 = last4(c, 's', cq), p1 = last4(c, 's', prevQ(cq));
    const v = roll(B(c, 'sale')); const [m, v0] = last(v); const v1 = v[ymAdd(m || '2000-01', -12)];
    if (!p0 || !p1 || !v0 || !v1) return null;
    return { name: c, value: [+((v0 / v1 - 1) * 100).toFixed(1), +((p0 / p1 - 1) * 100).toFixed(1)] };
  }).filter(Boolean);
}

function reading() {
  const out = [];
  const nat = quadData();
  const cq = completeQ();
  const p0 = last4('全國', 's', cq), p1 = last4('全國', 's', prevQ(cq));
  const pv = p0 && p1 ? (p0 / p1 - 1) * 100 : null;
  const v = roll(B('全國', 'sale')); const [m, v0] = last(v); const vv = v0 && v[ymAdd(m, -12)] ? (v0 / v[ymAdd(m, -12)] - 1) * 100 : null;
  const phase = (x, y) => x >= 0 && y >= 0 ? ['量增價漲', 'up', '交易熱絡'] : x < 0 && y >= 0 ? ['量縮價漲', 'up', '惜售、價格僵持'] : x < 0 && y < 0 ? ['量縮價跌', 'down', '修正期'] : ['量增價跌', 'down', '讓價去化'];
  if (pv != null && vv != null) {
    const [t, c, d] = phase(vv, pv);
    out.push(`<span class="tag ${c}">${t}</span>全國近 12 個月買賣棟數 <b class="${cls(vv)}">${sgn(vv)}</b>，近四季中位單價 <b class="${cls(pv)}">${sgn(pv)}</b>，屬「${d}」。`);
  }
  if (nat.length) {
    const cnt = {}; nat.forEach((d) => { const t = phase(d.value[0], d.value[1])[0]; (cnt[t] = cnt[t] || []).push(d.name); });
    out.push('縣市分布：' + Object.entries(cnt).map(([k, v]) => `${k} ${v.length} 個（${v.slice(0, 6).join('、')}${v.length > 6 ? '…' : ''}）`).join('；') + '。');
  }
  const fb = (D.five_banks || {}).rate || {}; const [rm, rv] = last(fb);
  if (rv != null) { const r12 = fb[ymAdd(rm, -12)]; out.push(`五大銀行新承做房貸利率 <b>${fmt(rv, 3)}%</b>（${rm}），一年來 ${r12 == null ? '—' : `<b class="${cls(rv - r12)}">${sgn(rv - r12, 3, ' 百分點')}</b>`}。`); }
  const ly = (D.loans || {}).mortgage_yoy || {}; const cy = (D.loans || {}).construction_yoy || {}; const [lm, lv] = last(ly);
  if (lv != null) out.push(`購置住宅貸款餘額年增 <b>${fmt(lv, 2)}%</b>、建築貸款年增 <b class="${cls(cy[lm])}">${fmt(cy[lm], 2)}%</b>（${lm}）${cy[lm] < 0 ? '，建商資金收緊' : ''}。`);
  const pa = yoy(roll(P('permits_build', '全國', 'res_area'))); const [pm, pv2] = last(pa);
  if (pv2 != null) out.push(`住宅建照面積近 12 個月 <b class="${cls(pv2)}">${sgn(pv2)}</b>，${pv2 < -10 ? '未來 2–4 年新增供給可望放緩' : pv2 > 10 ? '未來 2–4 年新增供給增加' : '新增供給大致持平'}。`);
  const au = yoy(roll(B('全國', 'auction'))); const [am, av] = last(au);
  if (av != null) out.push(`拍賣移轉棟數近 12 個月 <b class="${cls(av)}">${sgn(av)}</b>${av > 20 ? '，法拍壓力升溫，值得留意' : ''}。`);
  $('#reading').innerHTML = out.map((x) => `<li>${x}</li>`).join('') || '<li>資料不足</li>';
}

function quadrant() {
  const data = quadData();
  const sel = state.county;
  render('c-quad', {
    textStyle: baseOpt().textStyle,
    grid: { left: 8, right: 24, top: 24, bottom: 8, containLabel: true },
    tooltip: { trigger: 'item', confine: true, backgroundColor: '#fffdf8', borderColor: '#d9d2c3', textStyle: { color: INK, fontSize: 12.5 },
      formatter: (p) => `<b>${p.name}</b><br>買賣棟數 ${sgn(p.value[0])}<br>中位單價 ${sgn(p.value[1])}` },
    xAxis: { type: 'value', name: '量 %', nameLocation: 'end', nameTextStyle: { color: MUTED }, splitLine: { lineStyle: { color: GRID } }, axisLabel: { color: MUTED }, axisLine: { onZero: true, lineStyle: { color: '#9a9283' } } },
    yAxis: { type: 'value', name: '價 %', nameTextStyle: { color: MUTED }, splitLine: { lineStyle: { color: GRID } }, axisLabel: { color: MUTED }, axisLine: { onZero: true, lineStyle: { color: '#9a9283' } } },
    graphic: [
      { type: 'text', right: 30, top: 30, style: { text: '量增價漲', fill: '#b9b2a4', font: '12px sans-serif' } },
      { type: 'text', left: 60, top: 30, style: { text: '量縮價漲', fill: '#b9b2a4', font: '12px sans-serif' } },
      { type: 'text', left: 60, bottom: 30, style: { text: '量縮價跌', fill: '#b9b2a4', font: '12px sans-serif' } },
      { type: 'text', right: 30, bottom: 30, style: { text: '量增價跌', fill: '#b9b2a4', font: '12px sans-serif' } },
    ],
    xAxisName: '量', series: [{
      type: 'scatter', symbolSize: (v, p) => (p.name === sel ? 16 : 10),
      data: data.map((d) => Object.assign({}, d, { itemStyle: { color: d.name === sel ? SER[1] : SER[0], borderColor: '#fffdf8', borderWidth: 2 } })),
      label: { show: true, formatter: (p) => (/^(新竹|嘉義)/.test(p.name) ? p.name : p.name.replace(/[市縣]$/, '')), position: 'right', fontSize: 11, color: INK2 },
      labelLayout: { hideOverlap: true },
    }],
  });
}

function price() {
  const c = state.county;
  lineChart('c-price-county', { 成屋: lvrSeries(c, 's'), 預售屋: lvrSeries(c, 'p') }, { unit: ' 萬/坪', prelim: true });
  lineChart('c-price-age', { '新成屋（≤5年）': lvrSeries(c, 's_new'), '中古屋（>5年）': lvrSeries(c, 's_old') }, { unit: ' 萬/坪', prelim: true });
  const six = {}; SIX.forEach((x) => { six[x] = lvrSeries(x, 's'); });
  lineChart('c-price-six', six, { unit: ' 萬/坪', prelim: true });
  lineChart('c-price-type', { 住宅大樓: lvrSeries('全國', 's_tower'), 華廈: lvrSeries('全國', 's_mid'), 公寓: lvrSeries('全國', 's_apt'), 透天厝: lvrSeries('全國', 's_house'), 套房: lvrSeries('全國', 's_suite') }, { unit: ' 萬/坪', prelim: true });
  lineChart('c-total', { 成屋: lvrSeries(c, 's_total'), 預售屋: lvrSeries(c, 'p_total') }, { unit: ' 萬', digits: 0, prelim: true });
  const tpe = D.taipei_index || {}; const m = {};
  [['全市', '全市'], ['大樓', '全市大樓'], ['公寓', '全市公寓'], ['小宅', '全市小宅']].forEach(([n, k]) => { if (tpe[k]) { m[n] = {}; keys(tpe[k]).forEach((ym) => { m[n][ym] = tpe[k][ym].idx; }); } });
  lineChart('c-tpe', m, { digits: 2 });
  const li = D.land_index || {};
  const cats = COUNTIES.filter((x) => li[x]);
  const lastP = (o) => keys(o).filter((k) => o[k] && o[k].all != null);
  const vals = cats.map((x) => { const ks = lastP(li[x]); const a = ks[ks.length - 1], b = ks[ks.length - 3]; return a && b ? (li[x][a].all / li[x][b].all - 1) * 100 : null; });
  barChart('c-land', cats, { '年變動 %': vals }, { unit: '%', digits: 2, signed: true });
}

function volume() {
  const c = state.county; const s = B(c, 'sale');
  const xs = keys(s).filter(inRange);
  render('c-vol', baseOpt({
    legend: { show: false }, grid: { left: 8, right: 18, top: 18, bottom: 8, containLabel: true },
    tooltip: Object.assign(baseOpt().tooltip, { axisPointer: { type: 'shadow' }, valueFormatter: (v) => fmt(v) + ' 棟' }),
    xAxis: Object.assign(xCat(xs), { boundaryGap: true }), yAxis: yVal('', { scale: false }),
    series: [{ name: '買賣棟數', type: 'bar', data: xs.map((x) => s[x]), itemStyle: { color: SER[0], borderRadius: [3, 3, 0, 0] }, barMaxWidth: 10 }],
  }));
  const y = yoy(roll(s));
  const ys = keys(y).filter(inRange);
  render('c-vol-yoy', baseOpt({
    legend: { show: false }, grid: { left: 8, right: 18, top: 18, bottom: 8, containLabel: true },
    tooltip: Object.assign(baseOpt().tooltip, { valueFormatter: (v) => sgn(v) }),
    xAxis: xCat(ys), yAxis: yVal('', { scale: false }),
    series: [line('近12月年增率', ys.map((x) => +y[x].toFixed(2)), { color: SER[0], areaStyle: { opacity: 0.10 }, markLine: { silent: true, symbol: 'none', data: [{ yAxis: 0 }], lineStyle: { color: '#9a9283', type: 'solid' }, label: { show: false } } })],
  }));
  const cur = [], prev = [];
  COUNTIES.forEach((x) => { const r = roll(B(x, 'sale')); const [m, v] = last(r); cur.push(v); prev.push(m ? r[ymAdd(m, -12)] : null); });
  barChart('c-vol-county', COUNTIES, { '近 12 個月': cur, '前 12 個月': prev }, { unit: ' 棟', digits: 0 });
}

function supply() {
  const c = state.county;
  const pb = roll(P('permits_build', c, 'res_area')), pu = roll(P('permits_use', c, 'res_area'));
  const sc = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, v / 1e4]));
  lineChart('c-permit', { '住宅建照': sc(pb), '住宅使照': sc(pu) }, { unit: ' 萬㎡', digits: 1, zero: true });
  lineChart('c-first', { '第一次登記': roll(B(c, 'first')) }, { unit: ' 棟', digits: 0, zero: true });
  const cqs = keys(LQ(c)).filter((k) => k <= completeQ());
  lineChart('c-presale-n', { 成屋: Object.fromEntries(cqs.map((k) => [k, LQ(c)[k].s_n])), 預售屋: Object.fromEntries(cqs.map((k) => [k, LQ(c)[k].p_n])) }, { unit: ' 筆', digits: 0, prelim: true, zero: true });
  const vals = COUNTIES.map((x) => { const y = yoy(roll(P('permits_build', x, 'res_area'))); return last(y)[1]; });
  barChart('c-permit-county', COUNTIES, { '年增率 %': vals }, { unit: '%', digits: 1, signed: true, horizontal: true });
}

function finance() {
  const fb = D.five_banks || {}, bond = D.bond || {}, lo = D.loans || {};
  lineChart('c-rate', { '五大銀行新承做房貸': fb.rate || {}, '五大銀行全部新承做放款': fb.all_rate || {}, '10年期公債殖利率': bond.gov10y || {} }, { unit: '%', digits: 3 });
  const a = fb.amount || {}; const xs = keys(a).filter(inRange);
  render('c-newloan', baseOpt({
    legend: { show: false }, grid: { left: 8, right: 18, top: 18, bottom: 8, containLabel: true },
    tooltip: Object.assign(baseOpt().tooltip, { axisPointer: { type: 'shadow' }, valueFormatter: (v) => fmt(v, 1) + ' 億元' }),
    xAxis: Object.assign(xCat(xs), { boundaryGap: true }), yAxis: yVal('', { scale: false }),
    series: [{ name: '新承做購屋貸款', type: 'bar', data: xs.map((x) => a[x]), itemStyle: { color: SER[2], borderRadius: [3, 3, 0, 0] }, barMaxWidth: 10 }],
  }));
  lineChart('c-loan-yoy', { 購置住宅貸款: lo.mortgage_yoy || {}, 建築貸款: lo.construction_yoy || {} }, { unit: '%', digits: 2 });
  const bal = Object.fromEntries(Object.entries(lo.mortgage || {}).map(([k, v]) => [k, v == null ? null : v / 1e4]));
  lineChart('c-loan-bal', { 購置住宅貸款餘額: bal }, { unit: ' 兆元', digits: 2 });
  const [, r] = last(fb.rate || {});
  const pay = COUNTIES.map((x) => { const t = last4(x, 's_total'); if (!t || !r) return null; const L = t * 1e4 * 0.8, i = r / 100 / 12, n = 360; return L * i / (1 - Math.pow(1 + i, -n)); });
  barChart('c-payment', COUNTIES, { '月付金': pay }, { unit: ' 元', digits: 0, horizontal: true });
}

function rent() {
  const c = state.county;
  lineChart('c-rent', { 中位租金: lvrSeries(c, 'r') }, { unit: ' 元/坪', digits: 0, prelim: true });
  const s = lvrSeries(c, 's'), r = lvrSeries(c, 'r'); const y = {};
  keys(s).forEach((k) => { if (r[k]) y[k] = r[k] * 12 / (s[k] * 1e4) * 100; });
  lineChart('c-yield', { 毛租金收益率: y }, { unit: '%', digits: 2, prelim: true });
  const vals = COUNTIES.map((x) => { const rr = last4(x, 'r'), ss = last4(x, 's'); return rr && ss ? rr * 12 / (ss * 1e4) * 100 : null; });
  barChart('c-yield-county', COUNTIES, { '毛租金收益率 %': vals }, { unit: '%', digits: 2, horizontal: true });
}

function stress() {
  const c = state.county;
  lineChart('c-auction', { 拍賣移轉: roll(B(c, 'auction')) }, { unit: ' 棟', digits: 0, zero: true });
  const tr = roll(B(c, 'transfer'));
  const share = (k) => { const r = roll(B(c, k)); const o = {}; keys(r).forEach((m) => { if (tr[m]) o[m] = r[m] / tr[m] * 100; }); return o; };
  const gift = (() => { const g = roll(B(c, 'gift')), sg = roll(B(c, 'spouse_gift')); const o = {}; keys(g).forEach((m) => { if (tr[m]) o[m] = (g[m] + (sg[m] || 0)) / tr[m] * 100; }); return o; })();
  lineChart('c-nonsale', { 繼承: share('inherit'), '贈與（含夫妻）': gift, 信託: share('trust'), 買賣: share('sale') }, { unit: '%', digits: 1 });
  const ps = lvrSeries(c, 's'), pp = lvrSeries(c, 'p'), prem = {};
  keys(ps).forEach((k) => { if (pp[k]) prem[k] = (pp[k] / ps[k] - 1) * 100; });
  lineChart('c-age', { 預售屋溢價: prem }, { unit: '%', digits: 1 });
  lineChart('c-area', { 成屋: lvrSeries('全國', 's_area', 0), 預售屋: lvrSeries('全國', 'p_area', 0) }, { unit: ' 坪', digits: 1, prelim: true });
}

function stock() {
  const tw = D.twse || {}; const xs = keys(tw).filter(inRange); if (!xs.length) return;
  const b = tw[xs[0]];
  const ci = {}, ti = {}, rs = {};
  xs.forEach((x) => { const v = tw[x]; ci[x] = v.idx / b.idx * 100; ti[x] = v.taiex / b.taiex * 100; rs[x] = (v.idx / v.taiex) / (b.idx / b.taiex) * 100; });
  lineChart('c-stock', { 建材營造類指數: ci, 加權指數: ti }, { digits: 1 });
  lineChart('c-stock-rs', { '建材營造 ÷ 加權': rs }, { digits: 1 });
}

function table() {
  const cols = [
    ['縣市', (a) => a, 's'],
    ['中位單價 萬/坪', (a) => last4(a, 's'), 1],
    ['單價年變動', (a) => { const p0 = last4(a, 's'), p1 = last4(a, 's', prevQ(completeQ())); return p0 && p1 ? (p0 / p1 - 1) * 100 : null; }, 'pct'],
    ['預售 萬/坪', (a) => last4(a, 'p'), 1],
    ['中位總價 萬', (a) => last4(a, 's_total'), 0],
    ['買賣棟數 12M', (a) => last(roll(B(a, 'sale')))[1], 0],
    ['棟數年變動', (a) => last(yoy(roll(B(a, 'sale'))))[1], 'pct'],
    ['住宅建照 12M 萬㎡', (a) => { const v = last(roll(P('permits_build', a, 'res_area')))[1]; return v == null ? null : v / 1e4; }, 1],
    ['建照年變動', (a) => last(yoy(roll(P('permits_build', a, 'res_area'))))[1], 'pct'],
    ['租金 元/坪', (a) => last4(a, 'r'), 0],
    ['毛收益率 %', (a) => { const r = last4(a, 'r'), s = last4(a, 's'); return r && s ? r * 12 / (s * 1e4) * 100 : null; }, 2],
    ['拍賣 12M', (a) => last(roll(B(a, 'auction')))[1], 0],
  ];
  const rows = ['全國', ...COUNTIES].map((a) => cols.map(([, f]) => f(a)));
  const tbl = $('#county-table');
  let sortCol = -1, dir = -1;
  const draw = () => {
    const body = rows.slice(1);
    if (sortCol >= 0) body.sort((x, y) => sortCol === 0 ? dir * x[0].localeCompare(y[0], 'zh-Hant') : dir * ((x[sortCol] ?? -1e15) - (y[sortCol] ?? -1e15)));
    const cell = (v, t) => t === 's' ? v : t === 'pct' ? `<span class="${cls(v)}">${sgn(v)}</span>` : fmt(v, t);
    tbl.innerHTML = `<thead><tr>${cols.map(([n], i) => `<th data-i="${i}">${n}${i === sortCol ? (dir > 0 ? ' ▲' : ' ▼') : ''}</th>`).join('')}</tr></thead>` +
      `<tbody>${[rows[0], ...body].map((r, ri) => `<tr class="${ri === 0 ? 'nat' : ''}">${r.map((v, i) => `<td>${cell(v, cols[i][2])}</td>`).join('')}</tr>`).join('')}</tbody>`;
    tbl.querySelectorAll('th').forEach((th) => { th.onclick = () => { const i = +th.dataset.i; dir = sortCol === i ? -dir : -1; sortCol = i; draw(); }; });
  };
  draw();
}

function renderAll() {
  document.querySelectorAll('h3[data-county]').forEach((h) => {
    let t = h.querySelector('.cty'); if (!t) { t = document.createElement('span'); t.className = 'cty'; t.style.cssText = 'color:#1d3b4f;font-weight:700'; h.prepend(t); }
    t.textContent = `${state.county}｜`;
  });
  const steps = [kpis, reading, quadrant, price, volume, supply, finance, rent, stress, stock, table];
  steps.forEach((f) => { try { f(); } catch (e) { console.error(f.name, e); } });
}

async function init() {
  const sel = $('#county');
  sel.innerHTML = ['全國', ...COUNTIES].map((c) => `<option>${c}</option>`).join('');
  const params = new URLSearchParams(location.search);
  if (params.get('c') && COUNTIES.includes(params.get('c'))) state.county = params.get('c');
  sel.value = state.county;
  sel.onchange = () => { state.county = sel.value; const u = new URL(location); if (state.county === '全國') u.searchParams.delete('c'); else u.searchParams.set('c', state.county); history.replaceState(null, '', u); renderAll(); };
  $('#range').onchange = (e) => { state.range = +e.target.value; renderAll(); };
  try {
    D = await (await fetch('data/re.json', { cache: 'no-cache' })).json();
  } catch (e) { $('#stamp').textContent = '資料載入失敗'; return; }
  const lv = D.lvr || {};
  $('#stamp').innerHTML = `更新：${(D.generated || '').replace('T', ' ').slice(0, 16)}<br>實價登錄至 ${lv.last_season || '—'}${lv.current_batches && lv.current_batches.length ? ` ＋ ${lv.current_batches.length} 批本期資料` : ''}；完整至 ${lv.complete_through || '—'}`;
  if (D.errors && D.errors.length) $('#errors').textContent = `本次更新未取得：${D.errors.join('；')}（沿用前次資料）`;
  renderAll();
  window.addEventListener('resize', () => Object.values(charts).forEach((c) => c.resize()));
}
document.addEventListener('DOMContentLoaded', init);
})();
