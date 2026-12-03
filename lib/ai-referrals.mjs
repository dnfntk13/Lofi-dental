import { inInsightsRange } from './insights-range.mjs';
import { organicEventKind } from './instagram-organic.mjs';

// Only product hosts identify a referrer. Short product names are allowed in utm_source.
const providers = [
  ['ChatGPT', ['chatgpt.com', 'chat.openai.com'], ['chatgpt', 'openai']],
  ['Perplexity', ['perplexity.ai'], ['perplexity']],
  ['Claude', ['claude.ai'], ['claude']],
  ['Gemini', ['gemini.google.com', 'bard.google.com'], ['gemini', 'bard']],
  ['Copilot', ['copilot.microsoft.com'], ['copilot']],
  ['Grok', ['grok.com'], ['grok']],
  ['DeepSeek', ['chat.deepseek.com'], ['deepseek']],
  ['Le Chat', ['chat.mistral.ai'], ['mistral', 'le chat']],
  ['NotebookLM', ['notebooklm.google.com'], ['notebooklm']],
  ['You.com', ['you.com'], []],
  ['Poe', ['poe.com'], ['poe']],
  ['Meta AI', ['meta.ai'], ['meta ai']],
];

function hostProvider(value) {
  const host = String(value || '').trim().toLowerCase().replace(/\.$/, '');
  return providers.find(([, domains]) => domains.some(domain => host === domain || host.endsWith('.' + domain)))?.[0];
}

function tagProvider(value) {
  const tag = String(value || '').trim().toLowerCase();
  return hostProvider(tag) || providers.find(([, , names]) => names.includes(tag))?.[0];
}

export function summarizeAiReferrals(events, records, range) {
  const rows = new Map();
  const totals = { referredViews: 0, taggedViews: 0, bookingRequests: 0 };
  function increment(provider, metric) {
    if (!provider) return;
    if (!rows.has(provider)) rows.set(provider, { provider, referredViews: 0, taggedViews: 0, bookingRequests: 0 });
    rows.get(provider)[metric]++;
    totals[metric]++;
  }
  for (const event of events) {
    if (event.kind === 'booking_funnel' || organicEventKind(event) === 'qa' || !inInsightsRange(event, range)) continue;
    const host = event.externalReferrerSite || (URL.canParse(event.referrer) && new URL(event.referrer).hostname);
    const provider = hostProvider(host);
    if (provider) increment(provider, 'referredViews');
    else increment(tagProvider(event.campaign?.source), 'taggedViews');
  }
  for (const record of records) {
    if (record.measurement?.event !== 'booking_request' || !inInsightsRange({ createdAt: record.createdAt }, range)) continue;
    const source = record.acquisition;
    increment(hostProvider(source?.referrerHost) || tagProvider(source?.source), 'bookingRequests');
  }
  return { ...totals, providers: [...rows.values()].sort((a, b) => a.provider.localeCompare(b.provider)) };
}
