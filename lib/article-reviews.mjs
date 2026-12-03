import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

const reviewers = [
  { key: 'ryan', en: 'Dr. Ryan Kim', ko: '김대웅', anchor: 'ryan-name' },
  { key: 'joey', en: 'Dr. Joey Chung', ko: '정주현', anchor: 'joey-name' },
];

export function editionDigest(url, body, description, media) {
  const hash = createHash('sha256');
  hash.update(JSON.stringify([url, body.replaceAll('\r\n', '\n'), description]));
  for (const file of media) hash.update(createHash('sha256').update(readFileSync(file)).digest());
  return hash.digest('hex');
}

export function reviewForEdition(url, digest, ledger, lang) {
  const origin = 'https://lofiesthetic.com';
  const record = ledger[url]?.[digest];
  const people = reviewers.map(doctor => {
    if (!record?.reviewers?.[doctor.key]?.trim()) {
      throw new Error(`Missing review by ${doctor.en}: ${url} (${digest})`);
    }
    const profile = lang === 'en' ? '/#' : '/korean#';
    return { '@type': 'Person', '@id': origin + '/#' + doctor.anchor, name: doctor[lang],
      url: origin + profile + doctor.anchor };
  });
  const links = people.map(person => {
    const text = lang === 'en' ? 'Reviewed by ' + person.name : person.name + ' 원장';
    return `<a href="${person.url}">${text}</a>`;
  });
  const credit = lang === 'en' ? links.join(' · ') : '의학적 검토: ' + links.join(' · ');
  return {
    html: `<p class="journal-meta journal-reviews">${credit}</p>`,
    page: { '@type': 'MedicalWebPage', '@id': origin + url, url: origin + url, inLanguage: lang, reviewedBy: people },
  };
}
