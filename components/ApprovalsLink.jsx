'use client';
import { useEffect, useState } from 'react';

// "Approvals 2" in the owner's nav, on every back-office page. Nothing at zero, for staff, or on any failure.
export default function ApprovalsLink() {
  const [n, setN] = useState(0);
  useEffect(() => {
    let live = true;
    const load = () => fetch('/api/admin/invoice-approvals?count=1', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (live) setN(Number(d?.pending) || 0); })
      .catch(() => {});
    load();
    const t = setInterval(load, 60000);
    return () => { live = false; clearInterval(t); };
  }, []);
  if (!n) return null;
  return <a href="/admin/dashboard?view=today#approvals" className="admin-nav-link">Approvals <span className="nav-badge">{n}</span></a>;
}
