import { Suspense } from 'react';
import ResetForm from './ResetForm';

export const metadata = { title: 'Choose a new password' };

export default function ResetPasswordPage() {
  return (
    <Suspense fallback={<div className="narrow"><p>Loading…</p></div>}>
      <ResetForm />
    </Suspense>
  );
}
