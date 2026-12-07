// Every approved member is a referral partner with their own client code.
import { suite, test, assert, equal } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { query } from '../lib/db.js';
import { setMembership } from '../lib/members.js';
import { savePartner, revokePartner, getPartner, ensureMemberPartner, syncMemberPartners, attachPartnerForOrder, partnerReport, statementFor, statementCsv, isMemberReferralCode } from '../lib/referral-partners.js';

async function user(email, business) {
  const { rows } = await query(`INSERT INTO users (email, name, password_hash, business_name) VALUES ($1,'Pat Doe','x',$2) RETURNING id`, [email, business]);
  return rows[0].id;
}
let n = 0;
async function order(email, { price, cost, coupon = null }) {
  n += 1;
  const { rows } = await query(`INSERT INTO orders (order_number, email, name, status, subtotal, total, hst, coupon_code) VALUES ($1,$2,'C','delivered',$3,$3,0,$4) RETURNING id`, [`BB-M${n}`, email, price, coupon]);
  await query(`INSERT INTO order_items (order_id, sku, title, price, cost, kind) VALUES ($1,$2,'Range',$3,$4,'unit')`, [rows[0].id, `M${n}`, price, cost]);
}

suite('member client codes');

test('approval gives a code; the client who uses it earns the member 6% of price, and no profit is shown', async () => {
  const { done } = await withTestDb();
  try {
    const id = await user('m@x.ca', 'Maple Rentals');
    await setMembership(id, 'approve');
    const p = await getPartner('m@x.ca');
    assert(p && p.member, 'partner made');
    equal(p.code, 'maplerentals');
    assert(await isMemberReferralCode('MAPLERENTALS5'), 'client code exists');
    // A bigger automatic promotion took the code's place: the typed code still credits the member.
    await attachPartnerForOrder({ couponCode: 'AUTO10', typedCode: 'MAPLERENTALS5', email: 'client@x.ca', name: 'Client' });
    await order('client@x.ca', { price: 1000, cost: 500 });
    const r = await partnerReport('m@x.ca');
    equal(r.clients.length, 1);
    equal(r.totals.commission, 60);
    equal(r.clients[0].orders[0].profit, null);
    assert(!statementCsv(r, statementFor(r)).split('\n')[0].includes('Profit'), 'no profit column');
  } finally { done(); }
});

test('revoking membership switches the code off and re-approving brings it back', async () => {
  const { done } = await withTestDb();
  try {
    const id = await user('m@x.ca', 'Maple Rentals');
    await setMembership(id, 'approve');
    await setMembership(id, 'revoke');
    equal(await getPartner('m@x.ca'), null);
    equal((await query(`SELECT active FROM coupons WHERE upper(code) = 'MAPLERENTALS5'`)).rows[0].active, false);
    await setMembership(id, 'approve');
    assert(await getPartner('m@x.ca'), 'back');
    equal((await query(`SELECT active FROM coupons WHERE upper(code) = 'MAPLERENTALS5'`)).rows[0].active, true);
  } finally { done(); }
});

test('an existing partner keeps their own deal, one the owner revoked stays off, and old members are caught up', async () => {
  const { done } = await withTestDb();
  try {
    await savePartner({ email: 'jay@x.ca', name: 'Jay', pct: 10 }, 'owner@x.ca');
    const jay = await user('jay2@x.ca', 'Other'); // placeholder to keep ids apart
    await query(`UPDATE users SET email = 'jay-old@x.ca' WHERE id = $1`, [jay]);
    const j = (await query(`SELECT id FROM users WHERE email = 'jay@x.ca'`)).rows[0].id;
    await setMembership(j, 'approve');
    equal((await getPartner('jay@x.ca')).basis, 'profit');
    await setMembership(j, 'revoke');
    assert(await getPartner('jay@x.ca'), 'ending membership leaves a hand-made partner alone');

    const old = await user('old@x.ca', 'Jay');
    await query(`UPDATE users SET role = 'member', member_status = 'approved' WHERE id = $1`, [old]);
    equal((await syncMemberPartners()).added, 1);
    assert((await getPartner('old@x.ca')).code !== 'jay', 'codes never collide');
    await revokePartner('old@x.ca', 'owner@x.ca');
    equal(await ensureMemberPartner(old), null);
    equal((await syncMemberPartners()).added, 0);
  } finally { done(); }
});
