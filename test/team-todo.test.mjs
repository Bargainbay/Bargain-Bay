// The Posts board is a to-do list: finished items drop off, one line at a time for lists. Names are invented.
import { suite, test, equal } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { rightsFor } from '../lib/team-board-rules.js';
import { sendMessage, listMessages, handleTeamRequest } from '../lib/team-board.js';
import { captureLead } from '../lib/lead-capture.js';

const rep = { key: 'user:2', name: 'Sam', groups: ['staff'], rights: rightsFor(['staff']) };
const posts = async () => (await listMessages(rep, { channel: 'sales', kind: 'post' })).messages;
const add = (title, body) => sendMessage(rep, { channel: 'sales', kind: 'post', title, body });

suite('team to-do list');
test('a call back clears the item; Done clears one line, then the post', async () => {
  const { client, done } = await withTestDb();
  try {
    await captureLead({ channel: 'call', externalKey: 'k1', name: 'Ann Poe', phone: '416-555-0101', message: 'fridge' });
    await add('2 leads not called after 4 hours', 'Ann Poe - with nobody\nBo Kim - with nobody');
    await add('Phone message: Dee', 'Caller: Dee, (416) 555-0122');
    await add('Hold request: A-1', 'Cy, (416) 555-0101 asked us to hold it');
    equal((await posts()).length, 3);

    const [lead] = (await client.query('SELECT id FROM leads')).rows;
    await client.query(`INSERT INTO lead_activities (lead_id, kind, notes, by_name, occurred_at) VALUES ($1,'call','Called them','Sam', now() + interval '1 second')`, [lead.id]);
    let now = await posts();
    equal(now.map((p) => p.title), ['Hold request: A-1', 'Phone message: Dee', '2 leads not called after 4 hours'], 'a hold is not finished by a call');
    equal(now[2].items.map((i) => i.text), ['Bo Kim - with nobody']);

    await handleTeamRequest(rep, { method: 'POST', params: {}, body: { action: 'done', id: now[2].id, line: now[2].items[0].line } });
    await handleTeamRequest(rep, { method: 'POST', params: {}, body: { action: 'done', id: now[1].id } });
    equal((await posts()).map((p) => p.title), ['Hold request: A-1']);
  } finally { done(); }
});
