// The Manager's automatic jobs: what each one is, when it may run, and the words
// it uses. NO imports, so the tests and the tools read the same list.
//
// OFF BY DEFAULT is anything that sends to a CUSTOMER. Everything else is for
// the owner or the office and says nothing unless something is wrong.

export const SETTING_KEY = 'manager_auto';

// hours: Toronto, [from, to). A customer is never messaged outside 08:00-21:00.
import { JOBS_BRAINMONEY } from './manager-brain-money';
import { JOBS_CO } from './manager-brain-company';
import { JOBS_MN } from './manager-next-money';
import { JOBS_CU } from './manager-next-customer';
import { JOBS_TM } from './manager-next-team';
import { JOBS_ST } from './manager-next-stock';
import { JOBS_TR } from './manager-more-trust';
import { JOBS_AH } from './manager-more-ahead';
import { JOBS_CS } from './manager-more-customers';
import { JOBS_FL } from './manager-more-floor';
import { JOBS_YOU } from './manager-more-owner';
import { JOBS_CL } from './manager-third-clients';
import { JOBS_WB } from './manager-third-web';
import { JOBS_AS } from './manager-third-aftersale';
import { JOBS_RK } from './manager-third-risk';
import { JOBS_TV } from './manager-third-team';
import { JOBS_VA } from './manager-vac-decide';
import { JOBS_VD } from './manager-vac-day';
import { JOBS_VY } from './manager-vac-money';
import { JOBS_VC } from './manager-vac-customers';
import { JOBS_GG } from './manager-grow-gaps';
import { JOBS_GS } from './manager-grow-sales';
import { JOBS_GC } from './manager-grow-clients';
import { JOBS_GF } from './manager-grow-floor';
import { JOBS_GH } from './manager-grow-self';
import { JOBS_HW } from './manager-next40-workshop';
import { JOBS_HP } from './manager-next40-partners';
import { JOBS_HC } from './manager-next40-selling';
import { JOBS_HR } from './manager-next40-records';
import { JOBS_HT } from './manager-next40-time';
import { JOBS_FV } from './manager-five';
import { JOBS_RISK } from './manager-auto-risk';
import { JOBS_SERVICE } from './manager-auto-service';
import { JOBS_FLOOR } from './manager-auto-floor';
import { JOBS_MONEY } from './manager-auto-money';
import { JOBS_C100 } from './manager-hundred';

export const JOBS = {
  ...JOBS_BRAINMONEY,
  ...JOBS_CO,
  ...JOBS_MN,
  ...JOBS_CU,
  ...JOBS_TM,
  ...JOBS_ST,
  ...JOBS_TR,
  ...JOBS_AH,
  ...JOBS_CS,
  ...JOBS_FL,
  ...JOBS_YOU,
  ...JOBS_CL,
  ...JOBS_WB,
  ...JOBS_AS,
  ...JOBS_RK,
  ...JOBS_TV,
  ...JOBS_VA,
  ...JOBS_VD,
  ...JOBS_VY,
  ...JOBS_VC,
  ...JOBS_GG,
  ...JOBS_GS,
  ...JOBS_GC,
  ...JOBS_GF,
  ...JOBS_GH,
  ...JOBS_HW,
  ...JOBS_HP,
  ...JOBS_HC,
  ...JOBS_HR,
  ...JOBS_HT,
  ...JOBS_FV,
  ...JOBS_C100,
  ...JOBS_RISK,
  ...JOBS_SERVICE,
  ...JOBS_FLOOR,
  ...JOBS_MONEY,
  evening_plan: { label: 'Evening check of tomorrow\'s stops', audience: 'office', defaultOn: true, hours: [17, 21], cap: 1 },
  driver_call_list: { label: 'Morning text to each driver: customers to ring about delivery times', audience: 'office', defaultOn: false, hours: [7, 11], cap: 15 },
  window_text: { label: 'Delivery window text the day before', audience: 'customer', defaultOn: false, hours: [12, 20], cap: 25 },
  late_text: { label: 'Running late text', audience: 'customer', defaultOn: false, hours: [8, 21], cap: 10 },
  payment_reminder: { label: 'Overdue payment reminders (3, 7 and 14 days)', audience: 'customer', defaultOn: false, hours: [10, 18], cap: 15 },
  lead_reply: { label: 'First reply to a new lead', audience: 'customer', defaultOn: false, hours: [8, 21], cap: 10 },
  owner_alert: { label: 'Tell you at once: failed delivery, damage, angry customer', audience: 'owner', defaultOn: true, hours: [0, 24], cap: 5 },
  collect_check: { label: 'Morning check: money owing with no plan to collect', audience: 'office', defaultOn: true, hours: [8, 12], cap: 1 },
  nightly_loose_ends: { label: 'Nightly: missing clock-outs and unclosed stops', audience: 'office', defaultOn: true, hours: [22, 24], cap: 1 },
  markdown_proposal: { label: 'Weekly old stock markdown proposal', audience: 'owner', defaultOn: true, hours: [9, 13], cap: 1, weekday: 'Mon' },
  phone_line: { label: 'Morning check that the phone line works', audience: 'owner', defaultOn: true, hours: [7, 12], cap: 1 }
};
export const JOB_KEYS = Object.keys(JOBS);

export const torontoHour = (d) => Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'America/Toronto', hour: '2-digit', hourCycle: 'h23' }).format(d));
export const torontoWeekday = (d) => new Intl.DateTimeFormat('en-US', { timeZone: 'America/Toronto', weekday: 'short' }).format(d);
export const inHours = (job, now) => {
  const h = torontoHour(now);
  const [from, to] = JOBS[job].hours;
  return h >= from && h < to && (!JOBS[job].weekday || torontoWeekday(now) === JOBS[job].weekday);
};
export const isDaytime = (now) => { const h = torontoHour(now); return h >= 8 && h < 21; };

export const addDays = (iso, n) => new Date(Date.parse(`${iso}T12:00:00Z`) + n * 86400_000).toISOString().slice(0, 10);

export const clock = (t) => {
  const m = /^(\d{1,2}):(\d{2})/.exec(String(t || ''));
  if (!m) return '';
  const h = Number(m[1]);
  return `${h % 12 || 12}${m[2] === '00' ? '' : `:${m[2]}`} ${h < 12 ? 'am' : 'pm'}`;
};
export const windowWords = (start, end) => (start && end ? `between ${clock(start)} and ${clock(end)}` : start ? `from ${clock(start)}` : end ? `before ${clock(end)}` : '');

export const firstName = (name) => String(name || '').trim().split(/\s+/)[0] || 'there';

export const windowMessage = ({ name, day, start, end, service, phone }) =>
  `Bargain Bay: hi ${firstName(name)}, your ${service ? 'service visit' : 'delivery'} is tomorrow (${day}) ${windowWords(start, end)}. Questions or need to change it? Call ${phone}.`;
export const lateMessage = ({ name, start, end, service, phone }) =>
  `Bargain Bay: hi ${firstName(name)}, sorry, our driver is running behind your ${windowWords(start, end)} ${service ? 'service' : 'delivery'} window and is still coming. Questions? Call ${phone}.`;
export const leadMessage = ({ name, brand, phone }) =>
  `${brand}: hi ${firstName(name)}, we got your enquiry and someone from our team will call you shortly. You can also reach us at ${phone}. Reply STOP to opt out.`;

export const REMINDER_STAGES = [14, 7, 3];
export const REMINDER_GRACE_DAYS = 3; // past 14 days plus this, a person chases it
export const reminderStage = (daysOver) => {
  if (!(daysOver >= 3) || daysOver > 14 + REMINDER_GRACE_DAYS) return null;
  return REMINDER_STAGES.find((s) => daysOver >= s) || null;
};

const ANGRY = /\b(angry|furious|livid|irate|very upset|really upset|screaming|yelling|swearing|complain(?:ed|ing|t|ts)?|charge ?back|lawyer|small claims|police|bad review|1[ -]?star|scam(?:med)?)\b/i;
const SEVERE_WORDS = /\b(lawyer|small claims|police|charge ?back|injur(?:y|ed)|hurt|flood(?:ed|ing)?|fire|gas leak)\b/i;
export const soundsAngry = (text) => ANGRY.test(String(text || '')) || SEVERE_WORDS.test(String(text || ''));
export const soundsSevere = (text) => SEVERE_WORDS.test(String(text || ''));
