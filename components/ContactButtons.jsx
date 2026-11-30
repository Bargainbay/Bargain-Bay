'use client';
import { SALES_PHONE, callHref, smsHref } from '../lib/constants';
import { gaEvent } from '../lib/gtag';

// Call and Text links to the sales line. A tap is counted in Analytics (the event name only:
// nothing about the visitor is sent).
export function CallLink({ className = 'btn', children, ...rest }) {
  return (
    <a href={callHref()} className={className} onClick={() => gaEvent('phone_click')} {...rest}>
      {children || `Call ${SALES_PHONE}`}
    </a>
  );
}

export function TextLink({ body, className = 'btn', children, ...rest }) {
  return (
    <a href={smsHref(body)} className={className} onClick={() => gaEvent('text_click')} {...rest}>
      {children || 'Text us'}
    </a>
  );
}
