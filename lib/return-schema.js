// The published returns rules (lib/return-rules) as Google reads them, per offer: what a given
// price can be returned for depends on how far under retail it is.
import { isFinalSale, CHANGE_OF_MIND_DAYS, REFUND_FEE_PCT } from './return-rules';

export function returnPolicySchema(unit, siteUrl) {
  const base = { '@type': 'MerchantReturnPolicy', applicableCountry: 'CA', merchantReturnLink: `${siteUrl}/policies/returns` };
  if (isFinalSale(unit.price, unit.compareAt, unit.id)) {
    return { ...base, returnPolicyCategory: 'https://schema.org/MerchantReturnNotPermitted' };
  }
  return {
    ...base,
    returnPolicyCategory: 'https://schema.org/MerchantReturnFiniteReturnWindow',
    merchantReturnDays: CHANGE_OF_MIND_DAYS,
    returnMethod: 'https://schema.org/ReturnInStore',
    returnFees: 'https://schema.org/ReturnFeesCustomerResponsibility',
    restockingFee: { '@type': 'MonetaryAmount', value: Math.round(Number(unit.price) * REFUND_FEE_PCT) / 100, currency: 'CAD' }
  };
}
