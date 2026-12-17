import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ChannelType, MessageFlags, PermissionFlagsBits, PermissionsBitField } from 'discord.js';
import { GameNight } from '../src/handlers/gameNight.js';
import { pickNightRounds } from '../src/games/nightGames.js';
import { GameScheduler } from '../src/handlers/gameScheduler.js';
import messageCreate from '../src/events/messageCreate.js';
import interactionCreate from '../src/events/interactionCreate.js';

const cardText = payload => {
  assert.equal(payload.content, undefined, 'Quick Game posts use an embed');
  const card = payload.embeds[0].toJSON();
  return [card.title, card.author?.name, card.description, card.footer?.text, ...(card.fields ?? []).flatMap(field => [field.name, field.value])].filter(Boolean).join('\n');
};

const admin = new PermissionsBitField(PermissionFlagsBits.ManageGuild);
const testRounds = ['Apple', 'Mango', 'Violin'].map((solution, i) => ({
  id: String(i), title: 'Sample round', prompt: 'Pick one answer.',
  choices: ['Apple', 'Mango', 'Violin', 'Pear'], correctIndex: i, solution,
}));
function click(round, userId, option = round.game.correctIndex, channelId = 'event') {
  const result = [];
  const interaction = {
    customId: `takina_night_${option}`, guildId: 'guild', channelId,
    message: { id: round.msg.id }, user: { id: userId },
    isButton: () => true, isChatInputCommand: () => false,
    reply: async (payload) => {
      const { flags } = payload;
      assert.equal(flags, MessageFlags.Ephemeral);
      result.push(cardText(payload));
    },
  };
  return { interaction, result };
}
function mockSetup({ rounds = testRounds } = {}) {
  const sent = [];
  const awards = [];
  const timers = new Map();
  const delays = [];
  let next = 0;
  const makeChannel = (id) => ({
    id, type: ChannelType.GuildText, permissionsFor: () => ({ has: () => true }),
    async send(payload) {
      sent.push({ ...payload, channel: id });
      return { id: String(sent.length), edit: async (value) => { sent.push({ ...value, edited: true }); } };
    },
  });
  const channel = makeChannel('event');
  const other = makeChannel('normal');
  const guild = { id: 'guild', channels: { cache: new Map([[channel.id, channel], [other.id, other]]) }, members: { me: {} } };
  const client = { recentActivity: new Map() };
  client.scheduler = new GameScheduler(client);
  client.scheduler.questionFeeds = { refill: async () => {}, take: () => undefined };
  client.gameNight = new GameNight(client, {
    setTimer: (fn, ms) => { delays.push(ms); timers.set(++next, fn); return next; },
    clearTimer: (id) => timers.delete(id),
    chooseRounds: () => rounds,
    weekly: { settings: async () => ({}) },
    champion: { setDuration: async (_guild, _member, duration) => `Duration: ${duration}`, award: async (_guild, id) => { awards.push(id); return 'Champion role awarded.'; } },
  });
  const msg = (content, opts = {}) => ({
    content, channel: opts.channel ?? channel, guild, author: { id: opts.author ?? '111', bot: false },
    member: { permissions: opts.permissions ?? admin },
  });
  const tick = async () => {
    const [id, callback] = timers.entries().next().value;
    timers.delete(id);
    await callback();
  };
  return { sent, awards, timers, delays, channel, other, guild, client, msg, tick };
}

test('everyone can answer all three rounds and correct guesses score at timeout only', async () => {
  const { sent, awards, client, msg, tick } = mockSetup();
  await messageCreate.execute(msg('.quickgame start'), client);
  const s = client.gameNight.sessions.get('guild');
  for (let i = 0; i < 3; i++) {
    const round = s.round;
    assert.match(cardText(sent.at(-1)), new RegExp('Round ' + (i + 1) + '/3'));
    assert.equal(sent.at(-1).components[0].components.length, 4);
    const a = click(round, '111'), b = click(round, '222'), bad = click(round, '333', 3);
    await interactionCreate.execute(click(round, '444', i, 'normal').interaction, client);
    await Promise.all([a, b, bad].map(x => interactionCreate.execute(x.interaction, client)));
    assert.match(a.result[0], /locked/);
    assert.equal(a.result[0], bad.result[0]);
    const duplicate = click(round, '333');
    await interactionCreate.execute(duplicate.interaction, client);
    assert.match(duplicate.result[0], /already answered/);
    assert.equal(s.scores.get('111') ?? 0, i);
    assert.equal(s.round, round);
    await tick();
    assert.equal(s.scores.get('111'), i + 1);
    assert.equal(s.scores.get('222'), i + 1);
    assert.equal(s.scores.has('333'), false);
    assert.equal(s.scores.has('444'), false);
    if (i < 2) await tick();
  }
  assert.deepEqual(awards, [['111']]);
  const [results, finish] = sent.slice(-2);
  const scoreboard = results.embeds[0].toJSON();
  const champion = finish.embeds[0].toJSON();
  assert.equal(results.content, undefined);
  assert.deepEqual(results.allowedMentions, { parse: [] });
  assert.equal(scoreboard.title, '📊 Quick Game results');
  assert.equal(scoreboard.color, 0xF5B942);
  assert.match(scoreboard.fields.find(field => field.name === 'Final scoreboard').value, /<@111>/);
  assert.equal(champion.title, '🏆 Quick Game Champion');
  assert.equal(champion.color, 0xF5B942);
  assert.match(champion.description, /Congratulations, <@111>!.*Fastest correct/);
  assert.equal(champion.fields.find(field => field.name === 'Champion reward').value, 'Champion role awarded.');
  assert.equal(finish.content, '<@111>');
  assert.deepEqual(finish.allowedMentions, { parse: [], users: ['111'] });
  assert.equal(sent.filter(post => post.content).length, 1);
  assert.equal(client.gameNight.hasSession('guild'), false);
});
test('only admins start and stop; an active event is isolated to one channel', async () => {
  const { client, msg, sent, timers, other, guild } = mockSetup();
  await messageCreate.execute(msg('.quickgame start', { permissions: new PermissionsBitField() }), client);
  assert.match(cardText(sent.at(-1)), /Manage Server/);
  assert.equal(client.gameNight.hasSession('guild'), false);

  client.scheduler.pendingChannels.set('guild', 'event');
  await messageCreate.execute(msg('.quickgame start'), client);
  assert.match(cardText(sent.at(-1)), /regular Takina game/);
  client.scheduler.pendingChannels.clear();
  await messageCreate.execute(msg('.quickgame start'), client);
  assert.equal((await client.scheduler._pickChannel(guild, { allowedChannels: [] })).id, other.id);
  assert.equal(await client.scheduler._pickChannel(guild, { allowedChannels: ['event'] }), null);
  await messageCreate.execute(msg('.quickgame stop', { channel: other }), client);
  assert.match(cardText(sent.at(-1)), /where it started/);
  await messageCreate.execute(msg('.quickgame stop'), client);
  assert.match(cardText(sent.at(-1)), /stopped/);
  assert.equal(timers.size, 0);
  assert.equal(client.gameNight.hasSession('guild'), false);
});

test('a timed-out round scores nothing and advances separately from auto-games', async () => {
  const { client, msg, sent, tick, timers } = mockSetup();
  await messageCreate.execute(msg('.quickgame start'), client);
  await tick();
  assert.match(cardText(sent.at(-1)), /No points yet/);
  await tick();
  assert.match(cardText(sent.at(-1)), /Round 2\/3/);
  assert.equal(timers.size, 1);
  assert.equal(client.scheduler.active.size, 0);
});

test('regular scheduling retries when the only eligible channel is hosting Quick Game', async () => {
  const { client, msg, guild } = mockSetup();
  await messageCreate.execute(msg('.quickgame start'), client);
  client.guilds = { cache: new Map([[guild.id, guild]]) };
  client.config = { get: () => ({ allowedChannels: ['event'] }), enabledGames: () => ['math'] };
  const retried = [];
  client.scheduler._scheduleNext = (id) => retried.push(id);
  await client.scheduler._runGame(guild.id);
  assert.deepEqual(retried, [guild.id]);
});


test('Memory Flash hides options during the reveal, then opens four buttons', async () => {
  const memory = { ...testRounds[0], reveal: 'Memorize: 21354', solution: '21354' };
  const { client, msg, tick, sent } = mockSetup({ rounds: [memory, ...testRounds.slice(1)] });
  await messageCreate.execute(msg('.quickgame start'), client);
  const session = client.gameNight.sessions.get('guild');
  assert.match(sent.at(-1).embeds[0].toJSON().description, /21354/);
  assert.deepEqual(sent.at(-1).components, []);
  const first = click(session.round, '111');
  await interactionCreate.execute(first.interaction, client);
  assert.match(first.result[0], /Wait/);
  await tick();
  assert.doesNotMatch(sent.at(-1).embeds[0].toJSON().description, /21354/);
  assert.equal(sent.at(-1).components[0].components.length, 4);
  await interactionCreate.execute(click(session.round, '111').interaction, client);
  await tick();
  assert.equal(session.scores.get('111'), 1);
});

test('no points means no champion award', async () => {
  const { client, msg, tick, awards, sent } = mockSetup();
  await messageCreate.execute(msg('.quickgame start'), client);
  for (let i = 0; i < 5; i++) await tick();
  const card = sent.at(-1).embeds[0].toJSON();
  assert.equal(sent.at(-2).embeds[0].toJSON().title, '📊 Quick Game results');
  assert.equal(sent.at(-1).content, undefined);
  assert.deepEqual(sent.at(-1).allowedMentions, { parse: [] });
  assert.match(card.description, /No winner this session/);
  assert.equal(card.fields.find(field => field.name === 'Champion reward').value, 'No role awarded this session.');
  assert.deepEqual(awards, []);
});

test('the duration command routes through messageCreate to the Champion service', async () => {
  const { client, msg, sent } = mockSetup();
  await messageCreate.execute(msg('.quickgame duration 7d'), client);
  assert.equal(sent.at(-1).embeds[0].toJSON().description, 'Duration: 7d');
  await messageCreate.execute(msg('.quickgame start'), client);
  await messageCreate.execute(msg('.quickgame duration 24h'), client);
  assert.match(cardText(sent.at(-1)), /End the current Quick Game/);
});

test('rounds never ping again after the scheduled countdown', async () => {
  const { client, guild, channel, tick, sent } = mockSetup();
  await client.gameNight.startNight(guild, channel, { pingRoleId: 'pink' });
  assert.doesNotMatch(cardText(sent[0]), /<@&pink>/);
  assert.deepEqual(sent[0].allowedMentions, { parse: [] });
  await tick();
  await tick();
  assert.deepEqual(sent.at(-1).allowedMentions, { parse: [] });
});

test('the renamed command does not accept the old .gamenight prefix', async () => {
  const { client, msg } = mockSetup();
  assert.equal(await client.gameNight.command(msg('.gamenight start')), false);
  assert.equal(client.gameNight.hasSession('guild'), false);
  await messageCreate.execute(msg('.quickgame start'), client);
  assert.equal(client.gameNight.hasSession('guild'), true);
});

test('bare .quickgame and the start announcement use the Quick Game label', async () => {
  const { client, msg, sent } = mockSetup();
  await messageCreate.execute(msg('.quickgame'), client);
  assert.match(cardText(sent[0]), /How to play Quick Game[\s\S]*`\.quickgame start`/);
  await messageCreate.execute(msg('.quickgame start'), client);
  assert.match(cardText(sent[1]), /Quick Game · Round 1\/3/);
});

function sampleRound(id) {
  let state = 111;
  const seeded = () => ((state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 4294967296);
  for (let i = 0; i < 250; i++) {
    const round = pickNightRounds(seeded).find(round => round.id === id);
    if (round) return round;
  }
  assert.fail('Could not construct ' + id);
}

test('Phrase Match opens with a visible clue, four mobile-friendly buttons, and a 15-second deadline', async () => {
  const phrase = sampleRound('typing');
  const { client, msg, sent, delays } = mockSetup({ rounds: [phrase] });
  let now = 1000;
  client.gameNight.now = () => now;
  await messageCreate.execute(msg('.quickgame start'), client);
  const payload = sent[0];
  assert.match(payload.embeds[0].toJSON().description, /What does this phrase mean\?/);
  assert.match(payload.embeds[0].toJSON().description, /15 seconds/);
  assert.deepEqual(payload.components.map(row => row.toJSON().components.length), [2, 2]);
  assert.deepEqual(delays, [15_000]);
  const round = client.gameNight.sessions.get('guild').round;
  now += 14_999;
  const early = click(round, 'early');
  await interactionCreate.execute(early.interaction, client);
  assert.match(early.result[0], /locked in/);
  now++;
  const late = click(round, 'late');
  await interactionCreate.execute(late.interaction, client);
  assert.match(late.result[0], /round has ended/);
  assert.equal(round.guesses.size, 1);
});

test('Memory Flash keeps its reveal and also gets a full 15-second answer window', async () => {
  const memory = sampleRound('memory');
  const { client, msg, sent, delays, tick } = mockSetup({ rounds: [memory] });
  await messageCreate.execute(msg('.quickgame start'), client);
  assert.equal(sent[0].components.length, 0);
  assert.deepEqual(delays, [5000]);
  await tick();
  assert.match(sent[1].embeds[0].toJSON().description, /15 seconds/);
  assert.deepEqual(delays, [5000, 15_000]);
});

for (const id of ['emoji', 'odd', 'memory', 'anagram', 'double', 'count', 'alpha', 'gap', 'riddle', 'typing']) {
  test(`Quick Game playthrough: ${id} opens, accepts choices, reveals and scores fairly`, async () => {
    const game = sampleRound(id);
    const { client, msg, sent, delays, tick, awards } = mockSetup({ rounds: [game] });
    await messageCreate.execute(msg('.quickgame start'), client);
    if (game.reveal) {
      assert.equal(sent.at(-1).components.length, 0, 'Preview must not allow answers');
      await tick();
    }
    const payload = sent.at(-1);
    const buttons = payload.components.flatMap(row => row.toJSON().components);
    assert.deepEqual(buttons.map(button => button.label), game.choices);
    assert.equal(new Set(buttons.map(button => button.custom_id)).size, 4);
    assert.match(payload.embeds[0].toJSON().description, /15 seconds/);
    assert.equal(delays.at(-1), 15_000);
    const round = client.gameNight.sessions.get('guild').round;
    const right = click(round, 'right'), wrong = click(round, 'wrong', (game.correctIndex + 1) % 4);
    await interactionCreate.execute(wrong.interaction, client);
    await interactionCreate.execute(right.interaction, client);
    assert.match(right.result[0], /locked in/);
    assert.match(wrong.result[0], /locked in/);
    assert.deepEqual(awards, []);
    await tick();
    assert.deepEqual(awards, [['right']]);
    assert.ok(sent.at(-2).embeds[0].toJSON().fields.find(field => field.name.startsWith('Final round:')).value.includes('Answer: **' + game.solution + '**'));
    assert.equal(client.gameNight.hasSession('guild'), false);
  });
}

test('.quickgame status shows Champion awards and expiry without pinging anyone', async () => {
  const { client, msg, sent } = mockSetup();
  client.gameNight.champion.activeAwards = async () => [{ userId: 'winner', roleId: 'gold', expiresAt: 1800000000000 }];
  await messageCreate.execute(msg('.quickgame status'), client);
  assert.match(cardText(sent[0]), /Current Champions/);
  assert.equal(sent[0].embeds[0].toJSON().color, 0xF5B942);
  assert.match(cardText(sent[0]), /<@winner>.*expires <t:1800000000:R>/);
  assert.deepEqual(sent[0].allowedMentions, { parse: [] });
});
