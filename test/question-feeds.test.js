import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ALL_GAMES } from '../src/games/index.js';
import { createQuestionFeeds, parseTrivia, parseWords, parseWouldYouRather, QUESTION_URLS } from '../src/services/questionFeeds.js';

const sample = {
  type: 'multiple', question: 'What%20color%20is%20a%20ripe%20banana%3F', correct_answer: 'Yellow',
  incorrect_answers: ['Blue', 'Green', 'Purple'],
};
const json = (obj) => new Response(JSON.stringify(obj));

test('online question format is validated before Discord sees it', () => {
  const [q] = parseTrivia({ response_code: 0, results: [
    sample, { ...sample, question: '%40everyone' }, { ...sample, question: '%' },
    { ...sample, incorrect_answers: ['Yellow', 'Green', 'Purple'] },
  ] });
  assert.equal(q.question, 'What color is a ripe banana?');
  assert.equal(parseTrivia({ response_code: 5 }).length, 0);
  assert.deepEqual(parseWouldYouRather({ question: 'Would you rather fly or breathe underwater?' }), [{ a: 'fly', b: 'breathe underwater' }]);
  assert.deepEqual(parseWouldYouRather({ question: 'Would you rather fly or walk or run?' }), []);
  assert.deepEqual(parseWouldYouRather({ question: 'Would you rather read a book or click https://example.com?' }), []);
  assert.deepEqual(parseWords('apple\napple\nlevel\nbird\nx\nnot word\nwhore\nrape'), ['apple', 'bird']);
});

test('a simultaneous fetch is shared, and fresh questions are not repeated', async () => {
  let clock = 0;
  let calls = 0;
  const feeds = createQuestionFeeds({
    now: () => clock,
    random: () => 0,
    fetchImpl: async (url) => {
      calls++;
      assert.equal(url, QUESTION_URLS.trivia);
      return json({ response_code: 0, results: [sample, sample] });
    },
  });
  await Promise.all([feeds.refill('trivia'), feeds.refill('trivia')]);
  assert.equal(calls, 1);
  assert.ok(feeds.take('trivia'));
  assert.equal(feeds.take('trivia'), undefined);
  clock += 10_001;
  await feeds.refill('trivia');
  assert.equal(calls, 2);
  assert.equal(feeds.take('trivia'), undefined);
});

test('internet feed failures allow immediate offline games and retry later', async () => {
  let calls = 0;
  let clock = 0;
  const feeds = createQuestionFeeds({ now: () => clock, fetchImpl: async () => {
    calls++;
    throw new Error('offline');
  } });
  const first = feeds.take('trivia');
  assert.equal(first, undefined);
  assert.equal(ALL_GAMES.trivia.build(first).online, false);
  await feeds.refill('trivia');
  clock += 30_000;
  await feeds.refill('trivia');
  assert.equal(calls, 1);
  clock += 30_000;
  await feeds.refill('trivia');
  assert.equal(calls, 2);
});

test('the three new sources feed existing game builders and preserve answers', async () => {
  const feeds = createQuestionFeeds({ random: () => 0, fetchImpl: async (url) => {
    if (url === QUESTION_URLS.trivia) return json({ response_code: 0, results: [sample] });
    if (url === QUESTION_URLS.wouldYouRather) return json({ question: 'Would you rather fly or breathe underwater?' });
    if (url === QUESTION_URLS.wordBackwards) return new Response('apple\nbird\n');
    assert.fail(`Unexpected request to ${url}`);
  } });
  for (const key of Object.keys(QUESTION_URLS)) await feeds.refill(key);

  const trivia = ALL_GAMES.trivia.build(feeds.take('trivia'));
  assert.equal(trivia.options[trivia.correctIndex], 'Yellow');
  assert.match(ALL_GAMES.trivia.embed(trivia).toJSON().description, /Open Trivia DB/);

  const wyr = ALL_GAMES.wouldYouRather.build(feeds.take('wouldYouRather'));
  assert.deepEqual([wyr.optionA, wyr.optionB], ['fly', 'breathe underwater']);
  assert.match(ALL_GAMES.wouldYouRather.embed(wyr).toJSON().footer.text, /Dumb APIs/);

  const word = ALL_GAMES.wordBackwards.build(feeds.take('wordBackwards'));
  assert.equal(word.answer, 'elppa');
  assert.match(ALL_GAMES.wordBackwards.embed(word).toJSON().footer.text, /word list/);

  for (const key of ['math', 'numberSequence', 'colorPicker', 'buttonRace', 'flag']) {
    assert.equal(feeds.take(key), undefined);
    assert.ok(ALL_GAMES[key].build());
  }
});
