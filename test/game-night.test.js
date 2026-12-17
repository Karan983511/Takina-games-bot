import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ChannelType, MessageFlags, PermissionFlagsBits, PermissionsBitField } from 'discord.js';
import { GameNight } from '../src/handlers/gameNight.js';
import { GameScheduler } from '../src/handlers/gameScheduler.js';
import messageCreate from '../src/events/messageCreate.js';
import interactionCreate from '../src/events/interactionCreate.js';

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
    reply: async ({ content, flags }) => {
      assert.equal(flags, MessageFlags.Ephemeral);
      result.push(content);
    },
  };
  return { interaction, result };
}
function mockSetup({ rounds = testRounds } = {}) {
  const sent = [];
  const awards = [];
  const timers = new Map();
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
    setTimer: (fn) => { timers.set(++next, fn); return next; },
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
  return { sent, awards, timers, channel, other, guild, client, msg, tick };
}

test('everyone can answer all three rounds and correct guesses score at timeout only', async () => {
  const { sent, awards, client, msg, tick } = mockSetup();
  await messageCreate.execute(msg('.quickgame start'), client);
  const s = client.gameNight.sessions.get('guild');
  for (let i = 0; i < 3; i++) {
    const round = s.round;
    assert.match(sent.at(-1).content, new RegExp('Round ' + (i + 1) + '/3'));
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
  assert.match(sent.at(-1).content, /Congratulations, <@111>!.*Fastest correct/);
  assert.deepEqual(sent.at(-1).allowedMentions.parse, []);
  assert.equal(client.gameNight.hasSession('guild'), false);
});
test('only admins start and stop; an active event is isolated to one channel', async () => {
  const { client, msg, sent, timers, other, guild } = mockSetup();
  await messageCreate.execute(msg('.quickgame start', { permissions: new PermissionsBitField() }), client);
  assert.match(sent.at(-1).content, /Manage Server/);
  assert.equal(client.gameNight.hasSession('guild'), false);

  client.scheduler.pendingChannels.set('guild', 'event');
  await messageCreate.execute(msg('.quickgame start'), client);
  assert.match(sent.at(-1).content, /regular Takina game/);
  client.scheduler.pendingChannels.clear();
  await messageCreate.execute(msg('.quickgame start'), client);
  assert.equal((await client.scheduler._pickChannel(guild, { allowedChannels: [] })).id, other.id);
  assert.equal(await client.scheduler._pickChannel(guild, { allowedChannels: ['event'] }), null);
  await messageCreate.execute(msg('.quickgame stop', { channel: other }), client);
  assert.match(sent.at(-1).content, /where it started/);
  await messageCreate.execute(msg('.quickgame stop'), client);
  assert.match(sent.at(-1).content, /stopped/);
  assert.equal(timers.size, 0);
  assert.equal(client.gameNight.hasSession('guild'), false);
});

test('a timed-out round scores nothing and advances separately from auto-games', async () => {
  const { client, msg, sent, tick, timers } = mockSetup();
  await messageCreate.execute(msg('.quickgame start'), client);
  await tick();
  assert.match(sent.at(-1).content, /No points yet/);
  await tick();
  assert.match(sent.at(-1).content, /Round 2\/3/);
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
  assert.match(sent.at(-1).content, /No winner this session/);
  assert.deepEqual(awards, []);
});

test('the duration command routes through messageCreate to the Champion service', async () => {
  const { client, msg, sent } = mockSetup();
  await messageCreate.execute(msg('.quickgame duration 7d'), client);
  assert.equal(sent.at(-1).content, 'Duration: 7d');
  await messageCreate.execute(msg('.quickgame start'), client);
  await messageCreate.execute(msg('.quickgame duration 24h'), client);
  assert.match(sent.at(-1).content, /End the current Quick Game/);
});

test('only the configured notification role is pinged by a scheduled start', async () => {
  const { client, guild, channel, tick, sent } = mockSetup();
  await client.gameNight.startNight(guild, channel, { pingRoleId: 'pink' });
  assert.match(sent[0].content, /^<@&pink>/);
  assert.deepEqual(sent[0].allowedMentions, { parse: [], roles: ['pink'] });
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
  assert.match(sent[0].content, /^Quick Game: `\.quickgame start`/);
  await messageCreate.execute(msg('.quickgame start'), client);
  assert.match(sent[1].content, /\*\*Quick Game is on!\*\*/);
});
