// Хранилище прогона. Данные пишутся построчно сразу же, поэтому падение
// на 7000-й строке не стоит ничего: следующий запуск продолжит с неё же.

import fs from 'node:fs';
import path from 'node:path';

export class Store {
  constructor(name) {
    this.dir = path.join('out', name);
    fs.mkdirSync(this.dir, { recursive: true });
    this.rowsFile = path.join(this.dir, 'rows.jsonl');
    this.detailFile = path.join(this.dir, 'details.jsonl');
    this.stateFile = path.join(this.dir, 'state.json');
    this.seen = new Set();
    this.rows = [];
    this.details = new Map();
    this.#load();
  }

  #readJsonl(file, onEach) {
    if (!fs.existsSync(file)) return;
    for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      try { onEach(JSON.parse(line)); } catch { /* оборванная строка после падения */ }
    }
  }

  #load() {
    this.#readJsonl(this.rowsFile, (r) => {
      if (r.__key != null) this.seen.add(r.__key);
      this.rows.push(r);
    });
    this.#readJsonl(this.detailFile, (d) => this.details.set(d.__key, d));
    this.state = fs.existsSync(this.stateFile)
      ? JSON.parse(fs.readFileSync(this.stateFile, 'utf8'))
      : { page: null, listDone: false };
  }

  has(key) { return this.seen.has(key); }

  addRow(row, key) {
    if (key != null && this.seen.has(key)) return false;
    const rec = { ...row, __key: key };
    fs.appendFileSync(this.rowsFile, JSON.stringify(rec) + '\n');
    if (key != null) this.seen.add(key);
    this.rows.push(rec);
    return true;
  }

  addDetail(key, patch) {
    const rec = { ...patch, __key: key };
    fs.appendFileSync(this.detailFile, JSON.stringify(rec) + '\n');
    this.details.set(key, rec);
  }

  hasDetail(key) { return this.details.has(key); }

  save(patch) {
    this.state = { ...this.state, ...patch };
    fs.writeFileSync(this.stateFile, JSON.stringify(this.state, null, 2));
  }

  merged() {
    return this.rows.map((r) => {
      const d = this.details.get(r.__key);
      const out = d ? { ...r, ...d } : { ...r };
      delete out.__key;
      return out;
    });
  }

  reset() { fs.rmSync(this.dir, { recursive: true, force: true }); }
}
