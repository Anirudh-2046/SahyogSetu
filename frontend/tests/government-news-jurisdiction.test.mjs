import test from 'node:test';
import assert from 'node:assert/strict';
import newsService from '../src/services/newsService.ts';

function makeRawNews(id, jurisdiction) {
  return {
    news_id: id,
    headline: { en: id },
    summary: { en: `${id} summary` },
    issuing_department: `${jurisdiction} department`,
    source_name: `${jurisdiction} source`,
    source_type: 'official_government',
    source_url: `https://example.gov/${id}`,
    publication_date: '2026-01-01',
    jurisdiction,
    category: 'cooperation',
  };
}

function setBaseUrl(baseUrl) {
  const original = newsService.getConfiguredBaseUrl;
  newsService.getConfiguredBaseUrl = () => baseUrl;
  return () => {
    newsService.getConfiguredBaseUrl = original;
  };
}

function jsonResponse(body) {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

test('live all-jurisdiction results exclude Haryana and preserve active jurisdictions', async () => {
  const previousFetch = globalThis.fetch;
  const restoreBaseUrl = setBaseUrl('https://api.example');
  globalThis.fetch = async () => jsonResponse({
    totalAvailable: 4,
    items: [
      makeRawNews('haryana-live', 'haryana'),
      makeRawNews('central-live', 'central'),
      makeRawNews('punjab-live', 'punjab'),
      makeRawNews('jk-live', 'jk'),
    ],
  });

  try {
    const result = await newsService.getNews('all');
    assert.deepEqual(result.items.map((item) => item.id).sort(), [
      'central-live', 'jk-live', 'punjab-live',
    ]);
    assert.equal(result.totalAvailable, 3);
    assert.ok(result.items.every((item) => item.jurisdiction !== 'haryana'));
  } finally {
    globalThis.fetch = previousFetch;
    restoreBaseUrl();
  }
});

test('all fetches later pages before filtering so Haryana cannot crowd out active updates', async () => {
  const previousFetch = globalThis.fetch;
  const restoreBaseUrl = setBaseUrl('https://api.example');
  const firstPage = Array.from({ length: 97 }, (_, index) => makeRawNews(`haryana-${index}`, 'haryana'));
  firstPage.push(
    makeRawNews('central-page-one', 'central'),
    makeRawNews('punjab-page-one', 'punjab'),
    makeRawNews('haryana-page-one', 'haryana'),
  );
  const calls = [];
  globalThis.fetch = async (input) => {
    const url = new URL(input);
    calls.push(Number(url.searchParams.get('offset')));
    if (url.searchParams.get('offset') === '0') {
      return jsonResponse({ totalAvailable: 101, items: firstPage });
    }
    return jsonResponse({ totalAvailable: 101, items: [makeRawNews('jk-page-two', 'jk')] });
  };

  try {
    const result = await newsService.getNews('all');
    assert.deepEqual(calls, [0, 100]);
    assert.deepEqual(result.items.map((item) => item.id).sort(), [
      'central-page-one', 'jk-page-two', 'punjab-page-one',
    ]);
  } finally {
    globalThis.fetch = previousFetch;
    restoreBaseUrl();
  }
});

test('static fallback excludes Haryana while retaining Central, Punjab, and J&K updates', async () => {
  const restoreBaseUrl = setBaseUrl('');
  try {
    const result = await newsService.getNews('all');
    assert.ok(result.items.length > 0);
    assert.ok(result.items.every((item) => item.jurisdiction !== 'haryana'));
    assert.ok(result.items.some((item) => item.jurisdiction === 'central'));
    assert.ok(result.items.some((item) => item.jurisdiction === 'punjab'));
    assert.ok(result.items.some((item) => item.jurisdiction === 'jk'));
  } finally {
    restoreBaseUrl();
  }
});

test('explicit Haryana jurisdiction remains available in the static fallback', async () => {
  const restoreBaseUrl = setBaseUrl('');
  try {
    const result = await newsService.getNews('haryana');
    assert.ok(result.items.some((item) => item.jurisdiction === 'haryana'));
  } finally {
    restoreBaseUrl();
  }
});
