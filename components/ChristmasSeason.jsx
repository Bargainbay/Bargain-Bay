// The switch for the Christmas look. Renders the string of lights under the shop header during the season and nothing
// otherwise; app/christmas.css keys every colour change off this element being on the page, so no date, no theme.
// `connection()` for the same reason as PromoBar: a static page must not bake in the build day's answer.
import { connection } from 'next/server';
import { christmasOn } from '../lib/deals-config';
import SeasonFx from './SeasonFx';

export default async function ChristmasSeason() {
  await connection();
  return christmasOn() ? <><div className="xmas-lights" aria-hidden="true" /><SeasonFx /></> : null;
}
