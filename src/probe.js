// Разведка страницы. Главная задача — НЕ отдавать агенту сырой HTML.
// Страница может весить 700 КБ; здесь она превращается в сводку на 30 строк,
// из которой уже понятно, где лежат данные и как писать парсер.

import * as cheerio from 'cheerio';
import { Http, detectChallenge } from './http.js';

const cut = (s, n = 90) => {
  const t = String(s).replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n) + '…' : t;
};

// Сайты часто вставляют состояние в HTML как JS-литерал, а не как строгий JSON:
// экранируют "<" как "\\<", чтобы не закрыть тег script, пишут \\xNN и так далее.
// Для JavaScript это законно, для JSON.parse — нет. Здесь мы это чиним.
export function looseJsonParse(raw) {
  try { return JSON.parse(raw); } catch { /* пробуем починить */ }
  const fixed = raw
    .replace(/\\x([0-9a-fA-F]{2})/g, '\\u00$1')
    .replace(/\\([^"\\\/bfnrtu])/g, '$1');
  try { return JSON.parse(fixed); } catch { return null; }
}

// --- поиск встроенного JSON ------------------------------------------------

function scanBalanced(text, start) {
  const open = text[start];
  const close = open === '{' ? '}' : ']';
  let depth = 0, inStr = false, quote = '';
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (inStr) {
      if (c === '\\') { i++; continue; }
      if (c === quote) inStr = false;
      continue;
    }
    if (c === '"' || c === "'") { inStr = true; quote = c; continue; }
    if (c === open) depth++;
    else if (c === close) { depth--; if (depth === 0) return text.slice(start, i + 1); }
  }
  return null;
}

export function extractJsonBlobs(html) {
  const out = [];

  // 1. <script type="application/json" id="...">  — Next.js, Nuxt, hh.ru и прочие
  const tagRe = /<script[^>]*type=["']application\/(?:ld\+)?json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = tagRe.exec(html))) {
    const idm = /id=["']([^"']+)["']/i.exec(m[0]);
    const data = looseJsonParse(m[1]);
    if (data) out.push({ source: idm ? `<script id="${idm[1]}">` : '<script type="application/json">', data });
  }

  // 2. window.__INITIAL_STATE__ = {...}  и любые похожие присваивания
  const varRe = /(?:window\.|var |let |const |self\.)([A-Za-z_$][\w$]*)\s*=\s*(?=[{[])/g;
  while ((m = varRe.exec(html))) {
    const raw = scanBalanced(html, varRe.lastIndex);
    if (!raw || raw.length < 200) continue;
    const data = looseJsonParse(raw);
    if (data) out.push({ source: `${m[1]} = …`, data });
  }
  return out;
}

// Ищем самый большой массив однотипных объектов — это почти всегда и есть список.
function findArrays(data, path = '', acc = [], depth = 0) {
  if (depth > 8 || acc.length > 400) return acc;
  if (Array.isArray(data)) {
    const objs = data.filter((x) => x && typeof x === 'object' && !Array.isArray(x));
    if (objs.length >= 3 && Object.keys(objs[0]).length >= 2) {
      acc.push({ path: path || '(корень)', length: data.length, keys: Object.keys(objs[0]) , sample: objs[0] });
    }
    data.slice(0, 3).forEach((v, i) => findArrays(v, `${path}[${i}]`, acc, depth + 1));
  } else if (data && typeof data === 'object') {
    for (const [k, v] of Object.entries(data)) findArrays(v, path ? `${path}.${k}` : k, acc, depth + 1);
  }
  return acc;
}

// --- поиск повторяющихся блоков в HTML ------------------------------------

function findRepeats($) {
  const counts = new Map();
  $('[class]').each((_, el) => {
    const cls = ($(el).attr('class') || '').trim().split(/\s+/).slice(0, 3).join('.');
    if (!cls) return;
    const rec = counts.get(cls) || { n: 0, el: null };
    rec.n++;
    if (!rec.el) rec.el = el;
    counts.set(cls, rec);
  });
  return [...counts.entries()]
    .filter(([, r]) => r.n >= 5)
    .map(([cls, r]) => {
      const $el = $(r.el);
      return { sel: '.' + cls, n: r.n, links: $el.find('a[href]').length, text: cut($el.text(), 70) };
    })
    .filter((c) => c.text.length > 5)
    .sort((a, b) => b.n - a.n)
    .slice(0, 8);
}

function findPaging($, baseUrl) {
  const seen = new Set();
  $('a[href]').each((_, el) => {
    const href = $(el).attr('href') || '';
    if (/([?&](page|p|offset|start|from)=\d+)|(\/page\/\d+)/i.test(href)) {
      try { seen.add(new URL(href, baseUrl).toString()); } catch { seen.add(href); }
    }
  });
  return [...seen].slice(0, 5);
}

// --- отчёт -----------------------------------------------------------------

export async function probe(url, { request = null, http = null } = {}) {
  const client = http || new Http({ headers: request?.headers || {} });
  const res = await client.get(request?.url || url, {
    method: request?.method || 'GET',
    body: request?.body,
  });

  const L = [];
  const say = (s = '') => L.push(s);
  const ctype = res.headers.get('content-type') || '';

  say(`АДРЕС     ${cut(res.url, 110)}`);
  say(`ОТВЕТ     ${res.status}, ${(res.body.length / 1024).toFixed(0)} КБ, ${cut(ctype, 40)}`);

  const challenge = detectChallenge(res.body, res.status);
  if (challenge) {
    say('');
    say(`!! ЗАЩИТА  ${challenge}`);
    say('   Сайт отдал заглушку вместо страницы. Обычным запросом его не взять.');
    say('   Дальше: уровень 2 (свои куки через Copy as cURL) — см. AGENTS.md, раздел "Уровень 2".');
    return { report: L.join('\n'), level: null, blocked: challenge, body: res.body };
  }

  let candidates = [];
  const isJson = /json/i.test(ctype) || /^\s*[[{]/.test(res.body);

  if (isJson) {
    try {
      const data = JSON.parse(res.body);
      candidates = findArrays(data).map((c) => ({ ...c, from: 'ответ целиком — это JSON' }));
      say('');
      say('ИСТОЧНИК  ответ сразу в JSON — парсер будет читать его напрямую (уровень 2)');
    } catch { /* не разобрался */ }
  }

  if (!candidates.length) {
    const blobs = extractJsonBlobs(res.body);
    for (const b of blobs) {
      for (const c of findArrays(b.data)) candidates.push({ ...c, from: b.source });
    }
    if (candidates.length) {
      say('');
      say(`ИСТОЧНИК  данные лежат внутри HTML, в JSON-блоке (уровень 1 — качать и разбирать, без браузера)`);
    }
  }

  const uniq = new Map();
  for (const c of candidates) {
    const sig = `${c.path}|${c.length}|${c.keys.join(',')}`;
    if (!uniq.has(sig)) uniq.set(sig, c);
  }
  const top = [...uniq.values()].sort((a, b) => b.length - a.length).slice(0, 5);

  if (top.length) {
    say('');
    say('НАЙДЕННЫЕ СПИСКИ (самые крупные массивы однотипных объектов)');
    for (const c of top) {
      say(`  ${String(c.length).padStart(5)} шт  ${c.from}`);
      say(`           путь: ${cut(c.path, 90)}`);
      say(`           поля: ${cut(c.keys.join(', '), 150)}`);
      const pairs = Object.entries(c.sample)
        .filter(([, v]) => ['string', 'number'].includes(typeof v) && String(v).length < 60)
        .slice(0, 4)
        .map(([k, v]) => `${k}=${cut(v, 28)}`);
      if (pairs.length) say(`           пример: ${pairs.join('  ')}`);
    }
    say('');
    say('  Если ни один список не похож на нужные данные — значит они грузятся');
    say('  отдельным запросом. Тогда уровень 2, см. AGENTS.md.');
  }

  let repeats = [];
  if (!isJson) {
    const $ = cheerio.load(res.body);
    repeats = findRepeats($);
    if (!top.length && repeats.length) {
      say('');
      say('ИСТОЧНИК  готового JSON нет — данные в разметке (уровень 1, разбор через cheerio)');
      say('');
      say('ПОВТОРЯЮЩИЕСЯ БЛОКИ (кандидаты в строки списка)');
      for (const r of repeats) {
        say(`  ${String(r.n).padStart(4)} шт  ${cut(r.sel, 60)}   ссылок внутри: ${r.links}`);
        say(`           текст: ${r.text}`);
      }
    }
    const pages = findPaging($, res.url);
    if (pages.length) {
      say('');
      say('ПАГИНАЦИЯ (ссылки, похожие на страницы)');
      for (const p of pages) say(`  ${cut(p, 110)}`);
    } else if (!isJson) {
      say('');
      say('ПАГИНАЦИЯ  ссылок со страницами не видно.');
      say('           Либо список весь на одной странице, либо подгружается запросом —');
      say('           тогда нужен Copy as cURL (см. AGENTS.md, раздел "Уровень 2").');
    }
  }

  if (!top.length && !repeats.length) {
    say('');
    say('!! НИЧЕГО НЕ НАЙДЕНО. Похоже на страницу-оболочку, которая грузит данные отдельным запросом.');
    say('   Дальше: уровень 2 (Copy as cURL) — см. AGENTS.md.');
  }

  const level = top.length || repeats.length ? (isJson ? 2 : 1) : null;
  return { report: L.join('\n'), level, blocked: null, body: res.body };
}
