import { readFile, writeFile, mkdir, cp, rm } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseEnv } from 'node:util';
import assert from 'node:assert/strict';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const escape = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
const lines = (value) => escape(value).replace(/\n/g, '<br>');
const reviewCount = (count) => `${count} ${({ one: 'отзыв', few: 'отзыва', many: 'отзывов', other: 'отзыва' })[new Intl.PluralRules('ru').select(count)]}`;
const icon = (name, size = 20) => {
  const paths = {
    arrow: '<path d="M4 12h16m-6-6 6 6-6 6"/>', diagonal: '<path d="M6 18 18 6M6 6h12v12"/>',
    phone: '<path d="m7 3 3 5-3 3a15 15 0 0 0 6 6l3-3 5 3c0 3-2 5-5 4C9 19 5 15 3 8 2 5 4 3 7 3Z"/>',
    plus: '<path d="M12 5v14M5 12h14"/>', mark: '<path d="M7 3v18m5-18v18m5-18v18M3 9h18M3 15h18"/>',
    location: '<path d="M19 10c0 5-7 11-7 11S5 15 5 10a7 7 0 0 1 14 0Z"/><circle cx="12" cy="10" r="2"/>',
    image: '<rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="8" cy="8" r="1.5"/><path d="m3 17 5-5 4 4 4-6 5 7"/>',
    check: '<path d="m5 12 4 4L19 6"/>', cut: '<path d="M6 3v5m12-5v5M6 16v5m12-5v5M3 12h18M8 8h8M8 16h8"/>',
    break: '<path d="M6 3h12v6l-4 3 3 3-3 6H6v-8l4-3-4-3ZM18 15l3 2m-2-7 3-1"/>',
    rods: '<path d="M5 3v6l3 5v7m4-18v18m7-18v6l-3 5v7M4 17h16"/>'
  };
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name]}</svg>`;
};

export async function build({ outDir = resolve(root, 'dist'), env: overrides = {} } = {}) {
  const data = JSON.parse(await readFile(resolve(root, 'data/content.json'), 'utf8'));
  let local = {};
  try { local = parseEnv(await readFile(resolve(root, '.env'), 'utf8')); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  const env = { ...local, ...process.env, ...overrides };
  const rawUrl = env.SITE_URL || data.meta.siteUrl;
  let siteUrl = null;
  if (rawUrl) {
    const url = new URL(rawUrl);
    assert(['http:', 'https:'].includes(url.protocol) && !url.search && !url.hash && !url.username && !url.password, 'SITE_URL: нужен полный URL сайта без параметров');
    siteUrl = `${url.href.replace(/\/+$/, '')}/`;
  }
  assert(data.meta.title.length <= 60 && data.meta.description.length <= 160, 'SEO-тексты слишком длинные');
  assert(new URL(data.source.listingUrl).hostname === 'www.avito.ru', 'Нужна ссылка на объявление Авито');
  assert(data.rating.count === data.reviews.length, 'Количество отзывов не совпадает с источником');
  for (const review of data.reviews) {
    assert(review.author && review.text && review.rating >= 1 && review.rating <= 5 && review.source === 'user-screenshot', 'Некорректный отзыв');
    assert(!review.datePublished || /^\d{4}-\d{2}-\d{2}$/.test(review.datePublished), 'Неверная дата отзыва');
  }
  const business = data.business;
  const page = data.page;
  const staticHosting = env.STATIC_HOSTING === 'true';
  if (staticHosting) data.steps[0].description = 'Напишите на Авито. Расскажите об объекте и пришлите фотографии свай.';
  const telegramEnabled = Boolean(env.TELEGRAM_BOT_TOKEN?.trim() && env.TELEGRAM_CHAT_ID?.trim());
  const showPhone = Boolean(!staticHosting && business.showPhone && business.phone);
  if (showPhone) assert(/^\+?[\d\s()-]{7,32}$/.test(business.phone), 'Некорректный телефон исполнителя');
  const avito = (className = '', label = 'Мы на Авито') => `<a class="button button-avito ${className}" href="${escape(data.source.listingUrl)}" target="_blank" rel="noopener noreferrer" aria-label="${escape(label)}"><span class="avito-pin" aria-hidden="true"><img src="assets/images/avito-mark.webp" alt="" width="32" height="32"></span><span>${label}</span></a>`;
  const call = () => showPhone ? `<a class="button button-primary" href="tel:${escape(business.phone.replace(/[^+\d]/g, ''))}">${icon('phone')}<span>Позвонить</span></a>` : '';
  const callIcon = () => showPhone ? `<a class="channel-icon channel-phone" href="tel:${escape(business.phone.replace(/[^+\d]/g, ''))}" aria-label="Позвонить">${icon('phone', 22)}</a>` : '';
  const maxIcon = () => `<span class="channel-icon channel-max" role="img" aria-label="MAX"><img src="assets/images/max-mark.webp" alt="" width="96" height="96" loading="lazy" decoding="async"></span>`;
  const channels = () => `<div class="contact-channels">${callIcon()}${maxIcon()}${avito()}</div>`;
  const inquiry = () => staticHosting
    ? `<a class="button button-request" href="${escape(data.source.listingUrl)}" target="_blank" rel="noopener noreferrer">Написать на Авито</a>`
    : '<a class="button button-request" href="#zayavka">Оставить заявку</a>';
  const sectionHead = (number, label, title, lead = '') => `<div class="section-heading reveal"><p class="section-kicker"><span>${number} /</span> ${label}</p><div class="section-heading-row"><h2>${lines(title)}</h2>${lead ? `<p>${escape(lead)}</p>` : ''}</div></div>`;
  const reviewLink = business.profileUrl || data.source.listingUrl;
  const graph = [
    { '@type': 'LocalBusiness', '@id': '#master', name: `${business.name} — ${page.brandCaption}`, url: siteUrl || data.source.listingUrl, areaServed: [{ '@type': 'City', name: business.city }, { '@type': 'AdministrativeArea', name: 'Нижегородская область' }], ...(showPhone ? { telephone: business.phone } : {}), ...(business.address ? { address: business.address } : {}), ...(business.profileUrl ? { sameAs: [business.profileUrl] } : {}), aggregateRating: { '@type': 'AggregateRating', ratingValue: data.rating.value, reviewCount: data.rating.count, bestRating: data.rating.best, worstRating: 1 }, review: data.reviews.map((review) => ({ '@type': 'Review', author: { '@type': 'Person', name: review.author }, reviewRating: { '@type': 'Rating', ratingValue: review.rating, bestRating: 5, worstRating: 1 }, reviewBody: review.text, ...(review.datePublished ? { datePublished: review.datePublished } : {}), url: reviewLink })) },
    { '@type': 'Service', '@id': '#service', name: data.source.listingTitle, serviceType: page.schemaServiceType, provider: { '@id': '#master' }, areaServed: { '@type': 'City', name: business.city }, description: data.hero.lead },
    { '@type': 'FAQPage', mainEntity: data.faq.map((item) => ({ '@type': 'Question', name: item.question, acceptedAnswer: { '@type': 'Answer', text: item.answer } })) }
  ];
  const schema = JSON.stringify({ '@context': 'https://schema.org', '@graph': graph }).replace(/</g, '\\u003c');
  const validatePhoto = (photo) => {
    const validPath = (path) => /^assets\/(?:img|images)\/[\w/-]+\.webp$/.test(path) && !path.includes('..');
    assert(validPath(photo.src) && Number.isInteger(photo.width) && Number.isInteger(photo.height) && photo.width > 0 && photo.height > 0 && photo.alt && photo.caption, 'Фото: нужен локальный WebP, размеры, alt и подпись');
    for (const variant of photo.variants || []) assert(validPath(variant.src) && Number.isInteger(variant.width) && variant.width > 0, 'Некорректный адаптивный вариант фото');
  };
  data.gallery.forEach(validatePhoto);
  if (data.hero.photo) validatePhoto(data.hero.photo);
  const photoGroups = {};
  if (data.gallery.length) photoGroups.works = data.gallery;
  data.reviews.forEach((review, index) => {
    if (!review.photos?.length) return;
    review.photos.forEach((photo) => {
      validatePhoto(photo);
      assert(/^assets\/img\/reviews\/[\w-]+\.webp$/.test(photo.thumbnail), 'Нужна локальная миниатюра отзыва');
    });
    photoGroups[`review-${index}`] = review.photos;
  });
  const firstLightboxPhoto = Object.values(photoGroups)[0]?.[0];
  const photoAttrs = (photo, sizes) => `src="${escape(photo.src)}"${photo.variants?.length ? ` srcset="${photo.variants.map((v) => `${escape(v.src)} ${v.width}w`).join(', ')}" sizes="${sizes}"` : ''} width="${photo.width}" height="${photo.height}"`;
  const heroPhoto = data.hero.photo || data.gallery.find((photo) => photo.hero) || data.gallery[0];
  const mobileHero = heroPhoto?.mobile;
  if (mobileHero) validatePhoto({ ...mobileHero, alt: heroPhoto.alt, caption: heroPhoto.caption });
  const preloadPhoto = (photo, media = '') => `<link rel="preload" as="image" href="${escape(photo.src)}"${photo.variants?.length ? ` imagesrcset="${photo.variants.map((v) => `${escape(v.src)} ${v.width}w`).join(', ')}" imagesizes="100vw"` : ''}${media ? ` media="${media}"` : ''} fetchpriority="high">`;
  const gallery = data.gallery.length ? `<div class="gallery">${data.gallery.map((photo, i) => `<figure class="gallery-tile${photo.mobileOnly ? ' gallery-mobile-only' : ''} reveal"><button type="button" class="gallery-open" data-photo-group="works" data-photo="${i}" aria-label="Увеличить: ${escape(photo.alt)}"><img ${photoAttrs(photo, i % 4 === 0 || i % 4 === 3 ? '(max-width: 650px) calc(100vw - 40px), 65vw' : '(max-width: 650px) calc((100vw - 53px) / 2), 32vw')} alt="${escape(photo.alt)}" loading="lazy" decoding="async"><span class="gallery-zoom" aria-hidden="true">${icon('plus')}</span></button><figcaption><span>${String(i + 1).padStart(2, '0')} / ${escape(photo.caption)}</span>${icon('diagonal')}</figcaption></figure>`).join('')}</div>` : `<div class="gallery gallery-placeholders">${['Общий вид объекта', 'Оголовки после обработки', 'Выпуски арматуры', 'Готовый участок'].map((caption, i) => `<figure class="gallery-tile reveal"><div class="photo-placeholder"><span class="placeholder-index">0${i + 1}</span><div>${icon('image', 28)}<span>Место для фотографии</span></div></div><figcaption><span>${caption}</span><span class="placeholder-label">Фото ожидается</span></figcaption></figure>`).join('')}</div><p class="gallery-note">${escape(page.galleryEmpty.description)}</p>`;
  const featuredReview = data.reviews.find((review) => review.author === 'Вадим');
  const reviewPhotos = (review) => !review.photos?.length ? '' : `<div class="review-photos" aria-label="Фотографии к отзыву ${escape(review.author)}">${review.photos.map((photo, index) => `<button class="review-photo" type="button" data-photo-group="review-${data.reviews.indexOf(review)}" data-photo="${index}" aria-label="Фото ${index + 1} из ${review.photos.length} к отзыву ${escape(review.author)}"><img src="${escape(photo.thumbnail)}" width="${photo.thumbnailWidth || photo.width}" height="${photo.thumbnailHeight || photo.height}" alt="${escape(photo.alt)}" loading="lazy" decoding="async"></button>`).join('')}</div>`;
  const reviewHtml = (review, featured = false) => `<article class="review ${featured ? 'review-featured' : ''} reveal"><div class="review-top"><span class="stars" role="img" aria-label="Оценка ${review.rating} из 5">${'★'.repeat(review.rating)}</span><span class="quote-mark" aria-hidden="true">“</span></div>${featured ? '<p class="featured-fact">42 сваи. <span>Менее 4 часов.</span></p>' : ''}<blockquote><p>${escape(review.text)}</p></blockquote>${review.kind === 'purchase' ? `<p class="review-purchase-label">Покупка: ${escape(review.service)}</p>` : ''}${reviewPhotos(review)}<div class="review-bottom"><span class="review-avatar" aria-hidden="true">${escape(review.author[0].toUpperCase())}</span><div><h3>${escape(review.author)}</h3>${review.datePublished ? `<time datetime="${review.datePublished}">${escape(review.dateLabel)}</time>` : `<span>${escape(review.dateLabel)}</span>`}</div><span class="review-platform">Авито${review.isExcerpt ? ' · фрагмент' : ''}</span></div></article>`;
  const previewReviews = ['Александра', 'Игорь шишкин', 'Игорь'].map((author) => data.reviews.find((review) => review.author === author && review.photos?.length)).filter(Boolean);
  const otherReviews = [...previewReviews, ...data.reviews.filter((review) => review !== featuredReview && !previewReviews.includes(review))];
  const requestPanel = staticHosting
    ? `<div class="static-contact"><p>Напишите Артёму на Авито: укажите количество и сечение свай, адрес объекта и нужную дату. Он ответит лично и уточнит стоимость.</p>${avito('static-contact-button', 'Написать на Авито')}</div>`
    : `<form id="request-form" action="/api/request" method="post" data-endpoint="/api/request" novalidate><div class="form-field"><label class="sr-only" for="name">Ваше имя</label><input id="name" name="name" autocomplete="name" placeholder="Как к вам обращаться" minlength="2" maxlength="80" aria-describedby="name-error" required><span id="name-error" class="field-error" aria-live="polite"></span></div><div class="form-field"><label class="sr-only" for="phone">Телефон</label><input id="phone" name="phone" type="tel" inputmode="tel" autocomplete="tel" placeholder="+7 (999) 123-45-67" minlength="18" maxlength="18" aria-describedby="phone-error" required><span id="phone-error" class="field-error" aria-live="polite"></span></div><div class="form-field"><label class="sr-only" for="description">Что нужно сделать — необязательно</label><textarea id="description" name="description" rows="3" maxlength="1500" aria-describedby="description-error" placeholder="Что нужно сделать? Количество свай, адрес и ваша задача"></textarea><span id="description-error" class="field-error" aria-live="polite"></span></div><button type="submit" class="button button-primary" disabled><span>Отправить заявку</span> ${icon('diagonal')}</button><noscript><p>${escape(page.contact.noscript)}</p></noscript></form>
        <p id="form-status" class="form-status" role="status" tabindex="-1"></p>`;
  const html = `<!doctype html>
<html lang="ru">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="theme-color" content="#0e0f10">
  <title>${escape(data.meta.title)}</title>
  <meta name="description" content="${escape(data.meta.description)}">
  ${siteUrl ? `<link rel="canonical" href="${escape(siteUrl)}">` : '<meta name="robots" content="noindex, nofollow">'}
  <meta property="og:type" content="website"><meta property="og:locale" content="ru_RU">
  <meta property="og:title" content="${escape(data.meta.title)}"><meta property="og:description" content="${escape(data.meta.description)}">
  ${siteUrl ? `<meta property="og:url" content="${escape(siteUrl)}"><meta property="og:image" content="${escape(`${siteUrl}assets/images/social.webp`)}"><meta property="og:image:width" content="1200"><meta property="og:image:height" content="630"><meta property="og:image:alt" content="${escape(page.socialImageAlt)}">` : ''}
  ${heroPhoto ? preloadPhoto(heroPhoto, mobileHero ? '(min-width: 651px)' : '') : ''}
  ${mobileHero ? preloadPhoto(mobileHero, '(max-width: 650px)') : ''}
  <link rel="icon" href="assets/logo/favicon.svg" type="image/svg+xml">
  <link rel="preload" href="assets/fonts/onest-cyrillic.woff2" as="font" type="font/woff2" crossorigin>
  <link rel="stylesheet" href="assets/site.css">
  <script type="module" src="assets/site.js"></script><script type="application/ld+json">${schema}</script>
</head>
<body>
  <a class="skip-link" href="#osnovnoe">К содержанию</a>
  <div class="header-shell"><header class="site-header wrap">
    <a class="brand" href="#nachalo"><span class="brand-mark"><img src="assets/logo/pile-mark.svg" alt="" width="64" height="64"></span><span>${escape(business.name)}<span class="brand-caption">${escape(page.brandCaption)}</span></span></a>
    <nav aria-label="Основная навигация"><a href="#uslugi">Услуги</a><a href="#raboty">Работы</a><a href="#otzyvy">Отзывы <span>${data.rating.count}</span></a><a href="#voprosy">Вопросы</a></nav>
    <div class="header-contacts"><a class="header-location" href="#kontakty">${icon('location', 18)}<span>Нижний Новгород</span></a>${channels()}</div>
    <button class="menu-toggle" type="button" aria-label="Открыть меню" aria-expanded="false" aria-controls="mobile-menu"><span></span><span></span></button>
  </header><nav id="mobile-menu" class="mobile-menu" aria-label="Мобильная навигация" hidden><a href="#uslugi">Услуги и цены</a><a href="#raboty">Примеры работ</a><a href="#otzyvy">Отзывы</a><a href="#voprosy">Вопросы</a><a href="#kontakty">Обсудить объект ${icon('diagonal')}</a></nav></div>
  <main id="osnovnoe">
    <section id="nachalo" class="hero ${heroPhoto ? 'hero-with-photo' : ''}" aria-labelledby="hero-title">
      ${heroPhoto ? `<picture>${mobileHero ? `<source media="(max-width: 650px)" srcset="${escape(mobileHero.src)}" width="${mobileHero.width}" height="${mobileHero.height}">` : ''}<img class="hero-background" ${photoAttrs(heroPhoto, '100vw')} alt="${escape(heroPhoto.alt)}" fetchpriority="high" decoding="async"></picture>` : ''}
      <div class="hero-grain" aria-hidden="true"></div><div class="wrap hero-layout">
        <div class="hero-copy"><p class="eyebrow"><span></span> ${escape(page.performerLabel)} · ${escape(business.name)}</p>
          <h1 id="hero-title">${escape(data.hero.title).replace(' и ', ' и<br>').replace(/ свай$/, ' <span>свай</span>')}</h1>
          <p class="hero-city">В Нижнем Новгороде и области</p><p class="hero-lead">${escape(data.hero.lead)}</p>
          <div class="hero-actions">${call()}${inquiry()}</div>
          <a class="hero-rating" href="#otzyvy"><span class="rating-stars" aria-hidden="true">★★★★★</span><strong>${data.rating.value.toLocaleString('ru-RU', { minimumFractionDigits: 1 })}</strong><span>${reviewCount(data.rating.count)} на Авито</span>${icon('diagonal', 16)}</a>
        </div>
        <div class="hero-aside">${heroPhoto ? '' : `<div class="hero-photo-placeholder">${icon('image', 28)}<p>Здесь будет<br>фотография работ</p><a href="${escape(data.source.listingUrl)}" target="_blank" rel="noopener noreferrer">Посмотреть на Авито ${icon('diagonal', 16)}</a><span class="placeholder-corner corner-tl"></span><span class="placeholder-corner corner-br"></span></div>`}</div>
      </div>
      <div class="hero-bottom wrap"><span>Срезка / Срубка / Распушовка</span><a href="#uslugi">Ближе к делу <span>↓</span></a></div>
    </section>
    <section class="trust wrap" aria-label="Рейтинг и отзывы заказчиков">
      <div class="trust-item reveal"><strong><span data-count="5" data-decimals="1">5,0</span><span class="trust-star">★</span></strong><span>Рейтинг на Авито</span></div>
      <div class="trust-item reveal"><strong data-count="${data.rating.count}">${data.rating.count}</strong><span>Отзывы о профиле</span></div>
      <div class="trust-item trust-performance reveal"><strong class="trust-work-heading">Оперативная и качественная работа</strong><span>42 сваи за 4 часа — реальный результат</span></div>
    </section>
    <section id="uslugi" class="section wrap">
      ${sectionHead('01', 'Услуги', page.sections.services.heading, page.sections.services.lead)}
      <div class="service-list">${data.services.map((service, i) => `<article class="service-card reveal"><div class="service-card-top"><span class="service-icon"><img src="${escape(service.icon)}" alt="" width="46" height="46" loading="lazy" decoding="async"></span><span class="service-count">0${i + 1}</span></div><h3>${escape(service.name)}</h3><p>${escape(service.description)}</p><div class="service-illustration"><img src="${escape(service.illustration.src)}" width="${service.illustration.width}" height="${service.illustration.height}" alt="${escape(service.illustration.alt)}" loading="lazy" decoding="async"></div><div class="service-card-bottom"><span>Обсудить задачу</span><a class="round-link" href="#kontakty" aria-label="Обсудить: ${escape(service.name)}">${icon('diagonal')}</a></div></article>`).join('')}</div>
    </section>
    <section id="raboty" class="section works-section"><div class="wrap">
      ${sectionHead('02', 'Примеры работ', page.sections.works.heading, data.gallery.length ? page.sections.works.lead : 'Фотографии работ — в объявлении исполнителя. Здесь появятся оригиналы с объектов.')}
      ${gallery}<div class="section-bottom-link"><a class="text-link" href="${escape(data.source.listingUrl)}" target="_blank" rel="noopener noreferrer">Все фотографии на Авито ${icon('diagonal')}</a><span>Работа со сваями · Нижний Новгород</span></div>
    </div></section>
    <section id="poryadok-rabot" class="section wrap">
      ${sectionHead('03', 'Как работаем', page.sections.process.heading, page.sections.process.lead)}
      <ol class="steps">${data.steps.map((step, i) => `<li class="reveal"><div class="step-track"><span class="step-number">0${i + 1}</span><span class="step-line"></span>${i < 3 ? icon('arrow', 16) : icon('check', 16)}</div><h3>${escape(step.title)}</h3><p>${escape(step.description)}</p></li>`).join('')}</ol>
    </section>
    <section id="otzyvy" class="section reviews-section"><div class="wrap">
      ${sectionHead('04', 'Отзывы', page.sections.reviews.heading)}
      <div class="reviews-summary reveal"><div><strong>5,0</strong><div><span class="rating-stars" aria-hidden="true">★★★★★</span><p>${reviewCount(data.rating.count)} на Авито</p></div></div><div class="review-tags">${['Аккуратная работа', 'Уборка после работы', 'Пунктуальность'].map((tag) => `<span>${icon('check', 16)}${tag}</span>`).join('')}</div></div>
      <div id="featured-review">${reviewHtml(featuredReview, true)}</div><div class="reviews-grid">${otherReviews.slice(0, 3).map((review) => reviewHtml(review)).join('')}</div>
      <details class="more-reviews"><summary>Ещё ${reviewCount(otherReviews.length - 3)} ${icon('plus')}</summary><div class="reviews-grid">${otherReviews.slice(3).map((review) => reviewHtml(review)).join('')}</div></details>
      <div class="reviews-source">${page.reviewsSource ? `<p>${escape(page.reviewsSource)}</p>` : ''}<a class="text-link" href="${escape(reviewLink)}" target="_blank" rel="noopener noreferrer">Все отзывы на Авито ${icon('diagonal')}</a></div>
    </div></section>
    <section id="voprosy" class="section wrap faq-layout"><div class="faq-heading">${sectionHead('05', 'Вопросы и ответы', page.sections.faq.heading)}<p>Остались вопросы?<br>Обсудим вашу задачу лично.</p>${channels()}</div><div class="faq-list">${data.faq.map((item, i) => `<details${i === 0 ? ' open' : ''}><summary>${escape(item.question)}<span>${icon('plus')}</span></summary><p>${escape(item.answer)}</p></details>`).join('')}</div></section>
    <section id="kontakty" class="section contact-section"><div class="wrap contact-layout">
      <div class="contact-copy reveal"><p class="section-kicker"><span>06 /</span> Начнём с вашей задачи</p><h2>${lines(data.contact.heading)}</h2><p>${escape(data.contact.description)}</p><div class="contact-actions">${channels()}</div><div class="contact-details">${showPhone ? `<a class="contact-phone" href="tel:${escape(business.phone.replace(/[^+\d]/g, ''))}">${escape(business.phone)}</a>` : ''}<p>${icon('location')}<span>${escape(business.area)}</span></p><p class="contact-signature">${escape(business.name)} <span>/ Частный исполнитель</span></p></div></div>
      <div id="zayavka" class="form-panel reveal"><div class="form-topline"><span class="location-dot"></span> На связи лично</div><h3>${escape(page.contact.formHeading)}</h3><p>${escape(staticHosting ? 'Напишите на Авито и коротко опишите задачу.' : page.contact.formLead)}</p>
        ${requestPanel}
      </div></div></section>
  </main>
  <footer class="site-footer"><div class="wrap footer-top"><a class="brand" href="#nachalo"><span class="brand-mark"><img src="assets/logo/pile-mark-mono.svg" alt="" width="64" height="64" loading="lazy" decoding="async"></span><span>${escape(business.name)}<span class="brand-caption">${escape(page.brandCaption)}</span></span></a><p class="footer-tagline">Точная отметка. <span>Надёжная основа.</span></p><a class="text-link" href="#nachalo">Наверх ↑</a></div><div class="wrap footer-bottom"><span>© ${new Date().getFullYear()} ${escape(business.name)} · Работа со сваями</span><span>Нижний Новгород и область</span><a class="developer-credit" href="https://webprizma.ru/" target="_blank" rel="noopener noreferrer">Сайт разработан <span>webprizma.ru</span></a></div></footer>
  <div class="mobile-actions" aria-label="Быстрая связь">${call()}${inquiry()}</div>
  ${firstLightboxPhoto ? `<dialog id="lightbox" class="lightbox" aria-label="Просмотр фотографий"><div class="lightbox-toolbar"><span id="lightbox-counter" aria-live="polite"></span><button type="button" class="lightbox-close" aria-label="Закрыть фотографию">×</button></div><button type="button" class="lightbox-prev" aria-label="Предыдущее фото">←</button><figure><img id="lightbox-image" loading="lazy" decoding="async" src="${escape(firstLightboxPhoto.src)}" width="${firstLightboxPhoto.width}" height="${firstLightboxPhoto.height}" alt=""><figcaption id="lightbox-caption"></figcaption></figure><button type="button" class="lightbox-next" aria-label="Следующее фото">→</button></dialog><script id="gallery-data" type="application/json">${JSON.stringify(photoGroups).replace(/</g, '\\u003c')}</script>` : ''}
</body>
</html>`;
  await rm(outDir, { recursive: true, force: true });
  await mkdir(outDir, { recursive: true });
  await cp(resolve(root, 'assets'), resolve(outDir, 'assets'), { recursive: true, filter: (src) => !src.includes('source-photos') });
  await writeFile(resolve(outDir, 'index.html'), html);
  await writeFile(resolve(outDir, 'robots.txt'), siteUrl ? `User-agent: *\nAllow: /\nSitemap: ${siteUrl}sitemap.xml\n` : 'User-agent: *\nDisallow: /\n');
  await writeFile(resolve(outDir, 'sitemap.xml'), `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${siteUrl ? `<url><loc>${escape(siteUrl)}</loc></url>` : ''}</urlset>\n`);
  return { outDir, siteUrl, telegramEnabled, data };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const result = await build();
  console.log(`Сайт собран: ${result.outDir}${result.siteUrl ? '' : '\nSITE_URL не задан: индексация отключена до настройки домена.'}`);
}
