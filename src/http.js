// Один запрос за раз, пауза между запросами, повторы при сбоях.
// Всё, что защищает от бана, живёт здесь, а не в файле задачи.

const DEFAULT_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Признаки того, что вместо страницы нам отдали защиту, а не данные.
const CHALLENGE = [
  [/servicepipe\.tech|js-challenge-loader/i, 'ServicePipe (JS-проверка)'],
  [/qrator|__qrator/i, 'Qrator'],
  [/ddos-guard|__ddg\d?_/i, 'DDoS-Guard'],
  [/cf-browser-verification|challenge-platform|cf_chl_/i, 'Cloudflare'],
  [/Incapsula|_Incapsula_Resource/i, 'Imperva Incapsula'],
  [/Checking your browser|Проверка браузера/i, 'проверка браузера'],
];

export function detectChallenge(body = '', status = 200) {
  if ([401, 403, 406, 429, 451].includes(status)) {
    const named = CHALLENGE.find(([re]) => re.test(body));
    return named ? named[1] : `HTTP ${status}`;
  }
  // Короткий ответ с признаками защиты — это заглушка, а не страница.
  if (body.length < 20000) {
    const hit = CHALLENGE.find(([re]) => re.test(body));
    if (hit) return hit[1];
  }
  return null;
}

export class Http {
  constructor({ delayMs, retries, userAgent, headers = {} } = {}) {
    this.delayMs = Number(delayMs ?? process.env.DELAY_MS ?? 1200);
    this.retries = Number(retries ?? process.env.RETRIES ?? 3);
    this.userAgent = userAgent || process.env.USER_AGENT || DEFAULT_UA;
    this.headers = headers;
    this.last = 0;
    this.count = 0;
  }

  async get(url, extra = {}) {
    // Пауза отсчитывается от конца прошлого запроса, а не от начала.
    const wait = this.delayMs - (Date.now() - this.last);
    if (wait > 0) await sleep(wait);

    const headers = {
      'user-agent': this.userAgent,
      // Строка один в один как у Chrome. Отсебятина здесь стоит дорого:
      // hh.ru, например, отвечает 406 на любой непохожий accept.
      accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8',
      'accept-language': 'ru-RU,ru;q=0.9,en;q=0.8',
      'upgrade-insecure-requests': '1',
      ...this.headers,
      ...(extra.headers || {}),
    };

    let lastErr = null;
    for (let attempt = 0; attempt <= this.retries; attempt++) {
      try {
        const res = await fetch(url, {
          method: extra.method || 'GET',
          headers,
          body: extra.body,
          redirect: 'follow',
          signal: AbortSignal.timeout(extra.timeoutMs || 45000),
        });
        const body = await res.text();
        this.last = Date.now();
        this.count++;

        // 429 и 403 — это просьба остановиться. Уважаем её, а не долбим дальше.
        if ([401, 403, 406, 429, 451].includes(res.status)) {
          const why = detectChallenge(body, res.status);
          const err = new Error(
            `Сайт ответил ${res.status}${why ? ' (' + why + ')' : ''}. Это отказ в доступе, а не ошибка кода.\n` +
            `Что делать: увеличьте DELAY_MS в .env, сделайте перерыв на час, ` +
            `или переходите на уровень 2 (свои куки через Copy as cURL) — см. AGENTS.md.`
          );
          err.blocked = true;
          err.status = res.status;
          throw err;
        }

        if (res.status >= 500 && attempt < this.retries) {
          await sleep(1500 * (attempt + 1));
          continue;
        }

        return { status: res.status, body, headers: res.headers, url: res.url };
      } catch (e) {
        if (e.blocked) throw e;
        lastErr = e;
        this.last = Date.now();
        if (attempt < this.retries) await sleep(1500 * (attempt + 1));
      }
    }
    throw lastErr;
  }
}
