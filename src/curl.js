// Разбирает строку, полученную в браузере через "Copy as cURL".
// В ней лежат адрес, заголовки и куки живой сессии пользователя —
// то есть всё, что нужно, чтобы ходить на сайт от его имени.
// Понимает и вариант bash (Mac), и вариант cmd (Windows).

function tokenize(input) {
  // Склеиваем перенос строки: \ в bash и ^ в cmd.
  const s = input
    .replace(/\\\r?\n/g, ' ')
    .replace(/\^\r?\n/g, ' ')
    .replace(/\r?\n/g, ' ');

  const out = [];
  let i = 0;
  while (i < s.length) {
    while (i < s.length && /\s/.test(s[i])) i++;
    if (i >= s.length) break;

    const q = s[i];
    if (q === "'" || q === '"') {
      i++;
      let buf = '';
      while (i < s.length) {
        const c = s[i];
        if (c === '\\' && q === '"' && i + 1 < s.length) { buf += s[i + 1]; i += 2; continue; }
        // В cmd-варианте кавычка внутри значения удваивается.
        if (c === q && s[i + 1] === q) { buf += q; i += 2; continue; }
        if (c === q) { i++; break; }
        buf += c;
        i++;
      }
      out.push(buf);
    } else {
      let buf = '';
      while (i < s.length && !/\s/.test(s[i])) { buf += s[i]; i++; }
      out.push(buf.replace(/\^/g, ''));
    }
  }
  return out;
}

export function parseCurl(input) {
  const t = tokenize(String(input).trim());
  if (!t.length || !/curl/i.test(t[0])) {
    throw new Error('Это не похоже на строку из "Copy as cURL" — она должна начинаться со слова curl.');
  }

  const req = { url: null, method: null, headers: {}, body: undefined };

  for (let i = 1; i < t.length; i++) {
    const a = t[i];
    if (a === '-H' || a === '--header') {
      const raw = t[++i] || '';
      const p = raw.indexOf(':');
      if (p > 0) req.headers[raw.slice(0, p).trim().toLowerCase()] = raw.slice(p + 1).trim();
    } else if (a === '-b' || a === '--cookie') {
      req.headers.cookie = t[++i] || '';
    } else if (a === '-X' || a === '--request') {
      req.method = (t[++i] || 'GET').toUpperCase();
    } else if (a === '--data-raw' || a === '--data' || a === '-d' || a === '--data-binary' || a === '--data-urlencode') {
      req.body = t[++i];
      if (!req.method) req.method = 'POST';
    } else if (a === '--compressed' || a === '--location' || a === '-L' || a === '-s' || a === '--silent' || a === '-i' || a === '-k' || a === '--insecure') {
      // ничего не значат для нас
    } else if (a.startsWith('-')) {
      // неизвестный флаг: если у него есть значение, пропускаем и его
      if (t[i + 1] && !t[i + 1].startsWith('-') && !/^https?:/i.test(t[i + 1])) i++;
    } else if (/^https?:\/\//i.test(a) && !req.url) {
      req.url = a;
    }
  }

  if (!req.url) throw new Error('В строке cURL не нашёлся адрес (он должен начинаться с http).');
  req.method = req.method || 'GET';

  // Эти заголовки касаются транспорта, а не сайта: они только мешают.
  for (const drop of ['content-length', 'host', 'connection', 'accept-encoding', ':authority', ':method', ':path', ':scheme']) {
    delete req.headers[drop];
  }
  return req;
}

export function hasSession(req) {
  return Boolean(req.headers?.cookie || req.headers?.authorization);
}
