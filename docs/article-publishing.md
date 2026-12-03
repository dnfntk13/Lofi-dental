# Article publishing and measurement

## Build

Run `npm run build:articles` after editing the bilingual content in `content/`.
Commit both the sources and generated HTML. Render serves the checked-in HTML;
there is no runtime dependency on an article rendering service.

- `articles.mjs`: five treatment articles and the editorial update date.
- `article-answers.mjs`: direct answers, comparisons and FAQs for those articles.
- `visit-articles.mjs`: English consultation and Andaz location guides.
- `tools/build-articles.mjs`: 14 article pages, two indexes, homepage cards,
  contextual treatment-page links and sitemap entries.

The generator replaces marked sections and must produce identical files on a
second run. It leaves unrelated homepage content and sitemap entries intact.
Canonical URLs and reciprocal English/Korean hreflang references use the public
domain. Article text, tables, questions and links are present in initial HTML.

## Editorial checks

Keep each article focused on a distinct patient question. Give the direct answer
before the photo, then explanation, a useful table, visible FAQs, sources and a
consultation link. Use verified local details and natural treatment terminology.
Do not add prices, guaranteed outcomes, invented visit durations or hotel
partnership claims. Keep personal or patient details out of these files.

The clinic publishes each article. Before publishing a new article or revising
one, show the final language edition, illustrations and sources to both Dr. Ryan
Kim and Dr. Joey Chung. Record each doctor's actual confirmation for that edition
in the clinic's private editorial record. The director confirmed both doctors'
reviews of all 14 existing editions on 2026-12-03. Their review dates were not
provided. Keep the actual review date distinct from confirmation and release dates.

1. Run `node tools/build-articles.mjs --review-list` to list each canonical URL,
   title and SHA-256 digest. Share the final copy with its matching digest.
2. After both reviews, append the digest under its URL in
   `content/article-reviews.json`. Set `reviewers.ryan` and `reviewers.joey` to
   identifiers for the private evidence and `creditPublishedOn` to the public
   credit's release date. Keep earlier records. Never copy a previous approval to
   a new digest or infer approval for a translation.
3. Run `npm run build:articles` and `npm run check:articles`. The checks cover the
   edition text, linked sources and local article images, including visit cards.
   The renderer uses the same two profile identities for the visible credits and
   the web page's structured data. The install and Pages deployment checks reject
   missing approvals and hand-edited article HTML. Keep generated pages in the
   same release as the approval records.

## Pair a visit card with its article

The [English first-visit article](https://lofiesthetic.com/articles/english-dental-consultation-seoul.html#comparison)
has a downloadable card. Its three steps (request, confirm, find the clinic)
appear as selectable HTML at the same URL. The QR opens the canonical article,
where patients can check the details and request a visit. The English share
preview uses the same card. When changing the steps or address, update the
table and image together and scan the exported QR. Use the canonical article
link in the caption when a channel supports links.

For another article, start with one question and give the answer before the
photo. Select the facts that affect the patient's next decision. Dentique's
[clinic profile](https://www.gangnam.dental/about) shows where to look for provider,
language and access information. [MEDID](https://www.medidkorea.com/) separates
planning steps and cost questions. Verify the clinic's own answers with its
published sources. Link to the established service guide for broader questions.
See Google's [image guidance](https://developers.google.com/search/docs/appearance/google-images)
and [AI search guidance](https://developers.google.com/search/docs/appearance/ai-features).

## Validation before deployment

- Check all generated routes, links, assets and fragment targets.
- Verify one H1 and canonical, valid JSON-LD and unique IDs per article.
- Check the sitemap and language alternates.
- Inspect a comparison table and Korean article at mobile width; tables may
  scroll internally, but the page should not overflow horizontally.
- Run `node --test tests/booking-funnel.test.mjs tests/booking-attribution.test.mjs`.
- Rebuild twice and confirm that the second run produces no changes.
- After deployment, verify the public article pages and sitemap from the server.

## Measurement interpretation

For non-branded searches such as “English-speaking dentist in Seoul,” the goal
is for Google AI Mode to name **Lofi Esthetic Dentistry** among its recommended
clinics. “Well-Reviewed English-Speaking Clinics” is an example list heading.
In the existing search review, record whether the answer lists the clinic by
name. Track source citations, map cards and referral visits separately.

When updating the English homepage or visit guides, verify who provides
consultations in English, the street address, floor, directions and appointment
request link against the clinic's public information. Keep review or ranking
claims out of patient copy unless independently substantiated.

The existing acquisition metadata stores a sanitized landing path for up to
24 hours. New booking-funnel events retain that path. Admin Insights shows
`Entry page` counts, and authenticated `GET /api/admin/traffic` returns them in
`bookingFunnel.byLandingPath`. Existing events without a recorded path remain
`unknown`; do not infer or backfill their source.

Counts are unique browser sessions at each funnel step, not unique patients.
`accepted` means a booking request reached the server; it is not confirmation by
the clinic. An article entry path measures attributed requests, not everyone who
read an article later in their visit, and does not establish causality.

Store analytics exports and baseline attempts outside the repository. Compare
equal completed date ranges after publication. Separate article entry requests,
organic search traffic and AI referrals where identifiable. Missing referrers
remain unattributed. Site analytics cannot measure all AI answer citations.

With an authorized Search Console or Bing Webmaster Tools session, verify the
existing property and sitemap, inspect sample article URLs, and record available
impressions/clicks or citation metrics with dates. Do not report an unverified
indexing request as successful indexing, or claim rankings from content changes.
Later trend reviews require accumulated data; this change creates no automation.

References:
- https://developers.google.com/search/docs/appearance/ai-features
- https://www.bing.com/webmasters/help/ai-performance-9f8e7d6c
