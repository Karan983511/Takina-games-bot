import { quickCard } from './quickGameCards.js';

export const QUICK_GAME_ANSWER_SECONDS = 15;

function shuffle(items, random) {
  const a = [...items];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
const pick = (items, random) => items[Math.floor(random() * items.length)];

const emojiClues = [
  ['🕷️ 🕸️ 🦸', 'Spider-Man', 'Spider, web, superhero'],
  ['🦁 👑 🌅', 'The Lion King', 'Lion, crown, sunrise'],
  ['🧊 👭 ⛄', 'Frozen', 'Ice, two sisters, snowman'],
  ['🐼 🥋 🍜', 'Kung Fu Panda', 'Panda, martial arts, noodles'],
  ['🐠 🌊 🔍', 'Finding Nemo', 'Fish, ocean, a search'],
  ['🦖 🏝️ 🚙', 'Jurassic Park', 'Dinosaur, island, jeep'],
  ['🐀 🍳 🇫🇷', 'Ratatouille', 'Rat, cooking, France'],
  ['🤖 🌱 🚀', 'WALL-E', 'Robot, seedling, rocket'],
  ['🦇 🌃 🦸', 'Batman', 'Bat, city at night, superhero'],
  ['🦔 💨 💍', 'Sonic', 'Hedgehog, speed, ring'],
  ['🏴‍☠️ ⚓ 🦜', 'Pirates of the Caribbean', 'Pirate flag, anchor, parrot'],
  ['🍄 🧢 🏰', 'Super Mario', 'Mushroom, cap, castle'],
];
const groups = [
  ['fruit', ['Apple', 'Mango', 'Peach', 'Grape']],
  ['instruments', ['Violin', 'Trumpet', 'Flute', 'Piano']],
  ['planets', ['Mars', 'Mercury', 'Venus', 'Saturn']],
  ['birds', ['Owl', 'Falcon', 'Penguin', 'Eagle']],
  ['sports', ['Tennis', 'Cricket', 'Football', 'Hockey']],
];
const anagrams = [
  ['planet', 'tnepla', ['plants', 'parent', 'patent']],
  ['castle', 'ltesac', ['caster', 'cattle', 'casket']],
  ['dragon', 'nardog', ['danger', 'garden', 'random']],
  ['rabbit', 'btrbia', ['ribbon', 'rabble', 'rabies']],
  ['orange', 'graoen', ['ranger', 'ranges', 'grapes']],
  ['rocket', 'etkorc', ['rocked', 'locket', 'pocket']],
  ['purple', 'elprup', ['people', 'puzzle', 'pulled']],
];
const phrases = [
  ['Break the ice', 'Ease awkwardness'], ['Call it a day', 'Stop working'],
  ['Under the weather', 'Feel a bit sick'], ['On the same page', 'Agree on the plan'],
  ['A long shot', 'Unlikely to work'], ['In the same boat', 'Share a problem'],
  ['A piece of cake', 'Very easy'], ['Get cold feet', 'Lose your nerve'],
  ['Spill the beans', 'Reveal a secret'], ['Cut to the chase', 'Get to the point'],
];
const letters = [
  ['CA_E', 'A hollow space in rock', 'CAVE', ['CAKE', 'CAFE', 'CAPE']],
  ['S_ELL', 'A hard covering on some sea animals', 'SHELL', ['SMELL', 'SPELL', 'SWELL']],
  ['B_ND', 'A curve in a road', 'BEND', ['BAND', 'BIND', 'BOND']],
  ['S_IP', 'A small, quick cut with scissors', 'SNIP', ['SHIP', 'SLIP', 'SKIP']],
  ['S_ATE', 'A kind of stone used for roof tiles', 'SLATE', ['SKATE', 'STATE', 'SPATE']],
  ['S_AR', 'Fly high without flapping much', 'SOAR', ['SCAR', 'SEAR', 'STAR']],
  ['M_LE', 'The offspring of a donkey and a horse', 'MULE', ['MALE', 'MILE', 'MOLE']],
  ['B_T', 'A tiny piece of something', 'BIT', ['BAT', 'BET', 'BOT']],
  ['P_CK', 'A flat disk used in ice hockey', 'PUCK', ['PACK', 'PECK', 'PICK']],
  ['T_LL', 'A fee you pay to use a road', 'TOLL', ['TALL', 'TELL', 'TILL']],
];
const riddles = [
  ['What can fill a room without taking up space?', 'Light'],
  ['What has a neck but no head?', 'A bottle', 'Bottle'],
  ['What has many keys but opens no locks?', 'A piano', 'Piano', 'Keyboard'],
  ['What has one eye but cannot see?', 'A needle', 'Needle'],
  ['What has teeth but cannot bite?', 'A comb', 'Comb'],
  ['What can travel around the world while staying in a corner?', 'A stamp', 'Stamp', 'Postage stamp'],
];

function options(id, title, prompt, values, correct, random, extra = {}) {
  const choices = shuffle(values, random);
  return { id, title, prompt, choices, correctIndex: choices.indexOf(correct), solution: correct, ...extra };
}

function quiz(id, title, prompt, correct, pool, random, extra) {
  const distractors = shuffle([...new Set(pool)].filter(value => value !== correct), random).slice(0, 3);
  return options(id, title, prompt, [correct, ...distractors], correct, random, extra);
}

const builders = [
  (r) => {
    const [clue, word, textClue] = pick(emojiClues, r);
    return quiz('emoji', 'Emoji Decoder', `Which movie or character do these emojis describe?\n# ${clue}\n**Text clue:** ${textClue}`, word,
      emojiClues.map(([, value]) => value), r, { buttonsPerRow: 2 });
  },
  (r) => {
    const [[category, words], [, distractors]] = shuffle(groups, r);
    const odd = pick(distractors, r);
    return options('odd', 'Odd One Out', `Select the item that does **not** belong with ${category}.`, [...shuffle(words, r).slice(0, 3), odd], odd, r);
  },
  (r) => {
    const code = shuffle('123456789', r).slice(0, 5).join('');
    const digits = [...code];
    const variants = [[1, 0, 2, 3, 4], [0, 1, 3, 2, 4], [0, 1, 2, 4, 3]]
      .map(order => order.map(i => digits[i]).join(''));
    return quiz('memory', 'Memory Flash', 'Which code did you see?', code, variants, r, { reveal: `Memorize this code. Answers open after it disappears.\n# ${[...code].join('  ')}` });
  },
  (r) => {
    const [answer, scramble, alternatives] = pick(anagrams, r);
    return options('anagram', 'Anagram Dash', `Which word uses all these letters exactly once?\n# ${scramble.toUpperCase()}`,
      [answer, ...alternatives], answer, r);
  },
  (r) => {
    const symbols = shuffle(['🍁', '🌙', '⭐', '🧊', '🍀', '💎', '🧩'], r);
    return options('double', 'Spot the Double', `Which symbol appears twice?\n# ${shuffle([...symbols.slice(0, 5), symbols[0]], r).join(' ')}`, symbols.slice(0, 4), symbols[0], r);
  },
  (r) => {
    const [target, distractor] = shuffle(['🍁', '🍓', '⭐', '🍄', '🦋', '🎈'], r);
    const count = 3 + Math.floor(r() * 6);
    const tiles = shuffle([...Array(count).fill(target), ...Array(14 - count).fill(distractor)], r);
    return quiz('count', 'Count It', `How many ${target} do you see?\n\n${tiles.slice(0, 7).join(' ')}\n${tiles.slice(7).join(' ')}`, String(count), [-2, -1, 1, 2].map(n => String(count + n)), r);
  },
  (r) => {
    const [, words] = pick(groups, r);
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
  (r) => { const [clue, answer] = pick(riddles, r); return quiz('riddle', 'Riddle Rush', clue, answer, riddles.map(([, value]) => value), r); },
  (r) => {
    const [phrase, meaning] = pick(phrases, r);
    return quiz('typing', 'Phrase Match', `What does this phrase mean?\n# ${phrase}`, meaning,
      phrases.map(([, choice]) => choice), r, { buttonsPerRow: 2 });
  },
];

export const nightGameChoices = Object.freeze([
  { id: 'random', title: 'Random mix (3 rounds)' },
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

export function pickNightRounds(random = Math.random, gameType = 'random') {
  const index = nightGameChoices.findIndex(({ id }) => id === gameType) - 1;
  if (index >= 0) return [builders[index](random)];
  return shuffle(builders, random).slice(0, 3).map((build) => build(random));
}

export function nightEmbed(game, state = 'open', correctCount = 0) {
  const textByState = {
    reveal: game.reveal,
    open: `${game.prompt}\n\nPick one button below. Everyone has **${QUICK_GAME_ANSWER_SECONDS} seconds**.`,
    done: `${correctCount ? `${correctCount} correct answer${correctCount === 1 ? '' : 's'}.` : 'Nobody got this one right.'}\nAnswer: **${game.solution}**`,
  };
  return quickCard(game.title, textByState[state]);
}
