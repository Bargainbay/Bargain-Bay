// The Google map classes arrive after the script does; importMaps waits for them.
import { suite, test, equal } from './_harness.mjs';
import { importMaps } from '../lib/maps.js';

suite('Maps loader');

test('nothing is handed back until every library asked for is there', async () => {
  const before = { key: process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY, window: globalThis.window };
  process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY = 'test';
  const maps = {
    importLibrary: async (name) => {
      await new Promise((r) => setTimeout(r, 5));
      if (name === 'maps') maps.Map = function Map() {};
      if (name === 'marker') maps.Marker = function Marker() {};
    }
  };
  globalThis.window = { google: { maps } };
  try {
    const g = await importMaps(['maps', 'marker']);
    equal(typeof g.Map, 'function');
    equal(typeof g.Marker, 'function');
  } finally {
    globalThis.window = before.window;
    if (before.key === undefined) delete process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY;
    else process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY = before.key;
  }
});
