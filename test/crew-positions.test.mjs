// What one driver is shown about the others.
import { suite, test, equal } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { query } from '../lib/db.js';
import { crewPositions, livePositions } from '../lib/driver-location.js';

suite('Crew positions for drivers');

test('others only, recent only, and nothing but name, place and age', async () => {
  const { done } = await withTestDb();
  try {
    await livePositions();   // sets the tables up
    const user = async (n) => (await query(`INSERT INTO users (email, password_hash, name, phone, is_driver) VALUES ($1,'x',$2,'6475550134',true) RETURNING id`, [`${n}@x.test`, n])).rows[0].id;
    const me = await user('me');
    const mate = await user('mate');
    const old = await user('old');
    const ping = (id, hours) => query(`INSERT INTO driver_pings (user_id, lat, lng, at) VALUES ($1, 43.8, -79.1, now() - ($2::int * interval '1 hour'))`, [id, hours]);
    await ping(me, 0); await ping(mate, 1); await ping(old, 30);
    const people = await crewPositions(me);
    equal(people.map((p) => p.name).join(), 'mate');
    equal(Object.keys(people[0]).sort().join(), 'ageSeconds,fresh,key,lat,lng,name');
  } finally { done(); }
});
