import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8');
const site = 'https://lofiesthetic.com';
const sitemap = read('sitemap.xml').split('<url>').slice(1).map(entry => entry.split('</url>')[0]);
const graph = html => JSON.parse(html.match(/<script type="application\/ld\+json">([\s\S]+?)<\/script>/)[1])['@graph'];

for (const [slug, en, ko, rows] of [['kim', 'Dr. Ryan Kim', '김대웅', 8], ['chung', 'Dr. Joey Chung', '정주현', 7]]) {
  const paths = { en: '/meetdr' + slug + '.html', ko: '/meetdr' + slug + '-ko.html' };
  for (const [lang, path] of Object.entries(paths)) {
    test(path + ' has a visible, linked and crawlable profile in the right language', () => {
      const html = read(path.slice(1));
      const body = html.split('<main>')[1].split('</main>')[0];
      const home = read(lang === 'ko' ? 'index.html' : 'english/index.html');
      const [page, clinic] = graph(html);
      const person = page.mainEntity;
      assert.equal(page['@type'], 'ProfilePage');
      assert.equal(page.inLanguage, lang);
      assert.equal(person['@type'], 'Person');
      assert.equal(person.name, lang === 'ko' ? ko : en);
      assert.equal(person.worksFor['@id'], clinic['@id']);
      assert.equal(person.url, site + path);
      assert.equal(page.url, person.url);
      const employee = graph(home)[0].employee.find(p => p['@id'] === person['@id']);
      assert.equal(employee.url, page.url);
      assert.equal(employee.name, person.name);
      assert.deepEqual(employee.alumniOf, person.alumniOf);
      assert.ok(home.includes('class="doctor-profile-link" href="' + path + '"'));
      assert.ok(body.includes(ko) && body.includes(en) && body.includes(clinic.name));
      assert.equal(body.match(/class="year"/g).length, rows);
      assert.equal(person.alumniOf.length, slug === 'kim' ? 1 : 3);
      for (const school of person.alumniOf) assert.ok(body.includes(school.name), school.name);
      assert.doesNotMatch(html, /noindex|nosnippet|nofollow|max-snippet:0/i);
      assert.deepEqual([...html.matchAll(/rel="canonical" href="([^"]+)"/g)].map(m => m[1]), [page.url]);
      const entries = sitemap.filter(entry => entry.includes('<loc>' + page.url + '</loc>'));
      assert.equal(entries.length, 1);
      assert.ok(entries[0].includes('<lastmod>' + page.dateModified + '</lastmod>'));
      for (const [code, url] of Object.entries({ ...paths, 'x-default': paths.en })) {
        const pair = 'hreflang="' + code + '" href="' + site + url + '"';
        assert.ok(html.includes(pair) && entries[0].includes(pair));
      }
      assert.ok(html.includes('href="' + paths[lang === 'en' ? 'ko' : 'en'] + '"'));
    });
  }
}
