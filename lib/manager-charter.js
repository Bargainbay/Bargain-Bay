// What every Manager reads before it says anything: the charter, the company
// playbook, and the rules the owner has given it by correcting it.
//
// Before this, the phone Manager never read the playbook at all, and a
// correction made on a call was at best a note mixed in with to-dos. Now there
// is ONE owner-editable place (/admin/agent) and every surface reads it.
//
// TWO AUDIENCES, deliberately. A rule the owner gives on his own line can be
// about money or about a person, so it stays with the owner's Manager unless he
// says it is for the whole team. The crew's assistant never sees the rest.
import { getPlaybook, appendToPlaybook } from './playbook';
import { CHARTER_DEPT, RULES_DEPT, TEAM_RULES_DEPT, DEFAULT_CHARTER, TEAM_CHARTER, QUIET_RULE } from './manager-charter-text';

const read = (dept) => getPlaybook({ dept }).catch(() => '');
// New rules are added at the TOP of the list, so a cut keeps the newest.
const cap = (s, n) => String(s || '').trim().slice(0, n);

const LIMIT_LINE = 'None of this ever overrides a money approval, a confirmation or a hard limit.';

// For the owner's Manager: phone, text, and the morning review.
export async function ownerRulebook({ playbook = true } = {}) {
  const [charter, company, mine, team] = await Promise.all([
    read(CHARTER_DEPT), playbook ? read('global') : '', read(RULES_DEPT), read(TEAM_RULES_DEPT)
  ]);
  const rules = [cap(mine, 4000), cap(team, 2000)].filter(Boolean).join('\n');
  return [
    cap(charter, 8000) || DEFAULT_CHARTER,
    company ? `THE COMPANY PLAYBOOK\n${cap(company, 8000)}` : '',
    QUIET_RULE,
    rules ? `RULES HE HAS GIVEN YOU (follow them)\n${rules}` : '',
    LIMIT_LINE
  ].filter(Boolean).join('\n\n');
}

// For the crew's assistant. `admin` (the owner signed in to the widget) also
// gets the owner-only rules.
export async function teamRulebook({ admin = false } = {}) {
  const [team, mine] = await Promise.all([read(TEAM_RULES_DEPT), admin ? read(RULES_DEPT) : '']);
  const rules = [cap(mine, 4000), cap(team, 2000)].filter(Boolean).join('\n');
  return [TEAM_CHARTER, QUIET_RULE, rules ? `RULES FROM THE OWNER (follow them)\n${rules}` : '', rules ? LIMIT_LINE : '']
    .filter(Boolean).join('\n\n');
}

// A correction that should stick.
export async function rememberRule(text, { everyone = false, day = null } = {}) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 400);
  if (!clean) return null;
  const stamp = day || new Date().toLocaleDateString('en-CA', { timeZone: 'America/Toronto' });
  await appendToPlaybook(`${clean} (said ${stamp})`, everyone ? TEAM_RULES_DEPT : RULES_DEPT);
  return clean;
}
