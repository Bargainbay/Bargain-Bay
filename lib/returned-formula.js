// "Returned to Vendor" on the tracker: a unit that went back is not our product
// cost. The pure formula rewrites; NO imports, so the sheet writer and the tests
// share them. Parts and labour we spent on it are still ours and stay counted.
export const RETURNED_STATUS = 'Returned to Vendor';

// Main tab, Total Cost: drop Cost of Product for a returned row.
//   N(T4)+N(U4)+N(V4)  ->  IF(O4="Returned to Vendor",0,N(T4))+N(U4)+N(V4)
export function excludeReturnedFromTotal(formula, { costCell, statusCell }) {
  const f = String(formula || '').trim();
  if (!f.startsWith('=') || f.includes(RETURNED_STATUS)) return null;
  const term = `N(${costCell})`;
  if (!f.includes(term)) return null;
  return f.replace(term, `IF(${statusCell}="${RETURNED_STATUS}",0,${term})`);
}

// Lots Overview: the per-lot sums of Cost of Product and Suggested Sale Price
// (columns of Main given as letters) leave returned rows out.
export function excludeReturnedFromLotSum(formula, { cost = 'T', price = 'N', status = 'O', lot = 'A' } = {}) {
  let f = String(formula || '').trim();
  if (!f.startsWith('=') || f.includes(RETURNED_STATUS)) return null;
  const col = (c) => `Main!\\$?${c}:\\$?${c}`;
  const not = `Main!$${status}:$${status},"<>${RETURNED_STATUS}"`;
  const before = f;
  // SUMIF(Main!A:A, key, Main!T:T)  ->  SUMIFS(Main!T:T, Main!A:A, key, status, "<>Returned")
  f = f.replace(new RegExp(`SUMIF\\((${col(lot)}),([^,()]+),(${col(cost)}|${col(price)})\\)`, 'g'),
    (m, lots, key, sum) => `SUMIFS(${sum},${lots},${key},${not})`);
  // SUMIFS(Main!N:N, Main!A:A, key, Main!O:O, "<>Sold") gains the second exclusion.
  f = f.replace(new RegExp(`SUMIFS\\((${col(price)}),(${col(lot)}),([^,()]+),(${col(status)}),"<>Sold"\\)`, 'g'),
    (m, sum, lots, key, st) => `SUMIFS(${sum},${lots},${key},${st},"<>Sold",${not})`);
  return f === before ? null : f;
}
