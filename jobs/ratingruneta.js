// ПРИМЕР ЗАДАЧИ. Рейтинг Рунета: весь список лежит в JSON внутри HTML,
// пагинации нет — всё приезжает одной страницей.
// Путь до данных подсказала команда: node run.js probe https://ratingruneta.ru/web/

import { extractJsonBlobs } from '../src/probe.js';

export default {
  name: 'ratingruneta',

  url: () => 'https://ratingruneta.ru/web/',

  parse({ body }) {
    const blob = extractJsonBlobs(body).find((b) => b.source.includes('__INITIAL_STATE__'));
    if (!blob) return { rows: [], hasMore: false };

    const tables = blob.data?.rating_page_new?.page?.rating?.rating_tables || [];
    const rows = [];
    for (const t of tables) {
      for (const r of t.rows || []) {
        rows.push({
          место: r.place,
          агентство: r.name,
          сайт: r.link,
          балл: r.score,
          проектов: r.projects,
          клиентов_hr: r.hr_clients_count,
          средний_срок: r.clients_average_working_time,
          сегмент: r.segment_name,
          руководитель: r.CEO || '',
          страница: r.link_partners_rating ? 'https://ratingruneta.ru' + r.link_partners_rating : '',
        });
      }
    }
    return { rows, hasMore: false };
  },

  key: (row) => row.сайт || row.агентство,
};
