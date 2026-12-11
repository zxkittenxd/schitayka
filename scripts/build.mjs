#!/usr/bin/env node
/**
 * Считайка — генератор статического сайта.
 * Тянет официальные курсы НБРБ (api.nbrb.by), историю курсов,
 * рендерит страницы из src/pages/* в docs/*, строит sitemap/robots/IndexNow-ключ.
 * Запускается локально и по расписанию в GitHub Actions. Без внешних зависимостей.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const ROOT = path.resolve(import.meta.dirname, '..');
const SRC = path.join(ROOT, 'src');
const OUT = path.join(ROOT, 'docs');
const BASE = (process.env.BASE_URL || 'https://zxkittenxd.github.io/schitayka').replace(/\/$/, '');
const HOST = new URL(BASE).host;

const MONTHS = ['января','февраля','марта','апреля','мая','июня','июля','августа','сентября','октября','ноября','декабря'];
const ruDate = (iso) => { const d = new Date(iso); return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`; };
const isoDay = (d) => d.toISOString().slice(0, 10);
const fmt = (x, d = 4) => new Intl.NumberFormat('ru-RU', { minimumFractionDigits: d, maximumFractionDigits: d }).format(x);

async function getJSON(url, tries = 3) {
  for (let i = 0; i < tries; i++) {
    try {
      const ctl = new AbortController();
      const t = setTimeout(() => ctl.abort(), 20000);
      const res = await fetch(url, { signal: ctl.signal, headers: { 'Accept': 'application/json' } });
      clearTimeout(t);
      if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
      return await res.json();
    } catch (e) {
      console.warn(`[fetch] попытка ${i + 1}/${tries} не удалась: ${e.message}`);
      if (i === tries - 1) throw e;
      await new Promise(r => setTimeout(r, 1500 * (i + 1)));
    }
  }
}

/* ---------- данные НБРБ ---------- */
const ratesRaw = await getJSON('https://api.nbrb.by/exrates/rates?periodicity=0');
const ratesDate = ratesRaw[0].Date;
let prevRaw = [];
try {
  const prevDay = isoDay(new Date(new Date(ratesDate).getTime() - 86400000));
  prevRaw = await getJSON(`https://api.nbrb.by/exrates/rates?periodicity=0&ondate=${prevDay}`);
} catch (e) { console.warn('[fetch] нет данных за предыдущий день, дельты будут скрыты'); }

const prevMap = Object.fromEntries(prevRaw.map(r => [r.Cur_Abbreviation, r]));
const rates = {};
for (const r of ratesRaw) {
  const perUnit = r.Cur_OfficialRate / r.Cur_Scale;
  const p = prevMap[r.Cur_Abbreviation];
  const prevPerUnit = p ? p.Cur_OfficialRate / p.Cur_Scale : null;
  rates[r.Cur_Abbreviation] = {
    id: r.Cur_ID, name: r.Cur_Name, scale: r.Cur_Scale,
    rate: r.Cur_OfficialRate, perUnit,
    prev: p ? p.Cur_OfficialRate : null,
    delta: p ? +(r.Cur_OfficialRate - p.Cur_OfficialRate).toFixed(6) : null,
    deltaPct: p && p.Cur_OfficialRate ? +(((r.Cur_OfficialRate - p.Cur_OfficialRate) / p.Cur_OfficialRate) * 100).toFixed(3) : null,
  };
}

/* история для графиков: USD, EUR, RUB */
const HIST_IDS = { USD: 431, EUR: 451, RUB: 456 };
const end = new Date(ratesDate);
const start = new Date(end.getTime() - 120 * 86400000);
const history = {};
for (const [code, id] of Object.entries(HIST_IDS)) {
  try {
    const h = await getJSON(`https://api.nbrb.by/exrates/rates/dynamics/${id}?startdate=${isoDay(start)}&enddate=${isoDay(end)}`);
    history[code] = h.map(x => ({ date: x.Date.slice(0, 10), rate: x.Cur_OfficialRate }));
  } catch (e) { history[code] = []; console.warn(`[fetch] история ${code} недоступна`); }
}

fs.mkdirSync(path.join(OUT, 'data'), { recursive: true });
fs.writeFileSync(path.join(OUT, 'data', 'rates.json'), JSON.stringify({ date: ratesDate, generated: new Date().toISOString(), rates }, null, 1));
fs.writeFileSync(path.join(OUT, 'data', 'history.json'), JSON.stringify({ date: ratesDate, history }));
fs.writeFileSync(path.join(OUT, 'data', 'rates_raw.json'), JSON.stringify(ratesRaw));

/* ---------- SVG-графики ---------- */
function sparkSVG(series, color, w = 560, h = 170) {
  if (!series || series.length < 2) return '';
  const pad = { l: 10, r: 74, t: 16, b: 26 };
  const vals = series.map(p => p.rate);
  const min = Math.min(...vals), max = Math.max(...vals);
  const span = max - min || 1;
  const X = i => pad.l + (i / (series.length - 1)) * (w - pad.l - pad.r);
  const Y = v => pad.t + (1 - (v - min) / span) * (h - pad.t - pad.b);
  const pts = series.map((p, i) => `${X(i).toFixed(1)},${Y(p.rate).toFixed(1)}`);
  const line = `M${pts.join(' L')}`;
  const area = `${line} L${X(series.length - 1).toFixed(1)},${h - pad.b} L${X(0).toFixed(1)},${h - pad.b} Z`;
  const last = series[series.length - 1];
  const gid = 'g' + crypto.randomUUID().slice(0, 8);
  return `<svg class="spark" viewBox="0 0 ${w} ${h}" role="img" aria-label="График курса за 120 дней" preserveAspectRatio="xMidYMid meet">
<defs><linearGradient id="${gid}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${color}" stop-opacity=".22"/><stop offset="1" stop-color="${color}" stop-opacity="0"/></linearGradient></defs>
<path d="${area}" fill="url(#${gid})"/><path d="${line}" fill="none" stroke="${color}" stroke-width="2.4" stroke-linejoin="round" stroke-linecap="round"/>
<circle cx="${X(series.length - 1).toFixed(1)}" cy="${Y(last.rate).toFixed(1)}" r="3.4" fill="${color}"/>
<text x="${w - pad.r + 8}" y="${Y(last.rate) + 4}" class="spark-last">${fmt(last.rate)}</text>
<text x="${pad.l}" y="${pad.t - 4}" class="spark-minmax">макс ${fmt(max)}</text>
<text x="${pad.l}" y="${h - 6}" class="spark-minmax">мин ${fmt(min)} · ${series[0].date.slice(0, 10).split('-').reverse().join('.')} — ${last.date.split('-').reverse().join('.')}</text>
</svg>`;
}
function miniSpark(series, color) {
  if (!series || series.length < 2) return '';
  const vals = series.map(p => p.rate);
  const min = Math.min(...vals), max = Math.max(...vals), span = max - min || 1;
  const pts = series.map((p, i) => `${(i / (series.length - 1) * 116 + 2).toFixed(1)},${(30 - (p.rate - min) / span * 26).toFixed(1)}`).join(' ');
  return `<svg class="mini-spark" viewBox="0 0 120 34" aria-hidden="true"><polyline points="${pts}" fill="none" stroke="${color}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
}

/* ---------- токены ---------- */
const FLAGS = { USD:'🇺🇸', EUR:'🇪🇺', RUB:'🇷🇺', CNY:'🇨🇳', PLN:'🇵🇱', GBP:'🇬🇧', CHF:'🇨🇭', JPY:'🇯🇵', CAD:'🇨🇦', AUD:'🇦🇺', NZD:'🇳🇿', SEK:'🇸🇪', NOK:'🇳🇴', DKK:'🇩🇰', CZK:'🇨🇿', UAH:'🇺🇦', KZT:'🇰🇿', KGS:'🇰🇬', AMD:'🇦🇲', MDL:'🇲🇩', TRY:'🇹🇷', AED:'🇦🇪', INR:'🇮🇳', BRL:'🇧🇷', VND:'🇻🇳', IRR:'🇮🇷', ISK:'🇮🇸', SGD:'🇸🇬', KWD:'🇰🇼', XDR:'🌐' };
const ORDER = ['USD','EUR','RUB','CNY','PLN'];
const codes = [...ORDER, ...Object.keys(rates).filter(c => !ORDER.includes(c)).sort()];

function deltaHTML(r, withPct = true) {
  if (r.delta === null) return '<span class="delta delta-na">—</span>';
  const up = r.delta > 0, flat = Math.abs(r.delta) < 1e-9;
  const cls = flat ? 'delta-flat' : up ? 'delta-up' : 'delta-down';
  const arrow = flat ? '·' : up ? '▲' : '▼';
  const pct = withPct && r.deltaPct !== null ? ` (${up ? '+' : ''}${fmt(r.deltaPct, 2)}%)` : '';
  return `<span class="delta ${cls}">${arrow} ${fmt(Math.abs(r.delta))}${pct}</span>`;
}

const rows = codes.map(c => {
  const r = rates[c];
  return `<tr><td class="cur-name"><span class="flag">${FLAGS[c] || '💱'}</span> ${r.name}</td><td class="cur-code">${r.scale} ${c}</td><td class="num" data-rate-cell="${c}">${fmt(r.rate)}</td><td class="num">${deltaHTML(r)}</td></tr>`;
}).join('\n');

const options = codes.map(c => `<option value="${c}">${FLAGS[c] || ''} ${c} — ${rates[c].name}</option>`).join('\n');

const tokens = {
  '{{BASE}}': BASE,
  '{{HOST}}': HOST,
  '{{RATES_DATE}}': ruDate(ratesDate),
  '{{RATES_DATE_ISO}}': ratesDate.slice(0, 10),
  '{{BUILD_DATE}}': ruDate(new Date().toISOString()),
  '{{BUILD_DATE_ISO}}': isoDay(new Date()),
  '{{YEAR}}': String(new Date().getUTCFullYear()),
  '{{RATES_TABLE_ROWS}}': rows,
  '{{CONVERTER_OPTIONS}}': options,
  '{{SPARK_USD}}': sparkSVG(history.USD, '#0b7a4b'),
  '{{SPARK_EUR}}': sparkSVG(history.EUR, '#2456a6'),
  '{{SPARK_RUB}}': sparkSVG(history.RUB, '#b3541e'),
  '{{MINI_USD}}': miniSpark(history.USD, '#0b7a4b'),
  '{{MINI_EUR}}': miniSpark(history.EUR, '#2456a6'),
  '{{MINI_RUB}}': miniSpark(history.RUB, '#b3541e'),
  '{{RATES_JSON}}': JSON.stringify(Object.fromEntries(Object.entries(rates).map(([c, r]) => [c, { rate: r.rate, scale: r.scale, perUnit: +r.perUnit.toFixed(8), name: r.name }]))),
};
for (const c of ['USD','EUR','RUB','CNY','PLN','GBP']) {
  const r = rates[c];
  tokens[`{{${c}_RATE}}`] = fmt(r.rate);
  tokens[`{{${c}_UNIT}}`] = fmt(r.perUnit);
  tokens[`{{${c}_DELTA}}`] = deltaHTML(r, false);
  tokens[`{{${c}_SCALE}}`] = String(r.scale);
}

/* ---------- FAQ → JSON-LD ---------- */
const stripTags = (html) => html.replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ').replace(/&laquo;/g, '«').replace(/&raquo;/g, '»').replace(/&mdash;/g, '—').replace(/\s+/g, ' ').trim();
function faqJsonLd(content, url) {
  const re = /<details class="faq">\s*<summary>([\s\S]*?)<\/summary>\s*<div class="faq-a">([\s\S]*?)<\/div>\s*<\/details>/g;
  const items = [];
  let m;
  while ((m = re.exec(content))) items.push({ '@type': 'Question', name: stripTags(m[1]), acceptedAnswer: { '@type': 'Answer', text: stripTags(m[2]) } });
  if (!items.length) return null;
  return { '@context': 'https://schema.org', '@type': 'FAQPage', mainEntity: items };
}

/* ---------- страницы ---------- */
const PAGES = [
  { file: 'index.html', src: 'index.html', title: 'Считайка — калькуляторы и курсы валют для Беларуси', desc: 'Официальные курсы НБРБ с обновлением дважды в день, конвертер валют, калькуляторы зарплаты, кредита, вклада и пошлины на посылки. Бесплатно, без регистрации.', app: false, crumb: 'Главная' },
  { file: 'kurs-valjut.html', src: 'kurs-valjut.html', title: `Курс валют НБРБ на ${ruDate(ratesDate)} — таблица и конвертер | Считайка`, desc: `Официальный курс доллара, евро, российского рубля и юаня Нацбанка Беларуси на ${ruDate(ratesDate)}. Таблица всех валют, графики за 120 дней, конвертер BYN.`, app: false, crumb: 'Курсы валют' },
  { file: 'zarplata.html', src: 'zarplata.html', title: 'Калькулятор зарплаты в Беларуси 2026 — из «грязными» в «на руки» | Считайка', desc: 'Расчёт зарплаты netto/brutto в Беларуси в 2026 году: подоходный 13%, ФСЗН 1%, вычеты 216 и 63 руб. Обратный расчёт: сколько начислить, чтобы получить нужную сумму на руки.', app: true, crumb: 'Зарплата' },
  { file: 'kredit.html', src: 'kredit.html', title: 'Кредитный калькулятор Беларуси — аннуитет и дифференцированный платёж | Считайка', desc: 'Рассчитайте ежемесячный платёж по кредиту, переплату и график платежей: аннуитетный и дифференцированный. Ставки в BYN, расчёт по стандартным банковским формулам.', app: true, crumb: 'Кредит' },
  { file: 'posylka.html', src: 'posylka.html', title: 'Калькулятор пошлины на посылку в Беларусь 2026 — лимит 200 € и 31 кг | Считайка', desc: 'Проверьте, будет ли пошлина на посылку из-за границы: лимит 200 евро и 31 кг, ставка 15% с превышения (мин. 2 €/кг), сбор 10 BYN. Пересчёт по курсу НБРБ.', app: true, crumb: 'Посылки' },
  { file: 'vklad.html', src: 'vklad.html', title: 'Калькулятор вклада (депозита) в Беларуси — с капитализацией | Считайка', desc: 'Доход по депозиту в BYN или валюте: ежемесячная капитализация, пополнения, налог на проценты. Сравните, сколько принесёт вклад за весь срок.', app: true, crumb: 'Вклад' },
];

const layout = fs.readFileSync(path.join(SRC, 'layout.html'), 'utf8');
const css = fs.readFileSync(path.join(SRC, 'assets', 'app.css'), 'utf8');
const appjs = fs.readFileSync(path.join(SRC, 'assets', 'app.js'), 'utf8');

const urls = [];
for (const p of PAGES) {
  let content = fs.readFileSync(path.join(SRC, 'pages', p.src), 'utf8');
  for (const [k, v] of Object.entries(tokens)) content = content.split(k).join(v);
  const canonical = p.file === 'index.html' ? BASE + '/' : `${BASE}/${p.file}`;
  const graph = [];
  if (p.file === 'index.html') {
    graph.push({ '@context': 'https://schema.org', '@type': 'WebSite', name: 'Считайка', url: BASE + '/', inLanguage: 'ru', description: p.desc });
  } else {
    graph.push({ '@context': 'https://schema.org', '@type': 'BreadcrumbList', itemListElement: [
      { '@type': 'ListItem', position: 1, name: 'Считайка', item: BASE + '/' },
      { '@type': 'ListItem', position: 2, name: p.crumb, item: canonical },
    ]});
  }
  if (p.app) graph.push({ '@context': 'https://schema.org', '@type': 'SoftwareApplication', name: p.title.split(' | ')[0], applicationCategory: 'FinanceApplication', operatingSystem: 'Web', url: canonical, inLanguage: 'ru', offers: { '@type': 'Offer', price: '0', priceCurrency: 'BYN' } });
  const faq = faqJsonLd(content, canonical);
  if (faq) graph.push(faq);
  const jsonld = graph.map(g => `<script type="application/ld+json">${JSON.stringify(g)}</script>`).join('\n');
  let html = layout
    .split('{{TITLE}}').join(p.title)
    .split('{{DESC}}').join(p.desc)
    .split('{{CANONICAL}}').join(canonical)
    .split('{{CSS}}').join(css)
    .split('{{APPJS}}').join(appjs)
    .split('{{JSONLD}}').join(jsonld)
    .split('{{CONTENT}}').join(content);
  for (const [k, v] of Object.entries(tokens)) html = html.split(k).join(v);
  if (/\{\{[A-Z_]+\}\}/.test(html)) console.warn(`[warn] незаменённые токены в ${p.file}:`, html.match(/\{\{[A-Z_]+\}\}/g));
  fs.writeFileSync(path.join(OUT, p.file), html);
  urls.push(canonical);
  console.log(`[ok] ${p.file}`);
}

/* ---------- 404 ---------- */
let nf = layout
  .split('{{TITLE}}').join('Страница не найдена — Считайка')
  .split('{{DESC}}').join('Такой страницы нет. Вернитесь на главную — курсы валют и калькуляторы на месте.')
  .split('{{CANONICAL}}').join(BASE + '/404.html')
  .split('{{CSS}}').join(css).split('{{APPJS}}').join(appjs).split('{{JSONLD}}').join('')
  .split('{{CONTENT}}').join('<section class="hero"><h1>404 — такой страницы нет</h1><p class="lead">Но курсы и калькуляторы никуда не делись.</p><p><a class="btn" href="/schitayka/">← На главную</a></p></section>');
for (const [k, v] of Object.entries(tokens)) nf = nf.split(k).join(v);
fs.writeFileSync(path.join(OUT, '404.html'), nf);

/* ---------- sitemap / robots / IndexNow ---------- */
const today = isoDay(new Date());
fs.writeFileSync(path.join(OUT, 'sitemap.xml'), `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.map(u => `<url><loc>${u}</loc><lastmod>${today}</lastmod></url>`).join('\n')}\n</urlset>\n`);
fs.writeFileSync(path.join(OUT, 'robots.txt'), `User-agent: *\nAllow: /\nSitemap: ${BASE}/sitemap.xml\n`);
const keyFile = path.join(OUT, 'indexnow-key.txt');
if (!fs.existsSync(keyFile)) fs.writeFileSync(keyFile, crypto.randomBytes(16).toString('hex'));
const key = fs.readFileSync(keyFile, 'utf8').trim();
fs.writeFileSync(path.join(OUT, `${key}.txt`), key);
fs.writeFileSync(path.join(OUT, 'indexnow-urls.json'), JSON.stringify({ host: HOST, key, keyLocation: `${BASE}/${key}.txt`, urlList: urls }, null, 1));

console.log(`\nГотово: ${PAGES.length} страниц + 404, курсы на ${ratesDate.slice(0, 10)}, USD=${rates.USD.rate}, EUR=${rates.EUR.rate}`);
