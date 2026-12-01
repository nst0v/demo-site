export function formatPhoneInput(value) {
  const digits = value.replace(/\D/g, '');
  if (!digits) return '';
  const number = /^[78]/.test(digits) ? digits.slice(1, 11) : digits.slice(0, 10);
  let result = '+7 ';
  if (number.length) result += `(${number.slice(0, 3)}`;
  if (number.length >= 3) result += ') ';
  if (number.length > 3) result += number.slice(3, 6);
  if (number.length >= 6) result += '-';
  if (number.length > 6) result += number.slice(6, 8);
  if (number.length >= 8) result += '-';
  if (number.length > 8) result += number.slice(8, 10);
  return result;
}

export function phoneCaretPosition(value, digitsBeforeCaret) {
  let position = 0;
  let digits = 0;
  while (position < value.length && digits < digitsBeforeCaret) {
    if (/\d/.test(value[position])) digits++;
    position++;
  }
  while (position < value.length && /\D/.test(value[position])) position++;
  return position;
}
