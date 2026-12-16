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
const normalized = (text) => text.toLowerCase().replace(/[^a-z0-9]/g, '');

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
const phrases = ['Maple leaves after midnight', 'The trophy stays in Wind Breaker', 'Three rounds and one champion', 'Meet me by the old bridge', 'Orange skies over the arcade'];
const letters = [['FORE_T', 'Forest'], ['LA_TERN', 'Lantern'], ['H_RIZON', 'Horizon'], ['THU_DER', 'Thunder'], ['CAS_LE', 'Castle'], ['E_LIPSE', 'Eclipse']];
const riddles = [
  ['What can fill a room without taking up space?', 'Light'],
  ['What has a neck but no head?', 'A bottle', 'Bottle'],
  ['What has many keys but opens no locks?', 'A piano', 'Piano', 'Keyboard'],
  ['What has one eye but cannot see?', 'A needle', 'Needle'],
  ['What has teeth but cannot bite?', 'A comb', 'Comb'],
  ['What can travel around the world while staying in a corner?', 'A stamp', 'Stamp', 'Postage stamp'],
];

function text(id, title, prompt, solution, aliases = [], extra = {}) {
  return { id, title, prompt, solution, answers: [solution, ...aliases].map(normalized), ...extra };
}
function options(id, title, prompt, values, correct, random) {
  const choices = shuffle(values, random);
  return { id, title, prompt, choices, correctIndex: choices.indexOf(correct), solution: correct };
}

const builders = [
  (r) => { const [clue, word, alias] = pick(emojiClues, r); return text('emoji', 'Emoji Decoder', `Which movie or character do these emojis describe?\n# ${clue}`, word, alias ? [alias] : []); },
  (r) => {
    const [[category, words], [, distractors]] = shuffle(groups, r);
    const odd = pick(distractors, r);
    return options('odd', 'Odd One Out', `Select the item that does **not** belong with ${category}.`, [...shuffle(words, r).slice(0, 3), odd], odd, r);
  },
  (r) => {
    const code = shuffle('123456789', r).slice(0, 5).join('');
    return text('memory', 'Memory Flash', 'The code is hidden. Type the five digits in order.', code, [], { reveal: `Memorize this code. Answers open after it disappears.\n# ${[...code].join('  ')}` });
  },
  (r) => { const [answer, scramble] = pick(anagrams, r); return text('anagram', 'Anagram Dash', `Unscramble these letters:\n# ${scramble.toUpperCase()}`, answer); },
  (r) => {
    const symbols = shuffle(['🍁', '🌙', '⭐', '🧊', '🍀', '💎', '🧩'], r);
    return options('double', 'Spot the Double', `Which symbol appears twice?\n# ${shuffle([...symbols.slice(0, 5), symbols[0]], r).join(' ')}`, symbols.slice(0, 4), symbols[0], r);
  },
  (r) => {
    const [target, distractor] = shuffle(['🍁', '🍓', '⭐', '🍄', '🦋', '🎈'], r);
    const count = 3 + Math.floor(r() * 6);
    const tiles = shuffle([...Array(count).fill(target), ...Array(14 - count).fill(distractor)], r);
    return text('count', 'Count It', `How many ${target} do you see?\n# ${tiles.slice(0, 7).join(' ')}\n# ${tiles.slice(7).join(' ')}`, String(count));
  },
  (r) => {
    const [, words] = pick(groups, r);
    const order = [...words].sort();
    return options('alpha', 'Alphabet Race', 'Which of these comes first alphabetically?', words, order[0], r);
  },
  (r) => { const [mask, word] = pick(letters, r); return text('gap', 'Missing Letter', `Fill in the blank by typing the full word:\n# ${mask}`, word); },
  (r) => { const [clue, answer, ...aliases] = pick(riddles, r); return text('riddle', 'Riddle Rush', clue, answer, aliases); },
  (r) => { const phrase = pick(phrases, r); return text('typing', 'Type It Back', `Type this phrase back exactly (capitalization does not matter):\n# ${phrase}`, phrase); },
];

export function pickNightRounds(random = Math.random) {
  return shuffle(builders, random).slice(0, 3).map((build) => build(random));
}

export function checkNightAnswer(game, input) {
  if (game.choices || typeof input !== 'string' || input.trim().length > 80) return false;
  if (game.id === 'typing') {
    return input.toLowerCase().trim().replace(/\s+/g, ' ') === game.solution.toLowerCase();
  }
  const answer = normalized(input);
  return Boolean(answer && game.answers?.includes(answer));
}

export function nightEmbed(game, state = 'open', winner = null) {
  const choices = game.choices?.map((item, i) => `**${String.fromCharCode(65 + i)}.** ${item}`).join('\n');
  const textByState = {
    reveal: game.reveal,
    open: [game.prompt, choices, 'You have **45 seconds**.'].filter(Boolean).join('\n\n'),
    done: `${winner ? `${winner} wins this round!` : 'Time’s up!'}\nAnswer: **${game.solution}**`,
  };
  return new EmbedBuilder().setTitle(game.title)
    .setColor(state === 'done' ? 0x57F287 : 0xF5B942)
    .setDescription(textByState[state]);
}
