import { Suspense } from 'react';
import TrackForm from './TrackForm';

export const metadata = {
  alternates: { canonical: '/track' }, title: 'Track Your Order' };

export default function TrackPage() {
  return (
    <Suspense fallback={<div className="narrow"><p>Loading…</p></div>}>
      <TrackForm />
    </Suspense>
  );
}
