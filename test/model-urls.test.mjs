import { test } from 'node:test';
import { equal } from 'node:assert/strict';
import { urlModel, modelUrl, productPath, linkIn } from '../lib/constants.js';

const u = { id: 'SS-Haulaways-020', model: 'PRFS2883AF' };

test('a product page is addressed by model number', () => {
  equal(modelUrl(u), '/product/PRFS2883AF');
  equal(productPath(u), '/product/PRFS2883AF?unit=SS-HA-020');
  equal(urlModel({ id: 'a', model: 'PRFS2883AFG/H' }), 'PRFS2883AFG-H');
});

test('no usable model number keeps the SKU address', () => {
  equal(productPath({ id: 'AB-1', model: '' }), '/product/AB-1');
  equal(productPath({ id: 'VS-123', model: '30 inch range hood' }), '/product/VS-123');
  equal(productPath('SS-Haulaways-020'), '/product/SS-HA-020');
});

test('?unit only where there is more than one of the model', () => {
  const other = { id: 'AB-2', model: 'prfs2883af' };
  equal(linkIn([u])(u), '/product/PRFS2883AF');
  equal(linkIn([u, other])(u), '/product/PRFS2883AF?unit=SS-HA-020');
});
