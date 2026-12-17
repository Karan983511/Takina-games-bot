import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  openQuickGamePlayMenu, handleQuickGamePlayButton, isQuickGamePlayButton,
} from '../src/handlers/quickGamePlayMenu.js';
import { QUICK_GAME_GOLD } from '../src/games/quickGameCards.js';
import { QUICK_GAME_ANSWER_SECONDS, QUICK_GAME_RANDOM_ROUNDS } from '../src/games/nightGames.js';

function fixture({ channelId = 'games', phase = 'Idle', start } = {}) {
  const posts = [], edits = [], calls = [], interactions = [];
  const guild = { id: 'guild' };
  const bot = { id: 'bot' };
  const game = {
    config: { settings: async () => ({ channelId }) },
    state: () => ({ state: phase }),
    startCasual: async (...args) => {
      calls.push(args);
      return typeof start === 'function' ? start() : start ?? null;
    },
  };
  const client = { gameNight: game, user: bot };

  function message(id = 'games', author = { id: 'player', bot: false }) {
    const channel = {
      id,
      send: async payload => {
        const output = { id: String(posts.length + 1), author: bot,
          edit: async next => { edits.push(next); } };
        posts.push({ ...output, payload });
        return output;
      },
    };
    return { guild, author, channel };
  }
  function interaction({ author = bot, messageId = '1', inChannel = 'games', userId = 'member' } = {}) {
    const list = [];
    const click = { customId: 'takina_qg_play_start', isButton: () => true, guild, channelId: inChannel,
      user: { id: userId }, message: { id: messageId, author },
      deferUpdate: async () => { click.deferred = true; list.push('ack'); },
      editReply: async payload => { list.push(payload); edits.push(payload); },
      reply: async () => assert.fail('A button must never create an extra reply'),
      followUp: async () => assert.fail('A button must never create a follow-up'),
    };
    interactions.push(list);
    return click;
  }
  return { client, guild, message, interaction, posts, edits, calls, interactions,
    setPhase(next) { phase = next; }, setChannel(next) { channelId = next; } };
}

test('public .qg displays one gold, unpinged Play menu only in the configured channel', async () => {
  const f = fixture();
  await openQuickGamePlayMenu(f.message('other'), f.client);
  await openQuickGamePlayMenu(f.message('games', { id: 'bot', bot: true }), f.client);
  assert.equal(f.posts.length, 0);
  await openQuickGamePlayMenu(f.message(), f.client);
  assert.equal(f.posts.length, 1);
  const { payload } = f.posts[0];
  const embed = payload.embeds[0].toJSON();
  const [button] = payload.components[0].toJSON().components;
  assert.equal(embed.color, QUICK_GAME_GOLD);
  assert.match(embed.fields[0].value, new RegExp(String(QUICK_GAME_RANDOM_ROUNDS)));
  assert.match(embed.fields[1].value, new RegExp(String(QUICK_GAME_ANSWER_SECONDS)));
  assert.equal(button.label, 'Start Game');
  assert.ok(isQuickGamePlayButton(button.custom_id));
  assert.deepEqual(payload.allowedMentions, { parse: [] });
  assert.equal(payload.flags, undefined);
  await openQuickGamePlayMenu(f.message(), f.client);
  assert.equal(f.posts.length, 1);
  assert.equal(f.edits.length, 1);
});

test('any member can start through the real menu once; stale or forged clicks do nothing', async () => {
  let finish;
  let entered;
  const running = new Promise(resolve => { finish = resolve; });
  const ready = new Promise(resolve => { entered = resolve; });
  const f = fixture({ start: () => { entered(); return running; } });
  await openQuickGamePlayMenu(f.message(), f.client);
  for (const invalid of [{ author: { id: 'nonbot' } }, { messageId: 'stale' }, { inChannel: 'other' }]) {
    await handleQuickGamePlayButton(f.interaction(invalid), f.client);
  }
  assert.equal(f.calls.length, 0);
  const first = handleQuickGamePlayButton(f.interaction({ userId: 'member 1' }), f.client);
  await ready;
  await handleQuickGamePlayButton(f.interaction({ userId: 'member 2' }), f.client);
  assert.deepEqual(f.calls, [[f.guild, 'games']]);
  finish(null);
  await first;
  assert.deepEqual(f.edits[0].components, []);
  assert.match(f.edits[0].embeds[0].data.description, /Game started/);
  await handleQuickGamePlayButton(f.interaction(), f.client);
  assert.equal(f.calls.length, 1);
  assert.ok(f.interactions.every(interaction => interaction[0] === 'ack'));
});

test('busy, cooldown, and channel changes update the public menu rather than posting errors', async () => {
  const f = fixture({ phase: 'Announced', start: 'Try again <t:1800000000:R>.' });
  await openQuickGamePlayMenu(f.message(), f.client);
  await handleQuickGamePlayButton(f.interaction(), f.client);
  assert.equal(f.calls.length, 0);
  assert.match(f.edits[0].embeds[0].data.description, /underway/);
  f.setPhase('Completed');
  await handleQuickGamePlayButton(f.interaction(), f.client);
  assert.equal(f.calls.length, 1);
  assert.match(f.edits[1].embeds[0].data.description, /<t:1800000000:R>/);
  assert.equal(f.edits[1].components.length, 1);
  f.setChannel('moved');
  await handleQuickGamePlayButton(f.interaction(), f.client);
  assert.equal(f.calls.length, 1);
  assert.equal(f.edits[2].components.length, 0);
  assert.equal(f.posts.length, 1);
});
