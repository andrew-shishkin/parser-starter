// ПРИМЕР С ПАГИНАЦИЕЙ И КАРТОЧКАМИ.
// Учебный сайт, специально созданный для тренировки парсеров: его можно
// гонять сколько угодно, никого не забанят. Нужен, чтобы проверить,
// что всё установилось и работает, до того как трогать настоящий сайт.
//
// Разметку подсказала команда:
//   node run.js probe https://books.toscrape.com/catalogue/page-1.html

const BASE = 'https://books.toscrape.com/catalogue/';

export default {
  name: 'demo',
  startPage: 1,

  url: ({ page }) => `${BASE}page-${page}.html`,

  parse({ $ }) {
    const rows = [];
    $('.product_pod').each((_, el) => {
      const $el = $(el);
      rows.push({
        название: $el.find('h3 a').attr('title') || '',
        цена: $el.find('.price_color').text().trim(),
        наличие: $el.find('.availability').text().trim(),
        ссылка: BASE + ($el.find('h3 a').attr('href') || '').replace('../', ''),
      });
    });
    // Кнопка "next" есть, пока есть следующая страница.
    return { rows, hasMore: $('.next a').length > 0 };
  },

  key: (row) => row.ссылка,

  // Необязательный второй этап: зайти в каждую карточку и забрать больше полей.
  detail: {
    url: (row) => row.ссылка,
    parse: ({ $ }) => ({
      описание: ($('#product_description').next('p').text() || '').slice(0, 300),
      наличие_штук: ($('.instock.availability').text().match(/\d+/) || [''])[0],
      рейтинг: ($('.star-rating').attr('class') || '').replace('star-rating', '').trim(),
    }),
  },
};
