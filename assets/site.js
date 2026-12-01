import { formatPhoneInput, phoneCaretPosition } from './phone-input.js';

const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
const header = document.querySelector('.header-shell');
const syncHeader = () => header?.classList.toggle('is-scrolled', window.scrollY > 24);
window.addEventListener('scroll', syncHeader, { passive: true });

const menuButton = document.querySelector('.menu-toggle');
const menu = document.querySelector('#mobile-menu');
const closeMenu = () => {
  menu.hidden = true;
  menuButton.setAttribute('aria-expanded', 'false');
  menuButton.setAttribute('aria-label', 'Открыть меню');
};
menuButton?.addEventListener('click', () => {
  const open = menuButton.getAttribute('aria-expanded') !== 'true';
  menu.hidden = !open;
  menuButton.setAttribute('aria-expanded', String(open));
  menuButton.setAttribute('aria-label', open ? 'Закрыть меню' : 'Открыть меню');
});
menu?.addEventListener('click', (event) => { if (event.target.closest('a')) closeMenu(); });
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && menu && !menu.hidden) { closeMenu(); menuButton.focus(); }
});
window.matchMedia('(min-width: 651px)').addEventListener('change', (event) => { if (event.matches && menu) closeMenu(); });

const counted = new WeakSet();
function count(element) {
  if (counted.has(element)) return;
  counted.add(element);
  const target = Number(element.dataset.count);
  const decimals = Number(element.dataset.decimals || 0);
  const format = (value) => value.toLocaleString('ru-RU', { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
  if (reducedMotion.matches) { element.textContent = format(target); return; }
  const start = performance.now();
  function frame(now) {
    const progress = reducedMotion.matches ? 1 : Math.min((now - start) / 900, 1);
    const value = target * (1 - (1 - progress) ** 3);
    element.textContent = format(decimals ? value : Math.round(value));
    if (progress < 1) requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
}
if ('IntersectionObserver' in window) {
  const observer = new IntersectionObserver((entries) => {
    entries.forEach((entry) => {
      if (!entry.isIntersecting) return;
      entry.target.classList.remove('is-waiting');
      entry.target.classList.add('is-visible');
      entry.target.querySelectorAll('[data-count]').forEach(count);
      if (entry.target.matches('[data-count]')) count(entry.target);
      observer.unobserve(entry.target);
    });
  }, { threshold: 0.1 });
  const targets = [...document.querySelectorAll('.reveal, [data-count]')].map((element) => ({ element, belowViewport: element.getBoundingClientRect().top > window.innerHeight }));
  targets.forEach(({ element, belowViewport }) => {
    if (!reducedMotion.matches && belowViewport) element.classList.add('is-waiting');
    observer.observe(element);
  });
  reducedMotion.addEventListener('change', (event) => {
    if (event.matches) document.querySelectorAll('.is-waiting').forEach((element) => element.classList.remove('is-waiting'));
  });
}

const form = document.querySelector('#request-form');
if (form) {
  const panel = form.closest('.form-panel');
  const status = document.querySelector('#form-status');
  const submitButton = form.querySelector('[type=submit]');
  const buttonLabel = submitButton.querySelector('span');
  const fields = ['name', 'phone', 'description'];
  let submitting = false;
  submitButton.disabled = false;
  const normalizedName = (value) => value.normalize('NFC').trim().replace(/ +/g, ' ');
  const normalizedPhone = (value) => {
    if (!/^\+?[\d ()-]+$/.test(value.trim())) return null;
    let digits = value.replace(/\D/g, '');
    if (digits.length === 10 && digits.startsWith('9') && !value.trim().startsWith('+')) digits = `7${digits}`;
    if (!/^[78][1-9]\d{9}$/.test(digits) || /^(\d)\1{9}$/.test(digits.slice(1))) return null;
    return `+7${digits.slice(1)}`;
  };
  const validation = (field) => {
    const value = form.elements[field].value;
    if (field === 'name') {
      const name = normalizedName(value);
      if (name.length < 2 || name.length > 80 || !/^[\p{Script=Latin}\p{Script=Cyrillic}]+(?:[ '’-][\p{Script=Latin}\p{Script=Cyrillic}]+)*$/u.test(name)) return 'Введите имя: от 2 до 80 букв.';
    }
    if (field === 'phone' && !normalizedPhone(value)) return 'Введите полный номер: +7 (999) 123-45-67.';
    if (field === 'description' && value.trim().length > 1500) return 'Описание должно быть не длиннее 1500 символов.';
    return '';
  };
  const showError = (field, message = '') => {
    const input = form.elements[field];
    input.setAttribute('aria-invalid', String(Boolean(message)));
    input.closest('.form-field').classList.toggle('is-invalid', Boolean(message));
    document.querySelector(`#${field}-error`).textContent = message;
  };
  const phone = form.elements.phone;
  const applyPhoneMask = (raw = phone.value, caret = phone.selectionStart) => {
    if (/^\s*\+(?![78])/.test(raw)) {
      phone.value = '+7 ';
      phone.setSelectionRange(3, 3);
      showError('phone', 'Введите российский номер с кодом +7.');
      return;
    }
    const digits = raw.replace(/\D/g, '');
    const beforeCaret = raw.slice(0, caret).replace(/\D/g, '').length;
    const addedPrefix = digits && !/^[78]/.test(digits) ? 1 : 0;
    phone.value = formatPhoneInput(raw);
    const position = phoneCaretPosition(phone.value, beforeCaret + addedPrefix);
    phone.setSelectionRange(position, position);
  };
  phone.addEventListener('beforeinput', (event) => {
    if (event.inputType === 'insertText' && event.data && !/^\d+$/.test(event.data)) {
      event.preventDefault();
      return;
    }
    if (!['deleteContentBackward', 'deleteContentForward'].includes(event.inputType) || phone.selectionStart !== phone.selectionEnd) return;
    const backward = event.inputType === 'deleteContentBackward';
    let position = phone.selectionStart - (backward ? 1 : 0);
    while (position >= 3 && position < phone.value.length && /\D/.test(phone.value[position])) position += backward ? -1 : 1;
    event.preventDefault();
    if (position < 3 || position >= phone.value.length) return;
    applyPhoneMask(phone.value.slice(0, position) + phone.value.slice(position + 1), position);
    showError('phone');
    status.textContent = '';
  });
  phone.addEventListener('paste', (event) => {
    const value = event.clipboardData?.getData('text').trim();
    if (!value) return;
    const digits = value.replace(/\D/g, '');
    if (!/^\+?[\d ()-]+$/.test(value) || digits.length > 11 || /^\+(?![78])/.test(value)) {
      event.preventDefault();
      showError('phone', 'Вставьте номер в формате +7 (999) 123-45-67.');
      return;
    }
    if (digits.length >= 10 || value.startsWith('+')) {
      event.preventDefault();
      showError('phone');
      status.textContent = '';
      applyPhoneMask(value, value.length);
    }
  });
  fields.forEach((field) => {
    const input = form.elements[field];
    input.addEventListener('input', () => {
      showError(field);
      status.textContent = '';
      if (field === 'phone') applyPhoneMask();
    });
    input.addEventListener('blur', () => {
      if (submitting) return;
      if (field === 'name') input.value = normalizedName(input.value);
      if (field === 'phone' && input.value.replace(/\D/g, '') === '7') input.value = '';
      const message = validation(field);
      showError(field, message);
      if (field === 'phone' && !message) input.value = formatPhoneInput(normalizedPhone(input.value));
    });
  });
  const setPending = (pending) => {
    submitting = pending;
    submitButton.disabled = pending;
    fields.forEach((field) => { form.elements[field].disabled = pending; });
    buttonLabel.textContent = pending ? 'Отправляем…' : 'Отправить заявку';
    if (pending) form.setAttribute('aria-busy', 'true');
    else form.removeAttribute('aria-busy');
  };
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (submitting) return;
    status.textContent = '';
    const invalid = fields.filter((field) => {
      const message = validation(field);
      showError(field, message);
      return Boolean(message);
    });
    if (invalid.length) { form.elements[invalid[0]].focus(); return; }
    const payload = { name: normalizedName(form.elements.name.value), phone: normalizedPhone(form.elements.phone.value), description: form.elements.description.value.trim() };
    let focusField;
    setPending(true);
    try {
      const response = await fetch(form.dataset.endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload), signal: AbortSignal.timeout(15000) });
      const result = await response.json().catch(() => null);
      if (response.ok && result?.ok === true) {
        form.reset();
        form.hidden = true;
        panel.classList.add('is-success');
        status.textContent = 'Заявка отправлена';
      } else if (response.status === 400 && result?.fieldErrors) {
        fields.forEach((field) => { if (result.fieldErrors[field]) { showError(field, result.fieldErrors[field]); focusField ||= field; } });
        if (!focusField) status.textContent = 'Проверьте данные заявки.';
      } else {
        status.textContent = response.status === 429 ? 'Слишком много попыток. Попробуйте позже.' : 'Не удалось подтвердить отправку. Попробуйте ещё раз.';
      }
    } catch {
      status.textContent = 'Не удалось подтвердить отправку. Проверьте соединение и попробуйте ещё раз.';
    } finally {
      setPending(false);
      if (focusField) form.elements[focusField].focus();
      else status.focus();
    }
  });
}

const lightbox = document.querySelector('#lightbox');
if (lightbox) {
  const groups = JSON.parse(document.querySelector('#gallery-data').textContent);
  let photos = [];
  let activeGroup;
  const mobileGallery = window.matchMedia('(max-width: 650px)');
  const visiblePhotos = (group) => groups[group].filter((photo) => !photo.mobileOnly || mobileGallery.matches);
  const image = document.querySelector('#lightbox-image');
  const caption = document.querySelector('#lightbox-caption');
  const counter = document.querySelector('#lightbox-counter');
  let index = 0;
  let opener;
  const show = (next) => {
    index = (next + photos.length) % photos.length;
    const photo = photos[index];
    image.src = photo.src;
    image.alt = photo.alt;
    image.width = photo.width;
    image.height = photo.height;
    caption.textContent = photo.caption;
    counter.textContent = `${index + 1} / ${photos.length}`;
  };
  document.querySelectorAll('[data-photo-group]').forEach((button) => {
    button.addEventListener('click', () => {
      opener = button;
      activeGroup = button.dataset.photoGroup;
      const selectedPhoto = groups[activeGroup][Number(button.dataset.photo)];
      photos = visiblePhotos(activeGroup);
      lightbox.querySelector('.lightbox-prev').hidden = photos.length < 2;
      lightbox.querySelector('.lightbox-next').hidden = photos.length < 2;
      lightbox.setAttribute('aria-label', button.dataset.photoGroup === 'works' ? 'Фотографии работ' : 'Фотографии к отзыву');
      show(Math.max(0, photos.indexOf(selectedPhoto)));
      lightbox.showModal();
      document.body.classList.add('lightbox-open');
      lightbox.querySelector('.lightbox-close').focus();
    });
  });
  mobileGallery.addEventListener('change', () => {
    if (!lightbox.open || activeGroup !== 'works') return;
    const selectedPhoto = photos[index];
    photos = visiblePhotos(activeGroup);
    show(Math.max(0, photos.indexOf(selectedPhoto)));
  });
  lightbox.querySelector('.lightbox-close').addEventListener('click', () => lightbox.close());
  lightbox.querySelector('.lightbox-prev').addEventListener('click', () => show(index - 1));
  lightbox.querySelector('.lightbox-next').addEventListener('click', () => show(index + 1));
  lightbox.addEventListener('click', (event) => { if (event.target === lightbox) lightbox.close(); });
  lightbox.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowLeft') { event.preventDefault(); show(index - 1); }
    if (event.key === 'ArrowRight') { event.preventDefault(); show(index + 1); }
  });
  lightbox.addEventListener('close', () => {
    document.body.classList.remove('lightbox-open');
    opener?.focus();
  });
}

// Animate the disclosure height while retaining native details without JavaScript.
document.querySelectorAll('.faq-list details').forEach((details) => {
  if (!details.animate) return;
  const summary = details.querySelector('summary');
  let expanded = details.open;
  let animation;
  const finish = () => {
    details.open = expanded;
    details.style.height = '';
    details.style.overflow = '';
    animation?.cancel();
    animation = null;
  };
  summary.addEventListener('click', (event) => {
    event.preventDefault();
    expanded = animation ? !expanded : !details.open;
    const start = details.getBoundingClientRect().height;
    animation?.cancel();
    animation = null;
    if (reducedMotion.matches) { finish(); return; }
    details.open = true;
    details.style.height = 'auto';
    const style = getComputedStyle(details);
    const end = expanded ? details.getBoundingClientRect().height : summary.getBoundingClientRect().height
      + parseFloat(style.paddingTop) + parseFloat(style.paddingBottom)
      + parseFloat(style.borderTopWidth) + parseFloat(style.borderBottomWidth);
    details.style.height = `${start}px`;
    details.style.overflow = 'hidden';
    animation = details.animate({ height: [`${start}px`, `${end}px`] }, { duration: 220, easing: 'cubic-bezier(.2,.7,.2,1)' });
    const current = animation;
    current.onfinish = () => { if (animation === current) finish(); };
  });
  reducedMotion.addEventListener('change', (event) => { if (event.matches && animation) finish(); });
});
