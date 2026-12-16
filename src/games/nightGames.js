import { EmbedBuilder } from 'discord.js';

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
  ['🕷️ 🕸️ 🦸', 'Spider-Man'], ['🦁 👑 🌅', 'The Lion King', 'Lion King'],
  ['🧊 👭 ⛄', 'Frozen'], ['🐼 🥋 🍜', 'Kung Fu Panda'],
  ['🐠 🌊 🔍', 'Finding Nemo'], ['🦖 🏝️ 🚙', 'Jurassic Park'],
  ['🐀 🍳 🇫🇷', 'Ratatouille'], ['🤖 🌱 🚀', 'WALL-E'],
  ['🦇 🌃 🦸', 'Batman'], ['🦔 💨 💍', 'Sonic', 'Sonic the Hedgehog'],
  ['🏴‍☠️ ⚓ 🦜', 'Pirates of the Caribbean'], ['🍄 🧢 🏰', 'Super Mario', 'Mario'],
];
const groups = [
  ['fruit', ['Apple', 'Mango', 'Peach', 'Grape']],
  ['instruments', ['Violin', 'Trumpet', 'Flute', 'Piano']],
  ['planets', ['Mars', 'Mercury', 'Venus', 'Saturn']],
  ['birds', ['Owl', 'Falcon', 'Penguin', 'Eagle']],
  ['sports', ['Tennis', 'Cricket', 'Football', 'Hockey']],
];
const anagrams = [['planet', 'tnepla'], ['castle', 'ltesac'], ['dragon', 'nardog'], ['rabbit', 'btrbia'], ['orange', 'graoen'], ['rocket', 'etkorc'], ['purple', 'elprup']];
const phrases = ['Maple leaves after midnight', 'The trophy stays in Wind Breaker', 'Three rounds and a trophy', 'Meet me by the old bridge', 'Orange skies over the arcade'];
const letters = [['FORE_T', 'Forest'], ['LA_TERN', 'Lantern'], ['H_RIZON', 'Horizon'], ['THU_DER', 'Thunder'], ['CAS_LE', 'Castle'], ['E_LIPSE', 'Eclipse']];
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
  (r) => { const [clue, word] = pick(emojiClues, r); return quiz('emoji', 'Emoji Decoder', `Which movie or character do these emojis describe?\n# ${clue}`, word, emojiClues.map(([, value]) => value), r); },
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
  (r) => { const [answer, scramble] = pick(anagrams, r); return quiz('anagram', 'Anagram Dash', `Unscramble these letters:\n# ${scramble.toUpperCase()}`, answer, anagrams.map(([word]) => word), r); },
  (r) => {
    const symbols = shuffle(['🍁', '🌙', '⭐', '🧊', '🍀', '💎', '🧩'], r);
    return options('double', 'Spot the Double', `Which symbol appears twice?\n# ${shuffle([...symbols.slice(0, 5), symbols[0]], r).join(' ')}`, symbols.slice(0, 4), symbols[0], r);
  },
  (r) => {
    const [target, distractor] = shuffle(['🍁', '🍓', '⭐', '🍄', '🦋', '🎈'], r);
    const count = 3 + Math.floor(r() * 6);
    const tiles = shuffle([...Array(count).fill(target), ...Array(14 - count).fill(distractor)], r);
    return quiz('count', 'Count It', `How many ${target} do you see?\n# ${tiles.slice(0, 7).join(' ')}\n# ${tiles.slice(7).join(' ')}`, String(count), [-2, -1, 1, 2].map(n => String(count + n)), r);
  },
  (r) => {
    const [, words] = pick(groups, r);
    const order = [...words].sort();
    return options('alpha', 'Alphabet Race', 'Which of these comes first alphabetically?', words, order[0], r);
  },
  (r) => { const [mask, word] = pick(letters, r); return quiz('gap', 'Missing Letter', `Which word fits the blank?\n# ${mask}`, word, letters.map(([, name]) => name), r); },
  (r) => { const [clue, answer] = pick(riddles, r); return quiz('riddle', 'Riddle Rush', clue, answer, riddles.map(([, value]) => value), r); },
  (r) => { const phrase = pick(phrases, r); const words = phrase.split(' ');
    const variants = [0, 1, 2].map(i => {
      const copy = [...words];
      [copy[i], copy[i + 1]] = [copy[i + 1], copy[i]];
      return copy.join(' ');
    });
    return quiz('typing', 'Phrase Match', 'Which phrase did you see?', phrase, variants, r, {
      reveal: `Remember this phrase. Answers open after it disappears.\n# ${phrase}`,
    }); },
];

export function pickNightRounds(random = Math.random) {
  return shuffle(builders, random).slice(0, 3).map((build) => build(random));
}

export function nightEmbed(game, state = 'open', correctCount = 0) {
  const choices = game.choices?.map((item, i) => `**${String.fromCharCode(65 + i)}.** ${item}`).join('\n');
  const textByState = {
    reveal: game.reveal,
    open: [game.prompt, choices, 'Pick one answer. Everyone has **45 seconds**.'].filter(Boolean).join('\n\n'),
    done: `${correctCount ? `${correctCount} correct answer${correctCount === 1 ? '' : 's'}.` : 'Nobody got this one right.'}\nAnswer: **${game.solution}**`,
  };
  return new EmbedBuilder().setTitle(game.title)
    .setColor(state === 'done' ? 0x57F287 : 0xF5B942)
    .setDescription(textByState[state]);
}
