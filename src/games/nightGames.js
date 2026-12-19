import { quickCard } from './quickGameCards.js';
import { anagrams, emojiClues, groups, letters, phrases, riddles, symbolThemes } from './quickGameBank.js';

export const QUICK_GAME_ANSWER_SECONDS = 15;
export const QUICK_GAME_RANDOM_ROUNDS = 5;

function shuffle(items, random) {
  const a = [...items];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
const pick = (items, random) => items[Math.floor(random() * items.length)];

function options(id, title, prompt, values, correct, random, extra = {}) {
  const choices = shuffle(values, random);
  return { id, title, prompt, choices, correctIndex: choices.indexOf(correct), solution: correct, ...extra };
}

function quiz(id, title, prompt, correct, pool, random, extra) {
  const distractors = shuffle([...new Set(pool)].filter(value => value !== correct), random).slice(0, 3);
  return options(id, title, prompt, [correct, ...distractors], correct, random, extra);
}

// Close synonyms and visually similar meanings should never appear beside
// the correct option, even when the original clue technically distinguishes them.
const ambiguousRiddleChoices = [
  ['Light', 'Wind'], ['A towel', 'A sponge'], ['A clock', 'A sundial'], ['A candle', 'Charcoal'],
];
const ambiguousPhraseChoices = [['Agree on the plan', 'Agree with someone']];
// Some words in a different bank are still valid members of the target category.
const alsoBelongs = {
  metals: ['Mercury'],
  insects: ['Cricket'],
  fruit: ['Pepper'],
  'tree species': ['Apple', 'Mango', 'Peach', 'Pear', 'Fig', 'Clove', 'Cinnamon'],
};
const avoidSimilar = (pool, answer, overlaps) =>
  pool.filter(choice => !overlaps.some(group => group.includes(answer) && group.includes(choice)));

const builders = [
  (r) => {
    const [clue, word, textClue] = pick(emojiClues, r);
    return quiz('emoji', 'Emoji Decoder', `Which movie or character do these emojis describe?\n# ${clue}\n**Text clue:** ${textClue}`, word,
      emojiClues.map(([, value]) => value), r, { buttonsPerRow: 2 });
  },
  (r) => {
    const [[category, words], [, distractors]] = shuffle(groups, r);
    const odd = pick(distractors.filter(word => !alsoBelongs[category]?.includes(word)), r);
    return options('odd', 'Odd One Out', `Select the item that does **not** belong with ${category}.`, [...shuffle(words, r).slice(0, 3), odd], odd, r);
  },
  (r) => {
    const code = shuffle('123456789', r).slice(0, 5).join('');
    const digits = [...code];
    // Four close alternatives are possible; use a different subset each time.
    const variants = Array.from({ length: digits.length - 1 }, (_, i) => {
      const moved = [...digits];
      [moved[i], moved[i + 1]] = [moved[i + 1], moved[i]];
      return moved.join('');
    });
    return quiz('memory', 'Memory Flash', 'Which code did you see?', code, variants, r, { reveal: `Memorize this code. Answers open after it disappears.\n# ${[...code].join('  ')}` });
  },
  (r) => {
    const [answer, alternatives] = pick(anagrams, r);
    let scramble = shuffle(answer, r).join('');
    if (scramble === answer) scramble = answer.slice(1) + answer[0];
    return options('anagram', 'Anagram Dash', `Which word uses all these letters exactly once?\n# ${scramble.toUpperCase()}`,
      [answer, ...alternatives], answer, r);
  },
  (r) => {
    const symbols = shuffle(pick(symbolThemes, r), r);
    return options('double', 'Spot the Double', `Which symbol appears twice?\n# ${shuffle([...symbols.slice(0, 5), symbols[0]], r).join(' ')}`, symbols.slice(0, 4), symbols[0], r);
  },
  (r) => {
    const [target, distractor] = shuffle(pick(symbolThemes, r), r);
    const count = 3 + Math.floor(r() * 6);
    const tiles = shuffle([...Array(count).fill(target), ...Array(14 - count).fill(distractor)], r);
    return quiz('count', 'Count It', `How many ${target} do you see in the two rows below?\n\n${tiles.slice(0, 7).join(' ')}\n${tiles.slice(7).join(' ')}`, String(count), [-2, -1, 1, 2].map(n => String(count + n)), r);
  },
  (r) => {
    const [, pool] = pick(groups, r);
    const words = shuffle(pool, r).slice(0, 4);
    const order = [...words].sort();
    const last = r() < 0.5;
    return options('alpha', 'Alphabet Race', `Which of these comes **${last ? 'last' : 'first'}** alphabetically?`, words,
      last ? order.at(-1) : order[0], r);
  },
  (r) => {
    const [mask, hint, answer, alternatives] = pick(letters, r);
    return options('gap', 'Missing Letter', `All four words fit the blank. Which word matches the clue?\n# ${mask}\n**Clue:** ${hint}`,
      [answer, ...alternatives], answer, r);
  },
  (r) => {
    const [clue, answer] = pick(riddles, r);
    return quiz('riddle', 'Riddle Rush', clue, answer,
      avoidSimilar(riddles.map(([, value]) => value), answer, ambiguousRiddleChoices), r, { buttonsPerRow: 2 });
  },
  (r) => {
    const [phrase, meaning] = pick(phrases, r);
    return quiz('typing', 'Phrase Match', `What does this phrase mean?\n# ${phrase}`, meaning,
      avoidSimilar(phrases.map(([, choice]) => choice), meaning, ambiguousPhraseChoices), r, { buttonsPerRow: 2 });
  },
];

export const nightGameChoices = Object.freeze([
  { id: 'random', title: `Random mix (${QUICK_GAME_RANDOM_ROUNDS} rounds)` },
  { id: 'emoji', title: 'Emoji Decoder' },
  { id: 'odd', title: 'Odd One Out' },
  { id: 'memory', title: 'Memory Flash' },
  { id: 'anagram', title: 'Anagram Dash' },
  { id: 'double', title: 'Spot the Double' },
  { id: 'count', title: 'Count It' },
  { id: 'alpha', title: 'Alphabet Race' },
  { id: 'gap', title: 'Missing Letter' },
  { id: 'riddle', title: 'Riddle Rush' },
  { id: 'typing', title: 'Phrase Match' },
].map(Object.freeze));

function buildRounds(random, gameType, make) {
  const index = nightGameChoices.findIndex(({ id }) => id === gameType) - 1;
  const picks = index >= 0 ? [builders[index]] : shuffle(builders, random).slice(0, QUICK_GAME_RANDOM_ROUNDS);
  return picks.map(make);
}

export function pickNightRounds(random = Math.random, gameType = 'random') {
  return buildRounds(random, gameType, build => build(random));
}

function roundSignature(game) {
  // For the word banks, changing a scramble or distractor isn't a fresh clue.
  if (['emoji', 'anagram', 'gap', 'riddle', 'typing', 'memory'].includes(game.id)) return game.solution;
  if (['alpha', 'odd'].includes(game.id)) return `${game.prompt}
${[...game.choices].sort().join('|')}`;
  return game.prompt;
}

export function createQuickGamePicker() {
  const recentByGuild = new Map();
  return (random = Math.random, gameType = 'random', guildId) => {
    if (!guildId) return pickNightRounds(random, gameType);
    const recent = recentByGuild.get(guildId) ?? new Map();
    recentByGuild.delete(guildId);
    recentByGuild.set(guildId, recent);
    if (recentByGuild.size > 256) recentByGuild.delete(recentByGuild.keys().next().value);
    return buildRounds(random, gameType, build => {
      let game = build(random);
      const seen = recent.get(game.id) ?? [];
      // Bounded retries even with a deterministic RNG or an exhausted bank.
      for (let i = 0; i < 12 && seen.includes(roundSignature(game)); i++) game = build(random);
      const signature = roundSignature(game);
      recent.set(game.id, [...seen.filter(value => value !== signature), signature].slice(-6));
      return game;
    });
  };
}

export function nightEmbed(game, state = 'open') {
  const textByState = {
    reveal: game.reveal,
    open: `${game.prompt}\n\n⏱ **${QUICK_GAME_ANSWER_SECONDS} seconds** · Pick one answer.`,
  };
  return quickCard(game.title, textByState[state]);
}
