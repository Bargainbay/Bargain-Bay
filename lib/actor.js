import { cookies } from 'next/headers';
import { WHO_COOKIE, isSharedLogin, cleanPerson } from './shared-login';

/** The person doing this: on a shared login, the name they gave the screen. */
export async function actorName(session) {
  if (!isSharedLogin(session?.email)) return session?.name;
  try {
    const raw = (await cookies()).get(WHO_COOKIE)?.value;
    return cleanPerson(raw ? decodeURIComponent(raw) : '') || session?.name;
  } catch { return session?.name; }
}
