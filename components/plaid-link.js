// Plaid's sign-in window, shared by the bank feed panel and the balance card so the two cannot differ.
//
// Plaid Link is loaded from Plaid's CDN on demand rather than in the app shell: it is a third-party
// script only these buttons need, and only when an admin is actually signing in to a bank.
const LINK_JS = 'https://cdn.plaid.com/link/v2/stable/link-initialize.js';

function loadLink() {
  return new Promise((resolve, reject) => {
    if (typeof window === 'undefined') return reject(new Error('no window'));
    if (window.Plaid) return resolve(window.Plaid);
    const existing = document.querySelector(`script[src="${LINK_JS}"]`);
    if (existing) {
      existing.addEventListener('load', () => resolve(window.Plaid));
      existing.addEventListener('error', () => reject(new Error('Could not load Plaid.')));
      return;
    }
    const el = document.createElement('script');
    el.src = LINK_JS;
    el.onload = () => resolve(window.Plaid);
    el.onerror = () => reject(new Error('Could not load Plaid.'));
    document.head.appendChild(el);
  });
}

export async function plaidPost(body) {
  const res = await fetch('/api/admin/plaid', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
  });
  const d = await res.json();
  if (!res.ok) throw new Error(d.error || 'That failed.');
  return d;
}

// itemId set = signing in again to a bank that is already linked. That keeps the same connection, so
// there is nothing to exchange: we tell the server it is fixed and it pulls what was missed.
// `onDone` gets the server's answer; `onWorking` fires once the window has succeeded.
export async function openBankSignIn({ itemId = null, onWorking, onDone, onError, onClose }) {
  try {
    const [{ linkToken }, Plaid] = await Promise.all([plaidPost({ action: 'link_token', itemId }), loadLink()]);
    Plaid.create({
      token: linkToken,
      onSuccess: async (publicToken) => {
        if (onWorking) onWorking();
        try {
          onDone(await plaidPost(itemId ? { action: 'reconnected', itemId } : { action: 'exchange', publicToken }));
        } catch (e) { onError(e.message); }
      },
      onExit: (e) => {
        // A plain close is not an error; a real failure is.
        if (e && e.error_code) onError(e.display_message || e.error_message || 'Bank connection cancelled.');
        else if (onClose) onClose();
      }
    }).open();
  } catch (e) { onError(e.message); }
}
