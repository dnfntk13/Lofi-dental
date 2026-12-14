import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = new URL('../', import.meta.url);
const html = fs.readFileSync(new URL('price-guide.html', root), 'utf8');
const graph = JSON.parse(html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)[1])['@graph'];
const catalog = graph.find(item => item['@type'] === 'OfferCatalog');

test('all approved insurance-specific prices remain exact, without invented units or taxes', () => {
  const expected = [
    [[26000],[80000]], [[120000],[120000]],
    [[100000,150000],[100000,150000]], [[400000,500000],[600000,700000]],
    [[200000,450000],[400000,700000]], [[700000,900000],[1000000,1500000]],
    [[20000],[80000,100000]]
  ].flat();
  assert.equal(catalog.itemListElement.length, 15);
  assert.equal(new Set(catalog.itemListElement.map(offer => offer['@id'])).size, 15);
  catalog.itemListElement.filter(o => o.itemOffered.identifier !== 'root-canal').forEach((offer, index) => {
    const price = offer.priceSpecification;
    assert.deepEqual(price.price === undefined ? [price.minPrice,price.maxPrice] : [price.price], expected[index]);
    assert.equal(price.priceCurrency, 'KRW');
    assert.equal(price.valueAddedTaxIncluded, undefined);
    assert.match(offer.name, index % 2 === 0 ? /with active KNHI/ : /without KNHI/);
    assert.match(offer.description, /does not mean all listed services are insured/);
    const units = ['Per visit','Per 15-minute cycle','Per tooth','Per tooth','Per tooth','Per tooth','Per tooth · estimate'];
    assert.equal(offer.itemOffered.description, units[Math.floor(index / 2)]);
  });
});

test('structured prices and FAQ stay synchronized with visible HTML', () => {
  execFileSync(process.execPath, [fileURLToPath(new URL('tools/build-price-guide-schema.mjs', root)), '--check']);
  const faq = graph.find(item => item['@type'] === 'FAQPage');
  assert.equal(faq.mainEntity.length, 7);
  for (const question of faq.mainEntity) {
    assert.ok(html.includes(question.name.replaceAll('&', '&amp;')));
    assert.ok(html.includes(question.acceptedAnswer.text.replaceAll('&', '&amp;')));
    assert.ok(html.includes(`id="${question['@id'].split('#')[1]}"`));
  }
});

test('English price guide is directly indexable with consistent canonical and discovery links', () => {
  assert.match(html, /<html lang="en">/);
  assert.match(html, /name="robots" content="index, follow"/);
  assert.doesNotMatch(html, /http-equiv="refresh"|noindex/);
  assert.equal((html.match(/<h1\b/g) || []).length, 1);
  assert.match(html, /rel="canonical" href="https:\/\/lofiesthetic.com\/price-guide.html"/);
  assert.match(html, /<time datetime="2026-12-03">/); // Price review date is preserved.
  for (const page of ['dental-implants-seoul.html','teeth-whitening-seoul.html','smile-makeover-seoul.html']) {
    assert.match(fs.readFileSync(new URL(page, root), 'utf8'), /href="\/price-guide.html"/);
  }
});

test('English whitening examples and veneer fees are visible and match the linked guides', () => {
  const read = path => fs.readFileSync(new URL(path, root), 'utf8');
  const whitening = read('teeth-whitening-seoul.html');
  const veneers = read('lofi-lab-en.html');
  const summary = html.slice(html.indexOf('<main>'), html.indexOf('<section id="prices">'));
  for (const anchor of ['price-inclusions', 'veneer-prices']) {
    assert.ok(summary.includes('href="#' + anchor + '"'));
    assert.ok(html.includes('<details id="' + anchor + '" open>'));
  }
  const cycle = catalog.itemListElement.find(o => o.itemOffered.identifier === 'whitening').priceSpecification.price;
  for (const page of [html.slice(html.indexOf('<main>')), whitening]) {
    for (const n of [1, 2, 3, 4]) assert.ok(page.includes('₩' + (cycle * n).toLocaleString('en-US')));
    assert.ok(page.includes('per 15-minute cycle'));
    assert.ok(page.includes('waive the 10% VAT for whitening'));
  }
  for (const range of ['₩200,000–₩450,000 per tooth', '₩400,000–₩700,000 per tooth']) {
    assert.ok(summary.includes(range));
    assert.ok(veneers.includes(range));
  }
  for (const page of [html.slice(html.indexOf('<main>')), veneers]) {
    assert.match(page, /Rosetta[^<]*₩300,000 per tooth/);
    assert.ok(page.includes('visiting from abroad'));
  }
  assert.ok(whitening.includes('href="/price-guide.html#price-inclusions"'));
  assert.ok(veneers.includes('href="/price-guide.html#veneer-prices"'));
  const date = graph.find(item => item['@type'] === 'WebPage').dateModified;
  assert.ok(read('sitemap.xml').includes('price-guide.html</loc><lastmod>' + date + '</lastmod>'));
});
