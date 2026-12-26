import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8');
const root = 'https://lofiesthetic.com/';
const home = read('english/index.html');
const guide = read('english-dentist-seoul.html');
const sitemap = read('sitemap.xml');
const schema = html => JSON.parse(html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)[1]);
const [clinic, , page] = schema(home)['@graph'];
const services = ['lofi-lab-en.html', 'dental-implants-seoul.html', 'teeth-whitening-seoul.html'];

test('English visit and treatment pages share canonical, title and sitemap revision with structured data', () => {
  for (const file of ['', 'english-dentist-seoul.html', ...services]) {
    const html = file ? read(file) : home;
    const data = file ? schema(html) : page;
    const url = root + file;
    assert.equal(data.mainEntityOfPage || data.url, url);
    assert.deepEqual([...html.matchAll(/<link rel="canonical" href="([^"]+)"/g)].map(m => m[1]), [url]);
    assert.ok(html.includes('property="og:url" content="' + url + '"'));
    assert.ok(html.includes('content="' + data.description + '"'));
    assert.doesNotMatch(html, /<meta[^>]+(?:noindex|nosnippet|max-snippet:0)/i);
    const title = html.match(/<title>([^<]+)<\/title>/)[1];
    assert.ok(title.includes(data.headline || data.name));
    assert.ok(html.includes('property="og:title" content="' + title + '"'));
    const entries = sitemap.split('<url>').filter(entry => entry.includes('<loc>' + url + '</loc>'));
    assert.equal(entries.length, 1);
    assert.ok(entries[0].includes('<lastmod>' + data.dateModified + '</lastmod>'));
    assert.match(html.split('<main>')[1], /Dr\. Ryan Kim/);
    assert.match(html, /href="\/reservation\/(?:index\.html)?"/);
  }
});

test('English consultation explains who, location, hours, confirmation and treatment fees', () => {
  const dentist = schema(guide).mainEntity;
  for (const field of ['@id', 'address', 'employee', 'openingHours', 'telephone'])
    assert.deepEqual(dentist[field], clinic[field]);
  assert.deepEqual(dentist.employee.map(person => person.name), ['Dr. Ryan Kim', 'Dr. Joey Chung']);
  for (const person of dentist.employee) assert.equal(person.knowsLanguage, 'en');
  assert.ok(home.includes('id="ryan-name"'));
  assert.ok(guide.includes('Exit 4 of Apgujeong Station'));
  assert.ok(guide.includes('verify your email'));
  assert.ok(guide.includes('clinic confirms'));
  for (const file of services) {
    const html = read(file);
    assert.ok(home.includes('href="/' + file + '"'));
    assert.ok(guide.includes('href="/' + file + '"'));
    assert.ok(html.includes('href="/english-dentist-seoul.html"'));
    assert.ok(html.includes('href="/meetdrkim.html"'));
    assert.equal(schema(html).about.provider['@id'], clinic['@id']);
    assert.equal(schema(html).publisher['@id'], clinic['@id']);
    const anchor = html.match(/href="\/price-guide.html#([^"]+)"/)[1];
    assert.ok(read('price-guide.html').includes('id="' + anchor + '"'));
  }
});
