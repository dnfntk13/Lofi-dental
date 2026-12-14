import fs from 'node:fs';
import { fees, questions, reviewed, rootCanal } from '../content/public-prices.mjs';

const origin = 'https://lofiesthetic.com';
const paths = { en: '/price-guide.html', ko: '/price-guide-ko.html' };
const clinic = { '@id': origin + '/#clinic' };
const escape = text => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('"', '&quot;');
const copy = {
  en: {
    modified: '2026-12-14', brand: 'lofi esthetic dentistry', title: 'Dental treatment prices in Seoul', home: 'Home', homePath: '/', switch: '한국어',
    intro: 'Compare teeth whitening prices per 15-minute cycle and veneer prices per tooth at lofi esthetic dentistry in Seoul, with examples and fees by insurance status.',
    table: 'Treatment fees', treatment: 'Treatment', insured: 'With active KNHI', uninsured: 'Without Korean National Health Insurance', date: 'Fees reviewed', money: 'Korean won (KRW)',
    conditions: 'Fees are in Korean won. Active Korean National Health Insurance enrollment does not mean all listed services are insured. Your clinic estimate confirms eligible coverage, included treatment, any additional procedures and applicable taxes. We waive the 10% VAT for whitening.',
    more: 'Fees and what they include', book: 'Request a consultation', bookPath: '/reservation/', skip: 'Skip to prices',
    related: [['Checkup and cleaning', '/english-dentist-seoul.html#checkup-cleaning'], ['Dental implants', '/dental-implants-seoul.html'], ['Veneer materials', '/lofi-lab-en.html'], ['Veneers and existing crowns', '/veneers-consultation-seoul.html'], ['Teeth whitening', '/teeth-whitening-seoul.html']]
  },
  ko: {
    brand: '로우파이 치과', title: '진료비 안내', home: '홈', homePath: '/korean', switch: 'English',
    intro: '로우파이 치과의 주요 진료비를 확인하세요. 건강보험 가입 여부에 따른 금액과 치아 1개, 미백 1사이클, 방문 1회 등 진료별 기준을 함께 안내합니다.',
    table: '주요 진료비', treatment: '진료 항목', insured: '건강보험 가입', uninsured: '건강보험 미가입', date: '확인일', money: '대한민국 원(KRW)',
    conditions: '금액은 원화 기준입니다. 건강보험 가입 여부와 항목별 급여 적용 여부는 별도로 확인합니다. 치료 전 견적에서 본인에게 적용되는 급여, 포함 항목, 추가 처치 비용과 세금을 확인하세요. 미백은 10% 부가세를 추가로 받지 않습니다.',
    more: '진료별 비용과 포함 항목', book: '상담 예약하기', bookPath: '/reservation/?lang=ko', skip: '진료비 표로 이동',
    related: [['임플란트 방문 안내', '/articles/ko/dental-implant-visits-seoul.html'], ['라미네이트와 미백', '/articles/ko/veneers-or-whitening.html']]
  }
};

function englishPriceSummary() {
  const won = n => '₩' + n.toLocaleString('en-US');
  const [[cycle]] = fees.find(f => f.id === 'whitening').prices;
  const [withInsurance, withoutInsurance] = fees.find(f => f.id === 'veneers').prices.map(pair => pair.map(won).join('–'));
  return `<div class="price-summary">
<section><h2>Teeth whitening</h2><p><strong>${won(cycle)} per 15-minute cycle</strong> with or without Korean National Health Insurance. Two cycles cost ${won(cycle * 2)}. We waive the 10% VAT for whitening.</p><a href="#price-inclusions">See totals for 2–4 cycles</a></section>
<section><h2>Veneers</h2><p><strong>${withInsurance} per tooth</strong> with active Korean National Health Insurance, or <strong>${withoutInsurance} per tooth</strong> without it. Fees vary by material. Check coverage separately.</p><a href="#veneer-prices">Check material and quote details</a></section>
</div>`;
}

for (const [lang, t] of Object.entries(copy)) {
  const i = lang === 'en' ? 0 : 1;
  const alternate = i === 0 ? 'ko' : 'en';
  const url = origin + paths[lang];
  const offers = fees.flatMap(fee => fee.prices.map(([low, high], j) => {
    const enrollment = i === 0 ? ['with active KNHI', 'without KNHI'][j] : [t.insured,t.uninsured][j];
    return {
      '@type': 'Offer', '@id': url + '#' + fee.id + (j === 0 ? '-with-knhi' : '-without-knhi'),
      name: fee.names[i] + ' — ' + enrollment, url: url + '#prices', description: t.conditions, offeredBy: clinic,
      itemOffered: { '@type': 'Service', identifier: fee.id, name: fee.names[i], description: fee.unit[i], provider: clinic },
      priceSpecification: { '@type': 'PriceSpecification', priceCurrency: 'KRW', ...(high === undefined ? {price: low} : {minPrice: low, maxPrice: high}), description: fee.unit[i] + ' · ' + enrollment }
    };
  }));
  const [low, high] = rootCanal.range;
  const range = lang === 'ko'
    ? `${low / 10000}만~${high / 10000}만 원`
    : `₩${low.toLocaleString('en-US')}–₩${high.toLocaleString('en-US')}`;
  offers.push({
    '@type': 'Offer', '@id': url + '#root-canal-offer', url: url + '#root-canal',
    name: rootCanal.names[i], description: rootCanal.unit[i], offeredBy: clinic,
    itemOffered: { '@type': 'Service', identifier: rootCanal.id, name: rootCanal.names[i], description: rootCanal.unit[i], provider: clinic },
    priceSpecification: { '@type': 'PriceSpecification', priceCurrency: 'KRW', minPrice: low, maxPrice: high, description: rootCanal.unit[i] }
  });
  const schema = { '@context': 'https://schema.org', '@graph': [
    { '@type': 'WebPage', '@id': url, name: t.title, url, inLanguage: lang, dateModified: t.modified ?? reviewed, mainEntity: { '@id': url + '#price-catalog' }, about: clinic },
    { '@type': 'Dentist', ...clinic, name: t.brand, url: origin, address: { '@type': 'PostalAddress', streetAddress: '3F, 49 Apgujeong-ro 28-gil', addressLocality: 'Gangnam-gu', addressRegion: 'Seoul', addressCountry: 'KR' }, hasOfferCatalog: { '@id': url + '#price-catalog' } },
    { '@type': 'OfferCatalog', '@id': url + '#price-catalog', name: t.table, description: t.conditions, numberOfItems: offers.length, itemListElement: offers },
    { '@type': 'FAQPage', '@id': url + '#price-questions', inLanguage: lang, mainEntity: questions.map(q => ({ '@type': 'Question', '@id': url + '#' + q.id, name: q[lang][0], acceptedAnswer: { '@type': 'Answer', text: q[lang][1] } })) }
  ] };
  const rows = fees.map(fee => {
    const columns = fee.prices.map(range => '<td>' + range.map(n => '<span>₩' + n.toLocaleString('en-US') + '</span>').join('–<wbr>') + '</td>').join('');
    return '<tr><th scope="row">' + escape(fee.names[i]) + '<small>' + escape(fee.unit[i]) + '</small></th>' + columns + '</tr>';
  });
  const html = `<!doctype html>
<html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${t.title} | ${t.brand}</title><meta name="description" content="${t.intro}"><meta name="robots" content="index, follow">
<link rel="canonical" href="${url}"><link rel="alternate" hreflang="en" href="${origin + paths.en}"><link rel="alternate" hreflang="ko" href="${origin + paths.ko}"><link rel="alternate" hreflang="x-default" href="${origin + paths.en}">
<meta property="og:title" content="${t.title} | ${t.brand}"><meta property="og:description" content="${t.intro}"><meta property="og:url" content="${url}"><meta property="og:type" content="website">
<link rel="stylesheet" href="/assets/price-guide.css?v=${lang === 'en' ? '20261214' : '20261203b'}"><script type="application/ld+json">${JSON.stringify(schema).replaceAll('<','\\u003c')}</script>
</head><body><a class="skip-link" href="#prices">${t.skip}</a><div class="price-page">
<header class="price-header"><a href="${t.homePath}"><img src="/assets/lofi-logo-violet.png" alt="${t.brand}" width="160" height="80"></a><nav><a href="${t.homePath}">${t.home}</a><a href="${paths[alternate]}" lang="${alternate}">${t.switch}</a><a href="${t.bookPath}">${t.book}</a></nav></header>
<main><section class="price-intro"><h1>${t.title}</h1>${lang === 'en' ? '<p class="intro-copy">lofi esthetic dentistry · Apgujeong, Gangnam</p>' : ''}${lang === 'en' ? englishPriceSummary() : `<p class="intro-copy">${t.intro}</p>`}<div class="price-meta"><span>${t.money}</span><span>${t.date} <time datetime="${reviewed}">${reviewed}</time></span></div></section>
<section id="prices"><h2>${t.table}</h2><p class="insurance-label" id="price-notes">${t.conditions}</p>
<div class="price-table-wrap"><table aria-describedby="price-notes"><caption>${t.table}</caption><thead><tr><th scope="col">${t.treatment}</th><th scope="col">${t.insured}</th><th scope="col">${t.uninsured}</th></tr></thead><tbody>
${rows.join('\n')}
</tbody></table></div>
<section id="root-canal" class="root-canal-fee"><h3>${escape(rootCanal.names[i])} <span>${range}</span></h3><p>${escape(rootCanal.unit[i])}</p></section></section>
<section class="price-faq" id="price-questions"><h2>${t.more}</h2>
${questions.map(q => `<details id="${q.id}"${['pinhole-prices','price-inclusions'].includes(q.id) || (lang === 'en' && q.id === 'veneer-prices') ? ' open' : ''}><summary>${escape(q[lang][0])}</summary><p>${escape(q[lang][1])}</p></details>`).join('\n')}
<p class="price-guide-links">${t.related.map(([label,path]) => `<a href="${path}">${label}</a>`).join(' · ')}</p></section>
</main><footer><span>${t.brand}</span><a class="price-button" href="${t.bookPath}">${t.book}</a></footer></div></body></html>\n`;
  const file = new URL('..' + paths[lang], import.meta.url);
  if (process.argv.includes('--check')) {
    if (fs.readFileSync(file, 'utf8').replaceAll('\r\n', '\n') !== html) throw new Error('Run npm run build:prices for ' + paths[lang]);
  } else fs.writeFileSync(file, html);
}
