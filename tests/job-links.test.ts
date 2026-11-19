import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { buildSearchUrl, isDestination, sanitizeRole } from '../src/services/job-links.js';

describe('sanitizeRole', () => {
  test('membuang karakter kontrol dan merapikan spasi', () => {
    assert.equal(sanitizeRole('  Data\u0000   Analyst\n\t '), 'Data Analyst');
  });

  test('membatasi panjang 80 karakter', () => {
    assert.equal(sanitizeRole('a'.repeat(200)).length, 80);
  });
});

describe('isDestination', () => {
  test('hanya menerima tujuan dalam allowlist', () => {
    assert.equal(isDestination('jobstreet'), true);
    assert.equal(isDestination('glints'), true);
    assert.equal(isDestination('linkedin'), true);
    assert.equal(isDestination('https://evil.example'), false);
    assert.equal(isDestination('javascript:alert(1)'), false);
  });
});

describe('buildSearchUrl', () => {
  test('membuat URL pencarian dengan role ter-encode', () => {
    const url = buildSearchUrl('linkedin', 'Data Analyst & BI');
    assert.equal(
      url,
      'https://www.linkedin.com/jobs/search/?keywords=Data%20Analyst%20%26%20BI&location=Indonesia',
    );
  });

  test('slug Jobstreet hanya berisi huruf kecil, angka, dan tanda hubung', () => {
    const url = buildSearchUrl('jobstreet', '  Digital Marketing / SEO!! ');
    assert.equal(url, 'https://www.jobstreet.co.id/id/job-search/digital-marketing-seo-jobs/');
  });
});
