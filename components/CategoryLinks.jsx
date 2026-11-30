// The header's category row. A server component handed to the client Header, like
// PromoBar: a collection with nothing in it is left out, and comes back by itself
// once stock arrives. On any failure every collection is listed.
import { connection } from 'next/server';
import { COLLECTIONS } from '../lib/constants';
import { emptyCollections } from '../lib/inventory';

export default async function CategoryLinks() {
  let empty = [];
  try {
    await connection();
    empty = await emptyCollections();
  } catch { /* show the whole row */ }
  return COLLECTIONS.filter((c) => !empty.includes(c.slug)).map((c) => (
    <a key={c.slug} href={`/shop?collection=${c.slug}`}>{c.label}</a>
  ));
}
