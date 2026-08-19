#!/usr/bin/env node
// Единая точка входа. Команды:
//   node run.js probe <адрес> [--curl secrets/сайт.curl]   разведка страницы
//   node run.js run <задача> [--pages N] [--limit N] [--reset]   прогон
//   node run.js csv <задача>                                выгрузка в CSV
//   node run.js curl <файл>                                 проверить строку cURL

import fs from 'node:fs';
import path from 'node:path';
import * as cheerio from 'cheerio';
import { Http } from './src/http.js';
import { probe } from './src/probe.js';
import { parseCurl, hasSession } from './src/curl.js';
import { Store } from './src/store.js';
import { writeCsv } from './src/csv.js';

// .env читаем сами, чтобы не тянуть лишнюю зависимость.
if (fs.existsSync('.env')) {
  for (const line of fs.readFileSync('.env', 'utf8').split('\n')) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)$/.exec(line);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].trim();
  }
}

const argv = process.argv.slice(2);
const cmd = argv[0];
const arg = argv[1];
const flag = (name, def = null) => {
  const i = argv.indexOf('--' + name);
  return i === -1 ? def : (argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : true);
};

const loadCurl = (file) => {
  if (!file || file === true) return null;
  if (!fs.existsSync(file)) throw new Error(`Файл ${file} не найден. Сохраните в него строку из "Copy as cURL".`);
  return parseCurl(fs.readFileSync(file, 'utf8'));
};

// --------------------------------------------------------------------------

async function cmdProbe() {
  if (!arg) throw new Error('Укажите адрес: node run.js probe https://…');
  const request = loadCurl(flag('curl'));
  if (request && !hasSession(request)) {
    console.log('Предупреждение: в этой строке cURL нет куки — сессия не передастся.\n');
  }
  const { report } = await probe(arg, { request });
  console.log(report);
}

async function cmdCurl() {
  const req = parseCurl(fs.readFileSync(arg, 'utf8'));
  console.log('адрес   ', req.url);
  console.log('метод   ', req.method);
  console.log('заголовки', Object.keys(req.headers).join(', ') || '(нет)');
  console.log('сессия  ', hasSession(req) ? 'есть (куки на месте)' : 'НЕТ — сайт за логином так не откроется');
  if (req.body) console.log('тело    ', String(req.body).slice(0, 200));
}

async function cmdRun(afterReset = false) {
  const jobFile = path.resolve('jobs', `${arg}.js`);
  if (!fs.existsSync(jobFile)) throw new Error(`Нет файла jobs/${arg}.js`);
  const job = (await import(`file://${jobFile}`)).default;

  const store = new Store(job.name || arg);
  if (flag('reset') && !afterReset) {
    store.reset();
    console.log('Прошлый прогон стёрт.\n');
    return cmdRun(true);
  }

  const maxPages = Number(flag('pages', 0)) || Infinity;
  const limit = Number(flag('limit', 0)) || Infinity;
  const http = new Http({ headers: job.headers || {} });
  const t0 = Date.now();

  // ---- этап 1: список
  let page = store.state.page ?? job.startPage ?? 1;
  let pagesDone = 0;
  if (store.state.listDone) {
    console.log(`Список уже собран: ${store.rows.length} строк. Перехожу дальше.`);
  }

  while (!store.state.listDone && pagesDone < maxPages && store.rows.length < limit) {
    const target = job.request ? job.request({ page }) : { url: job.url({ page }) };
    let res;
    try {
      res = await http.get(target.url, target);
    } catch (e) {
      console.log(`\nОстановлено на странице ${page}: ${e.message}`);
      store.save({ page });
      break;
    }

    const ctx = { body: res.body, page, url: res.url };
    ctx.json = /^\s*[[{]/.test(res.body) ? safeJson(res.body) : null;
    if (!ctx.json) ctx.$ = cheerio.load(res.body);

    const { rows = [], hasMore } = job.parse(ctx) || {};
    let fresh = 0;
    for (const row of rows) {
      if (store.rows.length >= limit) break;
      if (store.addRow(row, job.key ? job.key(row) : JSON.stringify(row))) fresh++;
    }

    console.log(`страница ${String(page).padEnd(5)} +${String(fresh).padStart(4)} новых   всего ${store.rows.length}`);
    pagesDone++;

    const more = hasMore ?? rows.length > 0;
    if (!more || fresh === 0) { store.save({ listDone: true, page }); break; }
    page = job.nextPage ? job.nextPage(page) : page + 1;
    store.save({ page });
  }

  // ---- этап 2: карточки (если задан)
  if (job.detail && store.rows.length) {
    const todo = store.rows.filter((r) => !store.hasDetail(r.__key)).slice(0, limit);
    if (todo.length) console.log(`\nКарточки: ${todo.length} шт`);
    let i = 0;
    for (const row of todo) {
      i++;
      try {
        const res = await http.get(job.detail.url(row));
        const ctx = { body: res.body, row, url: res.url };
        ctx.json = /^\s*[[{]/.test(res.body) ? safeJson(res.body) : null;
        if (!ctx.json) ctx.$ = cheerio.load(res.body);
        store.addDetail(row.__key, job.detail.parse(ctx) || {});
      } catch (e) {
        if (e.blocked) { console.log(`\nОстановлено на карточке ${i}: ${e.message}`); break; }
        store.addDetail(row.__key, { __error: e.message.slice(0, 120) });
      }
      if (i % 25 === 0 || i === todo.length) console.log(`  карточки ${i}/${todo.length}`);
    }
  }

  const out = exportCsv(job.name || arg, store);
  const sec = ((Date.now() - t0) / 1000).toFixed(0);
  console.log(`\nИТОГ: ${out.n} строк, ${out.cols.length} колонок, ${http.count} запросов, ${sec} с`);
  console.log(`Файл: ${out.file}`);
  if (!store.state.listDone) console.log('Список собран не до конца — повторный запуск продолжит с этого места.');
}

function safeJson(s) { try { return JSON.parse(s); } catch { return null; } }

function exportCsv(name, store) {
  const rows = store.merged();
  const file = path.join('out', `${name}.csv`);
  const { cols, n } = writeCsv(file, rows, flag('sep', ';'));
  return { file, cols, n };
}

async function cmdCsv() {
  const store = new Store(arg);
  const out = exportCsv(arg, store);
  console.log(`${out.n} строк → ${out.file}`);
}

// --------------------------------------------------------------------------

const commands = { probe: cmdProbe, run: cmdRun, csv: cmdCsv, curl: cmdCurl };

if (!commands[cmd]) {
  console.log(`Команды:
  node run.js probe <адрес> [--curl secrets/сайт.curl]   посмотреть, где на странице данные
  node run.js run <задача> [--pages 2] [--limit 20]      прогон (--pages 2 — пробный)
  node run.js run <задача> --reset                       начать заново
  node run.js csv <задача>                               пересобрать CSV
  node run.js curl <файл>                                проверить строку cURL`);
  process.exit(1);
}

commands[cmd]().catch((e) => {
  console.error('\nОшибка: ' + e.message);
  process.exit(1);
});
