// Does every money figure the Manager just said appear in what it actually read?
// NO imports.
//
// The prompt has told it for months to say only what a record shows. A prompt is
// a request; this is the check. It looks at DOLLAR AMOUNTS and PERCENTAGES —
// the figures somebody acts on — and compares them with every number in the
// tool results, the facts it was given and what the person themselves said.
//
// It is built to miss rather than cry wolf: a rounded figure said as "about" is
// allowed to be off by the rounding, and a figure it says is its own arithmetic
// is left alone. It cannot know a figure is attached to the RIGHT thing; it
// catches a number that came from nowhere.

const ONES = { zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19 };
const TENS = { twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };
const SCALES = { hundred: 100, thousand: 1000, grand: 1000, million: 1000000 };
const WORD = `(?:${[...Object.keys(ONES), ...Object.keys(TENS), ...Object.keys(SCALES)].join('|')})`;
const WORD_RUN = new RegExp(`\\b(?:a[ -](?=hundred|thousand|grand|million))?${WORD}(?:(?:[ -]|[ -]and[ -])${WORD})*\\b`, 'gi');
// "five hundred units" is a count, not money.
const NOT_MONEY = /^[ -]*(?:units?|stops?|days?|hours?|minutes?|k(?:ilo)?m(?:etres?)?\b|people|times|calls?|clicks?|visits?|views|impressions?|leads?|orders?|appliances|percent|%|sq|lbs?|pounds)/i;
const DOLLAR_WORD = /^[ -]*(?:dollars?|bucks)\b/i;
const ABOUT = /\b(?:about|around|roughly|nearly|almost|over|under|approximately|approx|just shy of|a bit (?:over|under))\W{0,3}(?:\$\W?)?$/i;
const OWN_MATHS = /\b(?:my (?:own )?(?:arithmetic|math|maths|estimate)|i make (?:that|it)|that adds up to|if my sums)\b/i;

export function wordsToNumber(run) {
  const words = String(run).toLowerCase().split(/[ -]+/).filter((w) => w && w !== 'and');
  let total = 0;
  let cur = 0;
  for (const w of words) {
    if (w === 'a') cur = 1;
    else if (w in ONES) cur += ONES[w];
    else if (w in TENS) cur += TENS[w];
    else if (w === 'hundred') cur = (cur || 1) * 100;
    else if (w in SCALES) { total += (cur || 1) * SCALES[w]; cur = 0; }
  }
  return total + cur;
}

const num = (s) => Number(String(s).replace(/,/g, ''));

// How coarse a spoken figure is: 5700 is to the hundred, 1240 to the ten.
function stepOf(v) {
  if (!Number.isInteger(v) || v === 0) return 0;
  let step = 1;
  while (v % (step * 10) === 0) step *= 10;
  return step;
}

// The money and percentages a piece of speech claims.
export function claimedFigures(text) {
  const s = String(text || '');
  const out = [];
  const seen = [];
  const add = (index, length, raw, value, kind, step) => {
    if (seen.some(([a, b]) => index < b && index + length > a)) return;
    seen.push([index, index + length]);
    out.push({ raw: raw.trim(), value, kind, step, about: ABOUT.test(s.slice(Math.max(0, index - 30), index)), index });
  };
  for (const m of s.matchAll(/\$\s?(\d[\d,]*(?:\.\d+)?)(\s?(?:k\b|thousand\b|grand\b|million\b|m\b))?/gi)) {
    const mult = !m[2] ? 1 : /^\s?(m|million)/i.test(m[2]) ? 1e6 : 1e3;
    const v = num(m[1]) * mult;
    add(m.index, m[0].length, m[0], v, 'money', mult > 1 ? mult / 10 : stepOf(v));
  }
  for (const m of s.matchAll(/\b(\d[\d,]*(?:\.\d+)?)\s?(k\s|grand\b|dollars?\b|bucks\b)/gi)) {
    const mult = /^(k|grand)/i.test(m[2]) ? 1e3 : 1;
    const v = num(m[1]) * mult;
    add(m.index, m[0].length, m[0], v, 'money', mult > 1 ? mult / 10 : stepOf(v));
  }
  for (const m of s.matchAll(/\b(\d+(?:\.\d+)?)\s?(?:%|percent\b|per cent\b)/gi)) {
    add(m.index, m[0].length, m[0], num(m[1]), 'percent', 1);
  }
  for (const m of s.matchAll(WORD_RUN)) {
    const after = s.slice(m.index + m[0].length, m.index + m[0].length + 20);
    const dollars = DOLLAR_WORD.test(after);
    const big = /hundred|thousand|grand|million/i.test(m[0]);
    if (/^[ -]*(?:percent|per cent|%)/i.test(after)) { add(m.index, m[0].length, `${m[0]} percent`, wordsToNumber(m[0]), 'percent', 1); continue; }
    if (!dollars && (!big || NOT_MONEY.test(after))) continue;
    const v = wordsToNumber(m[0]);
    add(m.index, m[0].length, m[0], v, 'money', stepOf(v));
  }
  return out.sort((a, b) => a.index - b.index);
}

// Every number present in what it was given.
export function knownNumbers(sources) {
  const known = new Set();
  for (const source of [].concat(sources || [])) {
    const s = typeof source === 'string' ? source : JSON.stringify(source ?? '');
    if (!s) continue;
    for (const m of s.matchAll(/\d[\d,]*(?:\.\d+)?/g)) {
      const v = num(m[0]);
      if (Number.isFinite(v)) known.add(v);
      // "1,200,300" in a list is three numbers as well as one.
      if (m[0].includes(',')) for (const part of m[0].split(',')) known.add(num(part));
    }
    for (const m of s.matchAll(/cents\\?"\s*:\s*(\d+)/gi)) known.add(num(m[1]) / 100);
    for (const m of s.matchAll(WORD_RUN)) known.add(wordsToNumber(m[0]));
    for (const f of claimedFigures(s)) known.add(f.value);
  }
  return [...known];
}

function backed(f, known) {
  let tolerance;
  if (f.kind === 'percent') tolerance = f.about ? 3 : 1;
  else if (f.about) tolerance = Math.max(f.step, f.value * 0.05, 1);
  // A round figure said flat ("fifty-seven hundred") may be half a step out.
  else if (f.step >= 100) tolerance = Math.max(f.step / 2, 1);
  else tolerance = 1;
  return known.some((k) => Math.abs(k - f.value) <= tolerance
    // A share held as 0.35 and said as 35 percent.
    || (f.kind === 'percent' && k > 0 && k < 1 && Math.abs(k * 100 - f.value) <= tolerance));
}

// The figures in `reply` that nothing in `sources` supports.
export function unverifiedFigures(reply, sources) {
  const text = String(reply || '');
  if (OWN_MATHS.test(text)) return [];
  const claims = claimedFigures(text).filter((f) => f.kind === 'percent' || f.value >= 20);
  if (!claims.length) return [];
  const known = knownNumbers(sources);
  return claims.filter((f) => !backed(f, known));
}

// What it says about its own figure, in one breath.
export function figureCaveat(bad) {
  if (!bad.length) return '';
  const list = [...new Set(bad.map((f) => f.raw))].slice(0, 3);
  return `Hang on, I can't match ${list.join(' or ')} to the records, so don't act on ${list.length > 1 ? 'those' : 'that'} until it's checked.`;
}
