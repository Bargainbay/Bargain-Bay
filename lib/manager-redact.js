// A sign-in code read out on a phone call is a way into an account, and a caller
// number can be faked. Every tool answer is cleaned before the Manager sees it.
const SIGN_IN = /(security|verification|verify|sign[- ]?in|log[- ]?in|one[- ]?time|authentication) (code|passcode|link)|\b(otp|passcode|2fa)\b|your code is|enter (this|the) code|reset (your )?password|password reset/i;
const CODE = /(?<![\w$.,-])(?:\d{3}[ -]\d{3}|\d{4,8})(?![\w-]|[.,]\d)/g;
const clean = (s) => (SIGN_IN.test(s)
  ? s.replace(/(https?:\/\/|www\.)\S+/gi, '[link hidden]').replace(CODE, (n) => (/^20\d\d$/.test(n) ? n : '[code hidden]'))
  : s);

export function hideCodes(value) {
  if (typeof value === 'string') return clean(value);
  if (Array.isArray(value)) return value.map(hideCodes);
  if (value && Object.getPrototypeOf(value) === Object.prototype) return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, hideCodes(v)]));
  return value;
}
