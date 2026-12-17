import test from 'node:test';
import assert from 'node:assert/strict';
import { createQuickGameFreshQuestions } from '../src/services/quickGameFreshQuestions.js';

const TIME = Date.parse('2026-12-16T19:00:00Z'); // 17 December in India.
const source = 'https://en.wikipedia.org/wiki/Example_Museum_(Example)';
const statement = 'The city opened a new museum to share its century-old collection of paintings with the public.';
const event = (overrides = {}) => ({
  year: 1888,
  text: statement,
  pages: [{ content_urls: { desktop: { page: source } } }],
  ...overrides,
});
const feed = (...entries) => ({ selected: entries });
const answer = text => ({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text }] } }] });
const jsonRes = json => ({ ok: true, json: async () => json });

test('unset or whitespace-only key disables all enrichment requests', async () => {
  const fresh = createQuickGameFreshQuestions({ apiKey: '   ', fetchFn: () => assert.fail('No network expected') });
  await fresh.refill();
  assert.equal(fresh.take(), undefined);
});

test('shared prefetch uses the India date, private auth header, and a validated answer and source', async () => {
  const calls = [];
  const fake = async (url, options) => {
    calls.push({ url, options });
    return jsonRes(calls.length === 1 ? feed(event({ text: statement + ' Admission was free.' })) : answer(statement));
  };
  const fresh = createQuickGameFreshQuestions({ apiKey: 'abc123', fetchFn: fake, now: () => TIME, random: () => 0.4 });
  await Promise.all([fresh.refill(), fresh.refill(), fresh.refill()]);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].url, 'https://en.wikipedia.org/api/rest_v1/feed/onthisday/selected/12/17');
  assert.equal(calls[0].options.redirect, 'error');
  assert.equal(calls[0].options.headers['x-goog-api-key'], undefined);
  assert.equal(calls[1].url, 'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.1-flash-lite:generateContent');
  assert.equal(calls[1].options.headers['x-goog-api-key'], 'abc123');
  assert.doesNotMatch(calls[1].options.body, /abc123|1888/);
  assert.equal(JSON.parse(calls[1].options.body).tools, undefined);
  const round = fresh.take();
  assert.equal(round.id, 'riddle');
  assert.match(round.prompt, /17 December/);
  assert.match(round.prompt, /museum/);
  assert.doesNotMatch(round.prompt, /Admission was free|1888/);
  assert.equal(new Set(round.choices).size, 4);
  assert.equal(round.choices[round.correctIndex], '1888');
  assert.equal(round.solution, '1888');
  assert.equal(round.sourceUrl, 'https://en.wikipedia.org/wiki/Example_Museum_%28Example%29');
  assert.match(round.sourceCredit, /Wikipedia/);
  await fresh.refill();
  assert.equal(calls.length, 2, 'a busy session should not trigger another round of requests');
});

test('filters spoiler years, violent or unsuitable statements, and forged source links; model cannot invent facts', async () => {
  let calls = 0;
  const fresh = createQuickGameFreshQuestions({
    apiKey: 'abc123', now: () => TIME,
    fetchFn: async () => jsonRes(++calls === 1 ? feed(
      event({ text: 'The first museum in the area was opened in 1888.' }),
      event({ text: 'An attack on the museum wounded several people.' }),
      event({ text: 'The museum opened its largest gallery in town; see @everyone for details.' }),
      event({ pages: [{ content_urls: { desktop: { page: 'https://en.wikipedia.org.attacker.example/wiki/Museum' } } }] }),
      event(),
    ) : answer('A visiting inventor opened a television studio.')),
  });
  await fresh.refill();
  const round = fresh.take();
  assert.match(round.prompt, /museum/);
  assert.doesNotMatch(round.prompt, /television|wounded|@everyone/);
  assert.equal(fresh.take(), undefined);
});

test('a timed-out provider is aborted and cooled down, and date rollover discards previous questions', async () => {
  let clock = TIME;
  const calls = [];
  const fetchFn = async (url, { signal }) => {
    calls.push({ url, signal });
    if (calls.length === 1) return new Promise(() => {});
    if (url.startsWith('https://generativelanguage.googleapis.com')) throw new Error('API key unavailable');
    return jsonRes(feed(event()));
  };
  const fresh = createQuickGameFreshQuestions({
    apiKey: 'abc123', now: () => clock, fetchFn, wikiTimeoutMs: 10, cooldownMs: 60_000,
  });
  await fresh.refill();
  assert.equal(calls[0].signal.aborted, true);
  assert.equal(fresh.take(), undefined);
  await fresh.refill();
  assert.equal(calls.length, 1);
  clock += 60_001;
  await fresh.refill();
  assert.equal(calls.length, 3);
  clock += 24 * 60 * 60_000;
  assert.equal(fresh.take(), undefined);
  await fresh.refill();
  assert.match(calls[3].url, /12\/18$/);
  assert.match(fresh.take().prompt, /18 December/);
});
