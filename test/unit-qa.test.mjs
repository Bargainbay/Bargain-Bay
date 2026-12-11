import { suite, test, assert, equal } from './_harness.mjs';
import { qaPhotos, readVerdict } from '../lib/unit-qa.js';

suite('unit quality check for RS Ops');

test('only our own photo storage is sent to be looked at', () => {
  equal(qaPhotos(['https://abc.public.blob.vercel-storage.com/photos/a.jpg', 'http://abc.public.blob.vercel-storage.com/a.jpg', 'https://evil.example/a.jpg', 'nonsense']),
    ['https://abc.public.blob.vercel-storage.com/photos/a.jpg']);
});

test('a garbled or half answer never passes a unit', () => {
  equal(readVerdict('{"verdict":"pass","final_grade":"Refurb","reason":"Clean."}').grade, 'Refurb');
  equal(readVerdict('sure, looks good').verdict, 'ask');
  equal(readVerdict('{"verdict":"pass","final_grade":"Salvage"}').verdict, 'ask');
  assert(readVerdict('{"verdict":"reshoot","reason":"Blurry."}').reason === 'Blurry.');
});
