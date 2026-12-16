import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MessageFlags } from 'discord.js';
import interactionEvent from '../src/events/interactionCreate.js';
import { GameScheduler } from '../src/handlers/gameScheduler.js';
import { BUTTON_GAMES } from '../src/games/index.js';

function harness(gameKey) {
  const scheduler = new GameScheduler({});
  const game = BUTTON_GAMES[gameKey].build();
  const state = { gameKey, game, channelId: 'games', messageId: 'post' };
  scheduler.active.set('guild', state);
  const calls = [];
  const click = (customId, userId = 'player', afterReply = () => {}) =>
    interactionEvent.execute({
      customId, user: { id: userId }, guild: { id: 'guild' },
      channel: {
        id: 'games',
        messages: { edit: async (id, data) => calls.push(['edit', id, data]) },
      },
      isChatInputCommand: () => false, isButton: () => true,
      reply: async (data) => { calls.push(['reply', data]); afterReply(); },
      deferUpdate: async () => calls.push(['defer']),
    }, { scheduler });
  return { scheduler, state, game, calls, click };
}

test('regular Trivia privately reports the first wrong answer and still allows just one try', async () => {
  const { game, state, calls, click, scheduler } = harness('trivia');
  scheduler._endGame = async (guild, user) => calls.push(['win', guild, user.id]);
  const wrong = ['tg_trivia_0', 'tg_trivia_1', 'tg_trivia_2', 'tg_trivia_3']
    .find((id) => id !== game.correctButton);
  await click(wrong);
  assert.deepEqual(calls, [['reply', { content: '❌ Wrong answer.', flags: MessageFlags.Ephemeral }]]);
  assert.equal(state.buttonAttempts.get('player'), 1);
  await click(game.correctButton);
  assert.deepEqual(calls[1], ['reply', { content: '⛔ You already tried!', ephemeral: true }]);
  await click(game.correctButton, 'other-player');
  assert.deepEqual(calls.slice(2), [['defer'], ['win', 'guild', 'other-player']]);
});

test('Color Picker replies privately and still disables that color on the shared board', async () => {
  const { game, state, calls, click } = harness('colorPicker');
  const wrong = ['tg_color_red', 'tg_color_blue'].find((id) => id !== game.correctButton);
  await click(wrong);
  assert.deepEqual(calls[0], ['reply', { content: '❌ Wrong answer.', flags: MessageFlags.Ephemeral }]);
  const [action, messageId, payload] = calls[1];
  assert.equal(action, 'edit');
  assert.equal(messageId, state.messageId);
  const buttons = payload.components.flatMap((row) => row.toJSON().components);
  assert.deepEqual(buttons.filter((btn) => btn.disabled).map((btn) => btn.custom_id), [wrong]);
  await click(game.correctButton);
  assert.deepEqual(calls[2], ['reply', { content: '⛔ You already tried!', ephemeral: true }]);
  assert.equal(calls.length, 3);
});

test('Color Picker cannot redraw the shared board if the round ended during the reply', async () => {
  const { game, state, calls, click } = harness('colorPicker');
  const wrong = ['tg_color_green', 'tg_color_yellow'].find((id) => id !== game.correctButton);
  await click(wrong, 'player', () => { state.ended = true; });
  assert.equal(calls.length, 1);
  assert.equal(calls[0][1].flags, MessageFlags.Ephemeral);
});
