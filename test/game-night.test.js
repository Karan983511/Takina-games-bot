import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ChannelType, MessageFlags, PermissionFlagsBits, PermissionsBitField } from 'discord.js';
import { GameNight } from '../src/handlers/gameNight.js';
import { GameScheduler } from '../src/handlers/gameScheduler.js';
import messageCreate from '../src/events/messageCreate.js';
import interactionCreate from '../src/events/interactionCreate.js';

const admin = new PermissionsBitField(PermissionFlagsBits.ManageGuild);
function mockSetup() {
  const sent = [];
  const timers = new Map();
  let next = 0;
  const makeChannel = (id) => ({
    id, type: ChannelType.GuildText, permissionsFor: () => ({ has: () => true }),
    async send(payload) {
      sent.push({ ...payload, channel: id });
      return { id: String(sent.length), edit: async () => {} };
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
  return { sent, timers, channel, other, guild, client, msg, tick };
}

test('three live entry-point rounds award one point each and leave regular config alone', async () => {
  const { sent, client, msg, tick, other } = mockSetup();
  await messageCreate.execute(msg('.gamenight start'), client);
  let s = client.gameNight.sessions.get('guild');
  assert.match(sent[0].content, /Round 1\/3/);
  assert.equal(await client.gameNight.answer(msg(String(s.round.game.answer), { channel: other })), false);
  await client.gameNight.answer(msg(String(s.round.game.answer)));
  await tick();
  s = client.gameNight.sessions.get('guild');
  assert.match(sent.at(-1).content, /Round 2\/3/);
  await client.gameNight.answer(msg(s.round.game.answer, { author: '222' }));
  await tick();
  const round = s.round;
  const interaction = (id) => ({
    customId: `takina_night_${round.game.correctIndex}`, guildId: 'guild', channelId: 'event',
    message: { id: round.msg.id }, user: { id }, isButton: () => true, isChatInputCommand: () => false,
    reply: async (payload) => assert.equal(payload.flags, MessageFlags.Ephemeral),
    deferUpdate: async () => {},
  });
  await Promise.all([interactionCreate.execute(interaction('111'), client), interactionCreate.execute(interaction('333'), client)]);
  assert.equal(s.scores.get('111'), 2);
  assert.equal(s.scores.get('222'), 1);
  assert.equal(s.scores.has('333'), false);
  assert.match(sent.at(-1).content, /Champion: <@111>/);
  assert.deepEqual(sent.at(-1).allowedMentions.parse, []);
  assert.equal(client.gameNight.hasSession('guild'), false);
});

test('only admins start and stop; an active event is isolated to one channel', async () => {
  const { client, msg, sent, timers, other, guild } = mockSetup();
  await messageCreate.execute(msg('.gamenight start', { permissions: new PermissionsBitField() }), client);
  assert.match(sent.at(-1).content, /Manage Server/);
  assert.equal(client.gameNight.hasSession('guild'), false);

  client.scheduler.pendingChannels.set('guild', 'event');
  await messageCreate.execute(msg('.gamenight start'), client);
  assert.match(sent.at(-1).content, /regular Takina game/);
  client.scheduler.pendingChannels.clear();
  await messageCreate.execute(msg('.gamenight start'), client);
  assert.equal((await client.scheduler._pickChannel(guild, { allowedChannels: [] })).id, other.id);
  assert.equal(await client.scheduler._pickChannel(guild, { allowedChannels: ['event'] }), null);
  await messageCreate.execute(msg('.gamenight stop', { channel: other }), client);
  assert.match(sent.at(-1).content, /where it started/);
  await messageCreate.execute(msg('.gamenight stop'), client);
  assert.match(sent.at(-1).content, /stopped/);
  assert.equal(timers.size, 0);
  assert.equal(client.gameNight.hasSession('guild'), false);
});

test('a timed-out round scores nothing and advances separately from auto-games', async () => {
  const { client, msg, sent, tick, timers } = mockSetup();
  await messageCreate.execute(msg('.gamenight start'), client);
  await tick();
  assert.match(sent.at(-1).content, /No points yet/);
  await tick();
  assert.match(sent.at(-1).content, /Round 2\/3/);
  assert.equal(timers.size, 1);
  assert.equal(client.scheduler.active.size, 0);
});

test('regular scheduling retries when the only eligible channel is hosting Game Night', async () => {
  const { client, msg, guild } = mockSetup();
  await messageCreate.execute(msg('.gamenight start'), client);
  client.guilds = { cache: new Map([[guild.id, guild]]) };
  client.config = { get: () => ({ allowedChannels: ['event'] }), enabledGames: () => ['math'] };
  const retried = [];
  client.scheduler._scheduleNext = (id) => retried.push(id);
  await client.scheduler._runGame(guild.id);
  assert.deepEqual(retried, [guild.id]);
});


test('Game Night preloads and can use an online trivia question without touching regular settings', async () => {
  const { client, msg, tick, sent } = mockSetup();
  const requests = [];
  client.scheduler.questionFeeds = {
    refill: async (key) => { requests.push(key); },
    take: (key) => key === 'trivia' ? { question: 'Which answer matches?', correct: 'One', wrong: ['Two', 'Three', 'Four'] } : undefined,
  };
  await messageCreate.execute(msg('.gamenight start'), client);
  assert.deepEqual(requests, ['trivia']);
  await tick();
  await tick();
  await tick();
  await tick();
  assert.match(sent.at(-1).embeds[0].toJSON().description, /Open Trivia DB/);
});
