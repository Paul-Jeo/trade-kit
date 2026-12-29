// Common to the browser and the account API. Passwords are never trimmed.
export const MIN_PASSWORD_LENGTH = 8;
export const MAX_PASSWORD_LENGTH = 200;
export const MAX_ACCOUNT_LENGTH = 80;
export const PHONE_HINT = '大陆 11 位，国际号码加 + 和国家码';

export function normalizePhone(raw: string) {
  return raw.replace(/[\s-]+/g, '');
}

export function isValidPhone(raw: string) {
  return /^(?:1[3-9]\d{9}|\+[1-9]\d{6,14})$/.test(normalizePhone(raw));
}

export function passwordError(value: string) {
  if (value.length < MIN_PASSWORD_LENGTH) return `密码至少 ${MIN_PASSWORD_LENGTH} 位`;
  if (value.length > MAX_PASSWORD_LENGTH) return `密码最多 ${MAX_PASSWORD_LENGTH} 位`;
  return '';
}

export function accountNameError(value: string, login = false) {
  if (!value.trim()) return login ? '请填写手机号或成员名称' : '请填写成员名称';
  if (value.length > MAX_ACCOUNT_LENGTH) return `最多 ${MAX_ACCOUNT_LENGTH} 个字`;
  if (value.includes('\0')) return '请检查名称中的特殊字符';
  return '';
}
