// What a tracker sync actually did, in one sentence, for whoever pressed the
// button. Shared by every sync surface so they cannot word it differently.
//
// The part that matters is `skippedNoPrice`: rows the tracker marks Tested
// Working that the importer refused because they have no usable price. Those
// are units the shop believes are for sale and the website will not show, and
// until now nothing anywhere said so — see lib/sheets.readAvailableReport.
//
// `skippedNotTested` is deliberately NOT surfaced. It counts every sold,
// untested and salvage row in the tracker, which is most of it; reporting it
// would be a large alarming number that means nothing is wrong.
//
// No imports — this runs in the browser.
export function syncSummary(d = {}) {
  const r = d.report || {};
  const ok = `Synced ${d.synced ?? 0} available units`
    + (r.stillFinishing ? ` (${r.stillFinishing} still in cleaning or QA, selling on the stock photo)` : '')
    + (d.deactivated ? `, removed ${d.deactivated} no longer in stock` : '')
    + '.';

  const warnings = [];
  if (r.skippedNoPrice > 0) {
    warnings.push(
      `${r.skippedNoPrice} finished "Tested Working" row${r.skippedNoPrice === 1 ? '' : 's'} in the tracker have no price, `
      + `so they are NOT on the site. Usually the Condition doesn't match a tier on the Settings tab, `
      + `which leaves Condition % and Suggested Sale Price blank.`
    );
  }
  const ar = r.aboveRetail || [];
  if (ar.length) {
    warnings.push(
      `${ar.length} unit${ar.length === 1 ? ' is' : 's are'} listed ABOVE retail: `
      + `${ar.slice(0, 6).map((u) => `${u.id} ($${u.price} vs $${u.retail})`).join(', ')}${ar.length > 6 ? `, +${ar.length - 6} more` : ''}. `
      + `Check the Retail, Condition and Condition % cells on those rows.`
    );
  }
  if (r.gradePricing?.error) {
    warnings.push(
      `RS Ops grades could not be read (${r.gradePricing.error}); ` + (r.gradePricing.bumped ? 'the last known grades were used.' : 'GA/GB Scratch & Dent units are listed at the lower price until it is back.')
    );
  }
  if (r.skippedNoId > 0) {
    warnings.push(`${r.skippedNoId} row${r.skippedNoId === 1 ? '' : 's'} have no Item ID / SKU and were skipped.`);
  }
  // A listed unit whose model has no manufacturer photo shows branded placeholder
  // art, and /feed skips it, so it cannot be advertised. The fix is one line in
  // data/images.json per model.
  const np = r.noStockPhoto || [];
  if (np.length) {
    const units = np.reduce((n, m) => n + m.skus.length, 0);
    warnings.push(
      `${units} unit${units === 1 ? '' : 's'} (${np.length} model${np.length === 1 ? '' : 's'}) have no stock photo, so the site shows placeholder art `
      + `and they are left out of the Meta feed: ${np.slice(0, 8).map((m) => m.model).join(', ')}${np.length > 8 ? `, +${np.length - 8} more` : ''}.`
    );
  }
  // A model with no entry in data/model-specs.json: its page has no features or size.
  const ns = r.noSpecs || [];
  if (ns.length) {
    warnings.push(
      `${ns.length} model${ns.length === 1 ? ' has' : 's have'} no description or size yet (the Manager looks a few up every hour): ${ns.slice(0, 8).join(', ')}${ns.length > 8 ? `, +${ns.length - 8} more` : ''}.`
    );
  }
  // The importer's own guard: it refuses to deactivate a suspiciously large
  // share of the catalog in one pass. If it fired, the read was probably partial
  // and the site is showing stale stock rather than the truth.
  if (d.skippedDeactivation) {
    warnings.push('The read looked partial, so nothing was delisted this time. Sync again; if it repeats, check the tracker.');
  }
  return { ok, warnings };
}
