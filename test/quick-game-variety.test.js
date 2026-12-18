import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  createQuickGamePicker, nightGameChoices, pickNightRounds, QUICK_GAME_RANDOM_ROUNDS,
} from '../src/games/nightGames.js';
import { anagrams, emojiClues, groups, letters, phrases, riddles } from '../src/games/quickGameBank.js';

const seeded = start => {
  let seed = start;
  return () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
};
const sorted = value => [...value.toLowerCase()].sort().join('');

test('curated offline banks have fair choices and no duplicate answer keys', () => {
  assert.ok(anagrams.length >= 30 && letters.length >= 25 && groups.length >= 18);
  for (const items of [emojiClues, phrases, riddles]) {
    assert.ok(items.length >= 25);
    assert.equal(new Set(items.map(([, answer]) => answer.toLowerCase())).size, items.length);
  }
  assert.equal(new Set(groups.flatMap(([, words]) => words.map(word => word.toLowerCase()))).size,
    groups.reduce((total, [, words]) => total + words.length, 0));
  for (const [answer, alternatives] of anagrams) {
    assert.equal(new Set([answer, ...alternatives]).size, 4);
    for (const choice of alternatives) {
      assert.equal(choice.length, answer.length, `${answer} vs ${choice}`);
      assert.notEqual(sorted(choice), sorted(answer), `${answer} vs ${choice}`);
    }
  }
  assert.equal(new Set(letters.map(([mask]) => mask)).size, letters.length);
  for (const [mask, hint, answer, alternatives] of letters) {
    assert.ok(hint);
    assert.equal(new Set([answer, ...alternatives]).size, 4);
    const pattern = new RegExp(`^${mask.replace('_', '[A-Z]')}$`);
    for (const choice of [answer, ...alternatives]) assert.match(choice, pattern);
  }
});

test('random mode has five distinct games and each chosen type generates varied four-choice rounds', () => {
  const random = seeded(24);
  for (let i = 0; i < 100; i++) {
    const rounds = pickNightRounds(random);
    assert.equal(rounds.length, QUICK_GAME_RANDOM_ROUNDS);
    assert.equal(new Set(rounds.map(round => round.id)).size, QUICK_GAME_RANDOM_ROUNDS);
  }

  for (const { id } of nightGameChoices.filter(game => game.id !== 'random')) {
    const samples = Array.from({ length: 500 }, () => {
      const rounds = pickNightRounds(random, id);
      assert.equal(rounds.length, 1);
      return rounds[0];
    });
    for (const { id: actual, choices, correctIndex, solution, prompt, reveal } of samples) {
      assert.equal(actual, id);
      assert.equal(choices.length, 4);
      assert.equal(new Set(choices).size, 4);
      assert.equal(choices[correctIndex], solution);
      assert.ok(choices.every(choice => choice.length <= 80));
      if (id === 'memory') assert.ok(reveal.includes([...solution].join('  ')));
      if (id === 'anagram') assert.notEqual(prompt.split('# ').at(-1), solution.toUpperCase());
    }
    const distinct = new Set(samples.map(round => JSON.stringify([round.prompt, round.reveal, [...round.choices].sort()])));
    assert.ok(distinct.size >= 25, `${id} only generated ${distinct.size} variants`);
  }
});

test('the bounded recent picker avoids rerunning recent clues for each guild independently', () => {
  const make = createQuickGamePicker();
  const random = seeded(47);
  const recent = [];
  for (let i = 0; i < 40; i++) {
    const [{ solution }] = make(random, 'anagram', 'server A');
    assert.ok(!recent.includes(solution));
    recent.push(solution);
    if (recent.length > 6) recent.shift();
  }
  const [first] = make(seeded(47), 'anagram', 'server B');
  assert.equal(first.solution, pickNightRounds(seeded(47), 'anagram')[0].solution);
  assert.equal(make(() => 0.25, 'typing', 'server with fixed RNG').length, 1);
  assert.equal(make(() => 0.25, 'typing', 'server with fixed RNG').length, 1);
});

test('Odd One Out never marks a word that also fits the displayed category as wrong', () => {
  const random = seeded(35);
  const overlaps = {
    metals: ['Mercury'], insects: ['Cricket'], fruit: ['Pepper'],
    'tree species': ['Apple', 'Mango', 'Peach', 'Pear', 'Fig', 'Clove', 'Cinnamon'],
  };
  const seen = new Set();
  for (let i = 0; i < 8000; i++) {
    const [round] = pickNightRounds(random, 'odd');
    const category = round.prompt.match(/belong with (.+)\.$/)[1];
    seen.add(category);
    assert.ok(!overlaps[category]?.includes(round.solution), round.solution + ' also fits ' + category);
    assert.equal(new Set(round.choices).size, 4);
  }
  assert.equal(seen.size, groups.length);
});
