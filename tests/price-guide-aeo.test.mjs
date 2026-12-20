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
    [[100000,150000],[100000,150000]], [[400000,500000],[400000,500000]],
    [[200000,450000],[200000,450000]], [[700000,900000],[700000,900000]],
    [[20000],[80000,100000]], [[80000],[300000]]
  ].flat();
  assert.equal(catalog.itemListElement.length, 16);
  assert.equal(new Set(catalog.itemListElement.map(offer => offer['@id'])).size, 16);
  catalog.itemListElement.forEach((offer, index) => {
    const price = offer.priceSpecification;
    assert.deepEqual(price.price === undefined ? [price.minPrice,price.maxPrice] : [price.price], expected[index]);
    assert.equal(price.priceCurrency, 'KRW');
    assert.equal(price.valueAddedTaxIncluded, undefined);
    assert.match(offer.name, index % 2 === 0 ? /with active NHIS/ : /without NHIS/);
    assert.match(offer.description, /does not mean all listed services are insured/);
    const units = ['Per visit','Per 15-minute cycle','Per tooth','Per tooth','Per tooth','Per tooth','Per tooth','Per tooth for the full course of treatment'];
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
  assert.match(html, /<time datetime="2026-12-17">/);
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
  for (const range of ['₩200,000–₩450,000 per tooth']) {
    assert.ok(summary.includes(range));
    assert.ok(veneers.includes(range));
  }
  for (const page of [html.slice(html.indexOf('<main>')), veneers]) {
    assert.match(page, /Rosetta[^<]*₩300,000 per tooth/);
    assert.ok(page.includes('with or without Korean National Health Insurance'));
    assert.doesNotMatch(page, /₩400,000–₩700,000|visiting from abroad/);
  }
  assert.ok(whitening.includes('href="/price-guide.html#price-inclusions"'));
  assert.ok(veneers.includes('href="/price-guide.html#veneer-prices"'));
  const date = graph.find(item => item['@type'] === 'WebPage').dateModified;
  assert.ok(read('sitemap.xml').includes('price-guide.html</loc><lastmod>' + date + '</lastmod>'));
});

test('both tables and their structured fees agree for each treatment and insurance column', () => {
  for (const lang of ['en', 'ko']) {
    const page = lang === 'en' ? html : fs.readFileSync(new URL('price-guide-ko.html', root), 'utf8');
    const data = JSON.parse(page.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)[1])['@graph'];
    const offers = data.find(x => x['@type'] === 'OfferCatalog').itemListElement;
    const rows = [...page.matchAll(/<tr id="([^"]+)">(.+?)<\/tr>/g)];
    assert.equal(rows.length, 8);
    assert.equal(offers.length, 16);
    assert.doesNotMatch(page, /root-canal-fee|root-canal-offer|240,000–₩500,000|24만~50만/);
    for (const [, id, row] of rows) {
      const columns = [...row.matchAll(/<td>(.*?)<\/td>/g)].map(m => m[1].replace(/<[^>]+>/g, ''));
      assert.equal(columns.length, 2);
      const pair = offers.filter(x => x.itemOffered.identifier === id);
      assert.equal(pair.length, 2);
      const expected = catalog.itemListElement.filter(x => x.itemOffered.identifier === id);
      for (const [j, offer] of pair.entries()) {
        const spec = offer.priceSpecification;
        const amountsFor = p => p.price === undefined ? [p.minPrice, p.maxPrice] : [p.price];
        const amounts = amountsFor(spec);
        assert.deepEqual(amounts, amountsFor(expected[j].priceSpecification));
        assert.equal(spec.priceCurrency, 'KRW');
        const approximate = j === 0 && (id === 'root-canal' ||
          (lang === 'en' && ['checkup-cleaning', 'extraction'].includes(id)));
        assert.equal(!!spec.name, approximate);
        const prefix = approximate ? (lang === 'en' ? 'Around ' : '약 ') : '';
        assert.equal(columns[j], prefix + amounts.map(n => '₩' + n.toLocaleString('en-US')).join('–'));
        assert.ok(offer.url.endsWith('#' + id));
        assert.ok(row.includes(offer.itemOffered.description));
      }
    }
  }
});

test('English visit guide qualifies only the insured checkup price', () => {
  const visit = fs.readFileSync(new URL('english-dentist-seoul.html', root), 'utf8');
  assert.ok(visit.includes('the fee is <strong>around ₩26,000</strong>'));
  assert.ok(visit.includes('the fee is <strong>₩80,000 per visit</strong>'));
});
