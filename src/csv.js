import fs from 'node:fs';

// BOM в начале файла нужен, чтобы Excel не превратил русский текст в кракозябры.
export function writeCsv(file, rows, sep = ';') {
  if (!rows.length) { fs.writeFileSync(file, '﻿'); return { cols: [], n: 0 }; }

  const cols = [];
  for (const r of rows) for (const k of Object.keys(r)) if (!cols.includes(k)) cols.push(k);

  const cell = (v) => {
    if (v == null) return '';
    let s = typeof v === 'object' ? JSON.stringify(v) : String(v);
    s = s.replace(/\r?\n/g, ' ').trim();
    return /["();\t]|^\s|\s$/.test(s) || s.includes(sep) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };

  const lines = [cols.join(sep), ...rows.map((r) => cols.map((c) => cell(r[c])).join(sep))];
  fs.writeFileSync(file, '﻿' + lines.join('\n') + '\n');
  return { cols, n: rows.length };
}
