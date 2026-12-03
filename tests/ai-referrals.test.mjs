import test from 'node:test';
import assert from 'node:assert/strict';
import { summarizeAiReferrals } from '../lib/ai-referrals.mjs';

test('uses full period records, separates tagged views, and credits each request once', () => {
  const range = { from: '2026-11-22', to: '2026-11-22' };
  const timestamp = '2026-11-21T15:00:00Z';
  const events = [
    { referrer: 'https://chatgpt.com/', campaign: { source: 'ChatGPT' } },
    { externalReferrerSite: 'www.perplexity.ai' },
    { campaign: { source: 'chatgpt.com' } },
    { referrer: 'https://www.google.com/search?q=gemini' },
    { referrer: 'https://chatgpt.com.example.org/' },
    { referrer: 'invalid referrer' },
    { kind: 'booking_funnel', campaign: { source: 'perplexity' } },
    { timestamp: '2026-11-22T15:00:00Z', campaign: { source: 'chatgpt' } },
  ].map(event => ({ timestamp, ...event }));
  const booking = { createdAt: timestamp, measurement: { event: 'booking_request' }, acquisition: { source: 'chatgpt.com' } };
  const records = [booking, { ...booking, measurement: null }, { ...booking, createdAt: '2026-11-21T14:59:59Z' }];
  assert.deepEqual(summarizeAiReferrals(events, records, range), {
    referredViews: 2, taggedViews: 1, bookingRequests: 1,
    providers: [
      { provider: 'ChatGPT', referredViews: 1, taggedViews: 1, bookingRequests: 1 },
      { provider: 'Perplexity', referredViews: 1, taggedViews: 0, bookingRequests: 0 },
    ],
  });
});
