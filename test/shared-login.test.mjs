import { suite, test, assert, equal } from './_harness.mjs';
import { isSharedLogin, cleanPerson } from '../lib/shared-login.js';

suite('shared logins ask who is booking');

test('the office logins are shared, a rep login is not', () => {
  assert(isSharedLogin('Service@rssolutions.ca'));
  assert(isSharedLogin('dispatch@rssolutions.ca'));
  assert(!isSharedLogin('alvin@example.com'));
});

test('a person has to give their own name, not the login\'s', () => {
  equal(cleanPerson('  Alvin  '), 'Alvin');
  equal(cleanPerson('RS Solutions'), '');
  equal(cleanPerson('Operations'), '');
  equal(cleanPerson('A'), '');
  equal(cleanPerson('<b>x;y=z'), 'bxyz');
});
