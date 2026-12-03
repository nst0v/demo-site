import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, readdir, stat, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { build } from './build.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const temporary = await mkdtemp(join(tmpdir(), 'pile-service-check-'));
const noSecrets = { SITE_URL: '', TELEGRAM_BOT_TOKEN: '', TELEGRAM_CHAT_ID: '' };
const parseSchema = (html) => JSON.parse(html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)[1]);
const businessSchema = (html) => parseSchema(html)['@graph'].find((item) => item['@type'] === 'LocalBusiness');
const parsePhotoGroups = (html) => {
  const json = html.match(/<script id="gallery-data" type="application\/json">([\s\S]*?)<\/script>/)?.[1];
  return json ? JSON.parse(json) : {};
};

async function checkPage(result) {
  const html = await readFile(join(result.outDir, 'index.html'), 'utf8');
  assert.equal((html.match(/<h1\b/g) || []).length, 1, 'Нужен один H1');
  assert.equal((html.match(/<main\b/g) || []).length, 1, 'Нужен один main');
  assert(html.includes('lang="ru"'), 'Язык страницы — русский');
  assert(html.includes('<title>') && html.includes('name="description"'), 'Нужны SEO-заголовок и описание');
  assert(html.includes('property="og:title"') && html.includes('property="og:description"'));
  const publicContent = `${html}\n${html.replace(/<[^>]*>/g, ' ')}`.replace(/&(?:nbsp|#160|#x0*a0|#8239|#x202f);/gi, ' ');
  assert(!/(?:^|[^\d])(?:500|20\s*000)\s*(?:₽|руб)/iu.test(publicContent), 'Старые цены 500 ₽ и 20 000 ₽ не должны появляться на странице или в метаданных');
  assert(!/минимальн[а-яё]*\s+(?:сумм[а-яё]*\s+)?заказ[а-яё]*/iu.test(publicContent), 'Условие минимального заказа не должно появляться на странице или в метаданных');
  const graph = parseSchema(html)['@graph'];
  const business = businessSchema(html);
  const faq = graph.find((item) => item['@type'] === 'FAQPage');
  assert(graph.some((item) => item['@type'] === 'Service'));
  assert.equal(business.review.length, result.data.reviews.length);
  assert.equal(business.aggregateRating.reviewCount, result.data.rating.count);
  result.data.reviews.forEach((review, index) => {
    assert.equal(business.review[index].reviewBody, review.text, 'Текст отзыва должен совпадать с источником');
    assert.equal(business.review[index].datePublished, review.datePublished || undefined, 'Год отзыва нельзя выдумывать');
  });
  assert.equal(faq.mainEntity.length, result.data.faq.length);
  result.data.faq.forEach((item, index) => assert.equal(faq.mainEntity[index].acceptedAnswer.text, item.answer));
  assert(/class="faq-list"><details open>/.test(html), 'Первый ответ FAQ должен быть открыт');
  if (!result.siteUrl) {
    assert(html.includes('noindex, nofollow'));
    assert(!html.includes('rel="canonical"'), 'Без домена нельзя выдумывать canonical');
    assert.equal(await readFile(join(result.outDir, 'robots.txt'), 'utf8'), 'User-agent: *\nDisallow: /\n');
    assert(!(await readFile(join(result.outDir, 'sitemap.xml'), 'utf8')).includes('<loc>'));
  }
  if (!result.data.business.showPhone || !result.data.business.phone) {
    assert(!html.includes('href="tel:') && !html.includes('>Позвонить<'), 'Без включённого телефона нельзя показывать звонок');
    assert(!('telephone' in business), 'Скрытый телефон не должен попадать в JSON-LD');
  }
  assert(!html.includes('mailto:') && !html.includes('data-recipient='), 'Заявки больше не отправляются через mailto');
  const requestForm = html.match(/<form id="request-form"[^>]*>[\s\S]*?<\/form>/)?.[0];
  assert(requestForm && requestForm.includes('action="/api/request"') && requestForm.includes('method="post"'), 'Форма должна отправлять заявку обработчику через POST');
  assert(requestForm.includes('data-endpoint="/api/request"') && requestForm.includes('novalidate'));
  assert(!html.includes('data-telegram=') && !html.includes('id="request-draft"') && !html.includes('id="copy-request"') && !html.includes('class="form-note"'), 'Сценарий копирования и технические пояснения больше не должны выводиться');
  const fieldLabels = [...requestForm.matchAll(/<label\b[^>]*>[\s\S]*?<\/label>/g)].map((match) => match[0]);
  assert.equal(fieldLabels.length, 3, 'У каждого поля должно сохраниться доступное название');
  assert(fieldLabels.every((label) => label.includes('class="sr-only"')), 'Названия полей должны быть скрыты визуально');
  for (const field of ['name', 'phone', 'description']) {
    const input = requestForm.match(new RegExp(`<(?:input|textarea)\\b[^>]*\\bid="${field}"[^>]*>`))?.[0];
    assert(input && /placeholder="[^"]+"/.test(input), `У поля ${field} нужен плейсхолдер`);
    assert(input.includes(`aria-describedby="${field}-error"`) && requestForm.includes(`id="${field}-error" class="field-error" aria-live="polite"`), `Ошибки поля ${field} должны быть связаны с полем и доступны для озвучивания`);
    assert(fieldLabels.some((label) => label.includes(`for="${field}"`)), `Скрытое название должно относиться к полю ${field}`);
  }
  assert(/<input[^>]+id="phone"[^>]+type="tel"[^>]+inputmode="tel"[^>]+placeholder="\+7 \(999\) 123-45-67"/.test(requestForm), 'Телефон должен показывать полный образец номера и открывать цифровую клавиатуру');
  assert(/<input[^>]+id="phone"[^>]+minlength="18"[^>]+maxlength="18"/.test(requestForm), 'Полный номер ограничен длиной маски');
  assert(html.includes('<script type="module" src="assets/site.js"></script>'));
  assert(!html.includes('accent-period'), 'В заголовке не должно быть декоративной точки');
  assert(/class="header-location"[^>]*><svg/.test(html), 'У города должен быть значок карты');
  assert(requestForm.includes('<span>Отправить заявку</span>'));
  assert(html.includes('id="form-status" class="form-status" role="status" tabindex="-1"'), 'Результат отправки должен быть доступен клавиатуре и экранному диктору');
  const developerCredit = html.match(/<a class="developer-credit"[^>]*>[\s\S]*?<\/a>/)?.[0];
  assert(developerCredit?.includes('href="https://webprizma.ru/"') && developerCredit.includes('Сайт разработан') && developerCredit.includes('target="_blank"') && /rel="[^"]*noopener/.test(developerCredit), 'В подвале должна быть безопасная ссылка на разработчика');
  const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map((match) => match[1]);
  assert.equal(new Set(ids).size, ids.length, 'ID должны быть уникальны');
  for (const match of html.matchAll(/href="#([^"]+)"/g)) assert(ids.includes(match[1]), `Не найден якорь ${match[1]}`);
  for (const match of html.matchAll(/(?:src|href)="(assets\/[^"#]+)"/g)) {
    assert((await stat(join(result.outDir, match[1]))).isFile(), `Не найден ресурс ${match[1]}`);
  }
  for (const match of html.matchAll(/<img\b[^>]+>/g)) {
    assert(/\balt="/.test(match[0]) && /\bwidth="\d+"/.test(match[0]) && /\bheight="\d+"/.test(match[0]), 'Нужны alt и размеры изображений');
  }
  const expectedGroups = result.data.gallery.length ? { works: result.data.gallery } : {};
  result.data.reviews.forEach((review, index) => {
    if (review.photos?.length) expectedGroups[`review-${index}`] = review.photos;
  });
  const groups = parsePhotoGroups(html);
  assert.deepEqual(groups, expectedGroups, 'Фотографии разных отзывов и галереи должны оставаться отдельными группами');
  const thumbnailButtons = [...html.matchAll(/<button class="review-photo"[^>]+>/g)];
  assert.equal(thumbnailButtons.length, result.data.reviews.reduce((sum, review) => sum + (review.photos?.length || 0), 0));
  for (const [group, photos] of Object.entries(groups)) {
    if (group !== 'works') {
      assert.equal(thumbnailButtons.filter(([button]) => button.includes(`data-photo-group="${group}"`)).length, photos.length, 'Каждому отзыву нужны только собственные миниатюры');
    }
    for (const photo of photos) {
      for (const resource of [photo.src, photo.thumbnail, ...(photo.variants || []).map((variant) => variant.src)].filter(Boolean)) {
        assert((await stat(join(result.outDir, resource))).isFile(), `Не найдено фото ${resource}`);
      }
    }
  }
  if (Object.keys(groups).length) {
    assert(html.includes('<dialog id="lightbox"'));
    assert(/<img id="lightbox-image"[^>]+loading="lazy"/.test(html), 'Скрытый просмотрщик не должен сразу загружать оригинал');
  } else {
    assert(!html.includes('<dialog id="lightbox"'));
  }
  return html;
}

try {
  const preview = await build({ outDir: join(temporary, 'preview'), env: noSecrets });
  const previewHtml = await checkPage(preview);
  assert.equal(preview.telegramEnabled, false, 'Без токена и чата нужен локальный сценарий заявки');
  const firstReviewRow = previewHtml.split('<div class="reviews-grid">')[1].split('<details class="more-reviews">')[0];
  const previewCards = [...firstReviewRow.matchAll(/<article\b[\s\S]*?<\/article>/g)].map(([card]) => card);
  assert.equal(previewCards.length, 3, 'В первом ряду три отзыва');
  assert(previewCards.every((card) => card.includes('class="review-photos"')), 'Все три отзыва первого ряда должны быть с фотографиями');
  assert(previewCards[1].includes('<h3>Игорь шишкин</h3>'), 'Средний отзыв с фотографиями сохраняется на месте');

  const reviews = preview.data.reviews;
  const reviewCards = [...previewHtml.matchAll(/<article class="review(?:\s[^"]*)?"[^>]*>([\s\S]*?)<\/article>/g)].map((match) => match[1]);
  const purchases = reviews.filter((review) => review.kind === 'purchase');
  assert.equal(reviews.length, 23, 'Все 23 отзыва со скриншотов должны быть перенесены');
  assert.equal(new Set(reviews.map((review) => JSON.stringify([review.author, review.dateLabel, review.text]))).size, 23, 'Разные отзывы нельзя объединять по одному имени');
  assert.equal(reviewCards.length, 23, 'Каждому отзыву нужна одна карточка');
  assert.equal(new Set(reviewCards).size, 23, 'Карточки отзывов не должны дублироваться');
  assert.equal(reviews.length - purchases.length, 12, 'Исходные 12 отзывов относятся к работе со сваями');
  assert.equal(purchases.length, 11, 'Остальные 11 отзывов относятся к покупке товаров');
  assert(reviews.filter((review) => review.kind !== 'purchase').every((review) => /свай/i.test(review.service)), 'Отзывы о работе должны относиться к сваям');
  assert(purchases.every((review) => !/свай/i.test(review.service)), 'Отзывы о товарах нельзя выдавать за отзывы о свайных работах');
  const purchaseLabels = [...previewHtml.matchAll(/<p class="review-purchase-label">Покупка: ([^<]+)<\/p>/g)].map((match) => match[1]);
  assert.deepEqual(purchaseLabels, purchases.map((review) => review.service), 'У каждого отзыва о покупке должен быть указан его товар');
  for (const date of ['7 октября 2024', '30 июня 2024']) {
    assert(reviewCards.some((card) => card.includes('<h3>Александр</h3>') && card.includes(date)), `Нужен отдельный отзыв Александра от ${date}`);
  }
  assert.equal(reviews.find((review) => review.author === 'МАСТЕР').datePublished, null, 'Год отзыва МАСТЕРА на скриншоте не указан');
  assert(previewHtml.includes('data-count="23">23</strong>') && !previewHtml.includes('data-count="12"'), 'Счётчик должен показывать 23 отзыва о профиле');
  assert(previewHtml.includes('Отзывы <span>23</span>'), 'Число отзывов в меню должно быть обновлено');
  assert.equal((previewHtml.match(/23 отзыва на Авито/g) || []).length, 2, 'Hero и сводка должны показывать правильное количество и склонение');
  assert(!reviewCards.some((card) => /<h3>Арт[её]м<\/h3>/.test(card)), 'Ответы исполнителя не должны становиться отзывами');
  assert.equal(preview.data.business.phone, '+9 (999) 999-99-99', 'До замены используется временный номер из девяток');
  assert.equal(preview.data.business.showPhone, true, 'Кнопки звонка должны быть включены для временного номера');
  const phoneLinks = [...previewHtml.matchAll(/href="tel:([^"]+)"/g)].map((match) => match[1]);
  assert(phoneLinks.length >= 3 && phoneLinks.every((phone) => phone === '+99999999999'), 'Все кнопки звонка должны вести на временный номер');
  assert.equal(preview.data.hero.photo.src, 'assets/img/00-oblozhka.webp', 'Для первого экрана используется обложка 00');
  assert(previewHtml.match(/<img class="hero-background"[^>]+>/)?.[0].includes('src="assets/img/00-oblozhka.webp"'));
  assert.equal(preview.data.gallery.length, 7, 'Всего семь фотографий, включая мобильную');
  assert.equal(preview.data.gallery.filter((photo) => !photo.mobileOnly).length, 6, 'На компьютере показаны шесть фотографий');
  assert(preview.data.gallery[6].src.includes('07-metallicheskie-ogolovki') && preview.data.gallery[6].mobileOnly, 'Седьмая фотография предназначена только для мобильных');
  assert(previewHtml.includes('gallery-mobile-only'), 'Мобильное фото должно иметь отдельный класс');
  assert(previewHtml.includes('id="zayavka" class="form-panel'), 'Кнопка заявки должна вести прямо к форме');
  const heroActions = previewHtml.match(/<div class="hero-actions">([\s\S]*?)<\/div>/)?.[1];
  const mobileActions = previewHtml.match(/<div class="mobile-actions"[^>]*>([\s\S]*?)<\/div>/)?.[1];
  for (const actions of [heroActions, mobileActions]) {
    assert(actions && actions.includes('href="#zayavka"') && actions.includes('Оставить заявку'));
    assert(actions.indexOf('href="tel:') < actions.indexOf('href="#zayavka"'), 'Телефон должен стоять слева от заявки');
    assert(!actions.includes('button-avito'), 'В паре основных кнопок Авито заменено на заявку');
  }
  const serviceCards = [...previewHtml.matchAll(/<article class="service-card[^"]*">([\s\S]*?)<\/article>/g)].map((match) => match[1]);
  const serviceArtwork = { srezka: 'cut', srubka: 'break', raspushovka: 'rebar' };
  assert.equal(serviceCards.length, 3, 'Нужны три карточки услуг');
  assert.equal((previewHtml.match(/class="service-icon"/g) || []).length, 3, 'Каждой услуге нужна компактная иконка');
  assert.equal((previewHtml.match(/class="service-illustration"/g) || []).length, 3, 'Каждой услуге нужна крупная иллюстрация');
  preview.data.services.forEach((service, index) => {
    const artwork = serviceArtwork[service.id];
    assert(artwork, `Неизвестная услуга ${service.id}`);
    assert.equal(service.icon, `assets/icons/${artwork}.svg`, 'Иконка должна соответствовать услуге');
    assert.equal(service.illustration.src, `assets/illustrations/${artwork}.svg`, 'Иллюстрация должна соответствовать услуге');
    assert.deepEqual([service.illustration.width, service.illustration.height], [232, 194]);
    assert(service.illustration.alt && serviceCards[index].includes(`<h3>${service.name}</h3>`));
    assert(serviceCards[index].includes(`src="${service.icon}"`) && serviceCards[index].includes(`src="${service.illustration.src}"`), 'В карточке должны выводиться оба изображения своей услуги');
  });
  const header = previewHtml.match(/<header\b[^>]*>[\s\S]*?<\/header>/)?.[0];
  const footer = previewHtml.match(/<footer\b[^>]*>[\s\S]*?<\/footer>/)?.[0];
  assert(header?.includes('src="assets/logo/pile-mark.svg"'), 'В шапке нужен цветной логотип');
  assert(footer?.includes('src="assets/logo/pile-mark-mono.svg"'), 'В подвале нужен монохромный логотип');
  assert(previewHtml.includes('<link rel="icon" href="assets/logo/favicon.svg" type="image/svg+xml">'), 'Favicon должен использовать новый знак свай');
  assert.equal((previewHtml.match(/class="review-photos"/g) || []).length, 5, 'Фотографии принадлежат пяти отзывам');
  assert.equal((previewHtml.match(/class="review-photo"/g) || []).length, 7, 'В отзывах семь фотоприложений');
  const photoReviewAuthors = preview.data.reviews.filter((review) => review.photos?.length).map((review) => review.author);
  assert.deepEqual(photoReviewAuthors, ['Игорь шишкин', 'Александра', 'Игорь', 'частник', 'Николай']);

  // Изменяем только временную копию: реальные контакты и галерея остаются нетронутыми.
  const fixtureRoot = join(temporary, 'fixture');
  await mkdir(join(fixtureRoot, 'scripts'), { recursive: true });
  await mkdir(join(fixtureRoot, 'data'));
  await cp(join(root, 'scripts/build.mjs'), join(fixtureRoot, 'scripts/build.mjs'));
  await cp(join(root, 'assets'), join(fixtureRoot, 'assets'), { recursive: true });
  await mkdir(join(fixtureRoot, 'assets/source-photos'), { recursive: true });
  await writeFile(join(fixtureRoot, 'assets/source-photos/private-original.txt'), 'Не публиковать оригиналы');
  const fixture = structuredClone(preview.data);
  const saveFixture = () => writeFile(join(fixtureRoot, 'data/content.json'), JSON.stringify(fixture));
  const { build: fixtureBuild } = await import(pathToFileURL(join(fixtureRoot, 'scripts/build.mjs')).href);
  const runFixture = (directory, env = {}) => fixtureBuild({ outDir: join(temporary, directory), env: { ...noSecrets, ...env } });

  const productionUrl = 'https://example.invalid/piles/';
  const token = 'check-only-secret-token-do-not-publish';
  const chatId = 'check-only-private-chat-do-not-publish';
  fixture.business.phone = '+7 (985) 234-56-78';
  fixture.business.showPhone = false;
  fixture.reviews[2].response = 'CHECK_PRIVATE_SELLER_RESPONSE_NOT_FOR_PUBLICATION';
  await saveFixture();
  const production = await runFixture('production', { SITE_URL: productionUrl, TELEGRAM_BOT_TOKEN: token, TELEGRAM_CHAT_ID: chatId });
  const productionHtml = await checkPage(production);
  assert.equal(production.telegramEnabled, true);
  assert(productionHtml.includes(`<link rel="canonical" href="${productionUrl}">`));
  assert(!productionHtml.includes('noindex'));
  assert(!productionHtml.includes(fixture.business.phone), 'Телефон должен оставаться скрытым при showPhone=false');
  assert(!productionHtml.includes(fixture.reviews[2].response), 'Ответы исполнителя не должны попадать в отзывы или JSON-LD');
  assert(productionHtml.includes(`${productionUrl}assets/images/social.webp`));
  assert((await readFile(join(production.outDir, 'robots.txt'), 'utf8')).includes(`Sitemap: ${productionUrl}sitemap.xml`));
  assert((await readFile(join(production.outDir, 'sitemap.xml'), 'utf8')).includes(`<loc>${productionUrl}</loc>`));
  await assert.rejects(() => stat(join(production.outDir, 'assets/source-photos')), { code: 'ENOENT' });
  for (const entry of await readdir(production.outDir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const bytes = await readFile(join(entry.parentPath, entry.name));
    assert(!bytes.includes(Buffer.from(token)) && !bytes.includes(Buffer.from(chatId)), `Секрет попал в ${entry.name}`);
    assert(!['.env', 'content.json', 'request.mjs'].includes(entry.name), 'Серверные настройки не должны попадать в dist');
  }

  fixture.business.showPhone = true;
  fixture.business.phone = null;
  await saveFixture();
  await checkPage(await runFixture('missing-phone'));

  fixture.business.phone = '+7 (999) 123-45-67';
  fixture.hero.photo = null;
  // Иконка используется только как доступный тестовый WebP во временном проекте.
  fixture.gallery = [{ src: 'assets/images/avito-mark.webp', width: 64, height: 64, alt: 'Тестовое изображение', caption: 'Только тестовая фикстура', hero: true, variants: [{ src: 'assets/images/avito-mark.webp', width: 64 }] }];
  await saveFixture();
  const photos = await runFixture('photos');
  const photoHtml = await checkPage(photos);
  assert(photoHtml.includes('href="tel:+79991234567"'));
  assert.equal(businessSchema(photoHtml).telephone, fixture.business.phone);
  const hero = photoHtml.match(/<img class="hero-background"[^>]+>/)?.[0];
  assert(hero && hero.includes('fetchpriority="high"') && !hero.includes('loading="lazy"'), 'Главное фото должно загружаться приоритетно');
  assert(hero.includes('srcset="assets/images/avito-mark.webp 64w"') && hero.includes('sizes="100vw"'), 'Главному фото нужны адаптивные размеры');
  assert(/class="gallery-open"[\s\S]*?<img[^>]+srcset="[^"]+"[^>]+sizes="[^"]+"[^>]+loading="lazy"/.test(photoHtml), 'Фото галереи должны быть адаптивными и ленивыми');
  assert(photoHtml.includes('<dialog id="lightbox"'));
  assert.deepEqual(parsePhotoGroups(photoHtml).works, fixture.gallery);

  await cp(join(root, 'scripts/build-pages.mjs'), join(fixtureRoot, 'scripts/build-pages.mjs'));
  await promisify(execFile)(process.execPath, [join(fixtureRoot, 'scripts/build-pages.mjs')], { cwd: fixtureRoot, env: { ...process.env, ...noSecrets }, timeout: 15000 });
  const pagesUrl = 'https://nst0v.github.io/demo-site/';
  const pagesHtml = await checkPage({ ...photos, outDir: fixtureRoot, siteUrl: pagesUrl });
  assert(pagesHtml.includes(`<link rel="canonical" href="${pagesUrl}">`));
  for (const className of ['hero-actions', 'mobile-actions']) {
    const actions = pagesHtml.match(new RegExp(`<div class="${className}"[^>]*>([\\s\\S]*?)<\\/div>`))?.[1];
    assert(actions?.includes('href="tel:+79991234567"') && actions.includes('Позвонить'), 'Pages должен сохранять кнопки звонка');
    assert(actions.includes('href="#zayavka"') && actions.includes('Оставить заявку'), 'Pages должен сохранять переход к форме заявки');
  }

  const galleryFixture = fixture.gallery;
  fixture.gallery = [];
  await saveFixture();
  const reviewOnlyHtml = await checkPage(await runFixture('review-only'));
  assert(reviewOnlyHtml.includes('<dialog id="lightbox"'), 'Просмотр фотографий отзывов должен работать без общей галереи');
  assert(!('works' in parsePhotoGroups(reviewOnlyHtml)));
  assert.equal(Object.keys(parsePhotoGroups(reviewOnlyHtml)).length, 5);
  fixture.reviews.forEach((review) => { delete review.photos; });
  await saveFixture();
  await checkPage(await runFixture('no-photos'));

  await assert.rejects(() => runFixture('invalid-url', { SITE_URL: 'javascript:alert(1)' }));
  fixture.gallery = galleryFixture;
  fixture.gallery[0].src = 'assets/img/../secret.webp';
  await saveFixture();
  await assert.rejects(() => runFixture('invalid-photo'));
  console.log('Проверено: HTML/SEO, отзывы и даты, FAQ/schema, canonical/robots/sitemap, скрытие телефона, Telegram без утечки секретов, адаптивная галерея и приоритет hero, исключение оригиналов.');
} finally {
  await rm(temporary, { recursive: true, force: true });
}
