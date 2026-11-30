import { getSession, isAdmin, isSalesRep } from '../lib/auth';

// The extra tab a business-development rep gets in the staff nav: their own Sales Hub (leads, pipeline,
// catalogue, statement, agreement). They see everything a sales associate sees AND this (owner, 2026-11-30).
export default async function HubLink({ active }) {
  const session = await getSession();
  if (!session || isAdmin(session) || !isSalesRep(session)) return null;
  return <a href="/sales" className={'admin-nav-link' + (active === 'hub' ? ' active' : '')}>Sales Hub</a>;
}
