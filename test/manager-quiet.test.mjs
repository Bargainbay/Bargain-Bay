// The owner: "I don't want to hear about anything if I haven't asked about it."
import { suite, test, assert } from './_harness.mjs';
import { ownerRulebook, teamRulebook } from '../lib/manager-charter.js';
import { QUIET_RULE } from '../lib/manager-charter-text.js';

suite('manager — quiet unless asked');

test('the owner\'s Manager and the crew assistant both get the rule', async () => {
  assert((await ownerRulebook()).includes(QUIET_RULE), 'owner');
  assert((await teamRulebook()).includes(QUIET_RULE), 'crew');
});
