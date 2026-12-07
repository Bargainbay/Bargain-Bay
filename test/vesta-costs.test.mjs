import { suite, test, equal } from './_harness.mjs';
import { matchVesta } from '../lib/vesta-costs.js';

suite('lib/vesta-costs — matching a Vesta title to the price list (made-up prices)');

const L = { 'VRH-CONCORD-30SS': 11, 'VRH-MONTREAL-30SS': 22, 'VRH-DETROIT-30GS': 33, 'VRH-AMSTERDAM-36SS': 44, 'VRG-IDAHO-30SS': 55 };

test('matches name, size and colour', () => {
  equal(matchVesta('Concord 30" | Silver', L), { model: 'VRH-CONCORD-30SS', cost: 11 });
  equal(matchVesta('Montreal 30" | Silver | Easy-Clean Baffle Filters', L), { model: 'VRH-MONTREAL-30SS', cost: 22 });
  equal(matchVesta('Detroit 30" | Black | Ultra-Quiet DC Motor', L), { model: 'VRH-DETROIT-30GS', cost: 33 });
});

test('never guesses: accessories, unlisted colours and sizes, or no list', () => {
  equal(matchVesta('Chimney | Concord | 30"', L), null);
  equal(matchVesta('Amsterdam 36" | Rose Gold', L), null);
  equal(matchVesta('Idaho 24" | Silver | Full Gas Range', L), null);
  equal(matchVesta('Concord 30" | Silver', null), null);
});
