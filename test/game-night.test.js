import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ChannelType, PermissionFlagsBits, PermissionsBitField } from 'discord.js';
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
  let deferred = 0;
  const interaction = {
    customId: `takina_night_${option}`, guildId: 'guild', channelId,
    message: { id: round.msg.id }, user: { id: userId },
    isButton: () => true, isChatInputCommand: () => false,
    reply: async (payload) => {
      const { flags } = payload;
      assert.equal(flags, undefined);
      result.push(cardText(payload));
    },
    deferUpdate: async () => { deferred++; },
  };
  return { interaction, result, deferred: () => deferred };
}
function mockSetup({ rounds = testRounds, freshQuestions, now = () => 1_770_000_000_000 } = {}) {
  const sent = [];
  const posted = [];
  const awards = [];
  const timers = new Map();
  const delays = [];
  let next = 0;
  let lease = null;
  const config = { channelId: 'event', adminChannelId: 'normal', gameType: 'random' };
  const makeChannel = (id) => ({
    id, type: ChannelType.GuildText, permissionsFor: () => ({ has: () => true }),
    async send(payload) {
      sent.push({ ...payload, channel: id });
      const current = { id: String(sent.length), author: { id: 'bot' }, payload };
      current.edit = async value => { current.payload = value; sent.push({ ...value, edited: true }); };
      posted.push(current);
      return current;
    },
  });
  const channel = makeChannel('event');
  const other = makeChannel('normal');
  const guild = { id: 'guild', channels: { cache: new Map([[channel.id, channel], [other.id, other]]) }, members: { me: {} }, roles: { cache: new Map() } };
  const client = { user: { id: 'bot' }, recentActivity: new Map() };
  client.scheduler = new GameScheduler(client);
  client.scheduler.questionFeeds = { refill: async () => {}, take: () => undefined };
  client.gameNight = new GameNight(client, {
    setTimer: (fn, ms) => { delays.push(ms); timers.set(++next, fn); return next; },
    clearTimer: (id) => timers.delete(id),
    chooseRounds: rounds ? () => rounds : undefined,
    freshQuestions,
    now,
    config: {
      settings: async () => config,
      claim: async (_id, token) => { if (lease) return false; lease = token; return true; },
      release: async (_id, token) => { if (lease === token) lease = null; },
    },
    champion: { settings: async () => ({}), setDuration: async (_guild, _member, duration) => `Duration: ${duration}`, award: async (_guild, id) => { awards.push(id); return 'Champion role awarded.'; } },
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
  return { sent, posted, awards, timers, delays, channel, other, guild, client, msg, tick, config };
}

test('everyone can answer all three rounds and correct guesses score at timeout only', async () => {
  const { sent, awards, client, msg, tick } = mockSetup();
  assert.equal(await client.gameNight.startNow(msg('').guild), null);
  const s = client.gameNight.sessions.get('guild');
  for (let i = 0; i < 3; i++) {
    const round = s.round;
    assert.match(cardText(sent.at(-1)), new RegExp('Round ' + (i + 1) + '/3'));
    assert.equal(sent.at(-1).components[0].components.length, 4);
    const a = click(round, '111'), b = click(round, '222'), bad = click(round, '333', 3);
    await interactionCreate.execute(click(round, '444', i, 'normal').interaction, client);
    await Promise.all([a, b, bad].map(x => interactionCreate.execute(x.interaction, client)));
    assert.deepEqual(a.result, []);
    assert.deepEqual(bad.result, []);
    assert.equal(a.deferred(), 1);
    assert.equal(bad.deferred(), 1);
    const duplicate = click(round, '333');
    await interactionCreate.execute(duplicate.interaction, client);
    assert.deepEqual(duplicate.result, []);
    assert.equal(duplicate.deferred(), 1);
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
test('an active Quick Game blocks only its own channel and can be cancelled', async () => {
  const { client, timers, other, guild } = mockSetup();
  client.scheduler.pendingChannels.set('guild', 'event');
  assert.match(await client.gameNight.startNow(guild), /regular Takina game/i);
  client.scheduler.pendingChannels.clear();
  assert.equal(await client.gameNight.startNow(guild), null);
  assert.equal((await client.scheduler._pickChannel(guild, { allowedChannels: [] })).id, other.id);
  assert.equal(await client.scheduler._pickChannel(guild, { allowedChannels: ['event'] }), null);
  assert.equal(await client.gameNight.cancel(guild), null);
  assert.equal(client.gameNight.state('guild').state, 'Cancelled');
  assert.equal(timers.size, 0);
  assert.equal(client.gameNight.hasSession('guild'), false);
});

test('a timed-out round scores nothing and advances separately from auto-games', async () => {
  const { client, msg, sent, tick, timers } = mockSetup();
  assert.equal(await client.gameNight.startNow(msg('').guild), null);
  await tick();
  assert.match(cardText(sent.at(-1)), /No points yet/);
  await tick();
  assert.match(cardText(sent.at(-1)), /Round 2\/3/);
  assert.equal(timers.size, 1);
  assert.equal(client.scheduler.active.size, 0);
});

test('regular scheduling retries when the only eligible channel is hosting Quick Game', async () => {
  const { client, msg, guild } = mockSetup();
  assert.equal(await client.gameNight.startNow(msg('').guild), null);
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
  assert.equal(await client.gameNight.startNow(msg('').guild), null);
  const session = client.gameNight.sessions.get('guild');
  assert.match(sent.at(-1).embeds[0].toJSON().description, /21354/);
  assert.deepEqual(sent.at(-1).components, []);
  const first = click(session.round, '111');
  await interactionCreate.execute(first.interaction, client);
  assert.equal(first.deferred(), 1);
  assert.deepEqual(first.result, []);
  await tick();
  assert.doesNotMatch(sent.at(-1).embeds[0].toJSON().description, /21354/);
  assert.equal(sent.at(-1).components[0].components.length, 4);
  await interactionCreate.execute(click(session.round, '111').interaction, client);
  await tick();
  assert.equal(session.scores.get('111'), 1);
});

test('no points means no champion award', async () => {
  const { client, msg, tick, awards, sent } = mockSetup();
  assert.equal(await client.gameNight.startNow(msg('').guild), null);
  for (let i = 0; i < 5; i++) await tick();
  const card = sent.at(-1).embeds[0].toJSON();
  assert.equal(sent.at(-2).embeds[0].toJSON().title, '📊 Quick Game results');
  assert.equal(sent.at(-1).content, undefined);
  assert.deepEqual(sent.at(-1).allowedMentions, { parse: [] });
  assert.match(card.description, /No winner this session/);
  assert.equal(card.fields.find(field => field.name === 'Champion reward').value, 'No role awarded this session.');
  assert.deepEqual(awards, []);
});

test('retired command aliases cannot start or configure a game', async () => {
  const { client, msg, sent, other } = mockSetup();
  assert.equal(await client.gameNight.command(msg('.gamenight start')), false);
  for (const command of ['stop', 'role @tester', 'duration 24h']) {
    await messageCreate.execute(msg('.quickgame ' + command, { channel: other }), client);
    assert.match(cardText(sent.at(-1)), /quickgame/i);
  }
  assert.equal(client.gameNight.hasSession('guild'), false);
});

test('announcing posts one role ping, then starts after exactly 60 seconds without another ping', async () => {
  const { client, guild, tick, sent, delays, config } = mockSetup();
  const game = client.gameNight;
  config.pingRoleId = 'notify';
  guild.roles.cache.set('notify', { id: 'notify', mentionable: true });
  assert.equal(await game.announce(guild), null);
  assert.equal(game.state(guild.id).state, 'Announced');
  assert.equal(game.isChannelActive(guild.id, 'event'), true);
  assert.deepEqual(delays, [60_000, 5_000]);
  assert.equal(sent[0].content, '<@&notify>');
  assert.deepEqual(sent[0].allowedMentions, { parse: [], roles: ['notify'] });
  assert.ok(JSON.stringify(sent[0].embeds[0].toJSON()).includes(':R>'));
  await tick();
  assert.equal(game.state(guild.id).state, 'Active');
  assert.equal(sent.filter(p => p.content).length, 1);
  assert.match(cardText(sent.at(-1)), /Round 1/);
});

test('the same announcement counts down without extra pings and stops refreshing on cancel', async () => {
  let now = 1_770_000_000_000;
  const { client, guild, sent, posted, timers, config } = mockSetup({ now: () => now });
  config.pingRoleId = 'notify';
  guild.roles.cache.set('notify', { id: 'notify', mentionable: true });
  const game = client.gameNight;
  const preview = (await game.preview(guild)).toJSON();
  assert.equal(preview.fields.find(f => f.name === 'Countdown').value, '60 seconds');
  assert.equal(await game.announce(guild), null);
  const announce = posted[0];
  assert.match(announce.payload.embeds[0].toJSON().fields.at(-1).value, /60s left/);
  assert.doesNotMatch(announce.payload.embeds[0].toJSON().description, /<#event>/);
  const session = game.sessions.get(guild.id);
  const tickCountdown = async () => {
    const id = session.countdownRefresh;
    const fire = timers.get(id);
    timers.delete(id);
    await fire();
  };
  now += 5_000;
  await tickCountdown();
  assert.match(cardText(announce.payload), /55s left/);
  now += 5_000;
  await tickCountdown();
  assert.match(cardText(announce.payload), /50s left/);
  assert.equal(posted.length, 1);
  assert.equal(sent.filter(payload => payload.content).length, 1);
  assert.deepEqual(announce.payload.allowedMentions, { parse: [] });
  const staleTick = timers.get(session.countdownRefresh);
  assert.equal(await game.cancel(guild), null);
  assert.equal(timers.size, 0);
  await staleTick();
  assert.match(cardText(announce.payload), /Quick Game cancelled/);
});

test('skipping a countdown starts just once; cancelling a countdown releases the channel', async () => {
  const { client, guild, sent, timers, tick } = mockSetup();
  const game = client.gameNight;
  assert.equal(await game.announce(guild), null);
  const contenders = await Promise.all([game.startNow(guild), game.startNow(guild)]);
  assert.equal(contenders.filter(x => x === null).length, 1);
  assert.equal(game.state(guild.id).state, 'Active');
  assert.equal(timers.size, 1);
  await tick();
  assert.equal(sent.filter(p => p.components?.[0]).length, 1);
  assert.equal(await game.cancel(guild), null);
  assert.equal(await game.announce(guild), null);
  assert.equal(await game.cancel(guild), null);
  assert.equal(game.isChannelActive(guild.id, 'event'), false);
  assert.equal(timers.size, 0);
});

test('a new instance does not replay an announced game or overlap its persisted claim', async () => {
  const { client, guild, sent } = mockSetup();
  const prior = client.gameNight;
  assert.equal(await prior.announce(guild), null);
  const replacement = new GameNight(client, { config: prior.config, champion: prior.champion });
  assert.equal(replacement.state(guild.id).state, 'Idle');
  assert.equal(sent.length, 1);
  assert.ok(await replacement.startNow(guild));
  assert.equal(sent.length, 1);
  await prior.cancel(guild);
});

test('single-game selection retains each game; random mix draws five distinct games', () => {
  const types = ['emoji', 'odd', 'memory', 'anagram', 'double', 'count', 'alpha', 'gap', 'riddle', 'typing'];
  for (const id of types) assert.deepEqual(pickNightRounds(Math.random, id).map(g => g.id), [id]);
  assert.equal(new Set(pickNightRounds().map(g => g.id)).size, 5);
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
  assert.equal(await client.gameNight.startNow(msg('').guild), null);
  const payload = sent[0];
  assert.match(payload.embeds[0].toJSON().description, /What does this phrase mean\?/);
  assert.match(payload.embeds[0].toJSON().description, /15 seconds/);
  assert.deepEqual(payload.components.map(row => row.toJSON().components.length), [2, 2]);
  assert.deepEqual(delays, [15_000]);
  const round = client.gameNight.sessions.get('guild').round;
  now += 14_999;
  const early = click(round, 'early');
  await interactionCreate.execute(early.interaction, client);
  assert.equal(early.deferred(), 1);
  assert.deepEqual(early.result, []);
  now++;
  const late = click(round, 'late');
  await interactionCreate.execute(late.interaction, client);
  assert.equal(late.deferred(), 1);
  assert.deepEqual(late.result, []);
  assert.equal(round.guesses.size, 1);
});

test('Memory Flash keeps its reveal and also gets a full 15-second answer window', async () => {
  const memory = sampleRound('memory');
  const { client, msg, sent, delays, tick } = mockSetup({ rounds: [memory] });
  assert.equal(await client.gameNight.startNow(msg('').guild), null);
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
    assert.equal(await client.gameNight.startNow(msg('').guild), null);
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
    assert.equal(right.deferred(), 1);
    assert.equal(wrong.deferred(), 1);
    assert.deepEqual(right.result, []);
    assert.deepEqual(wrong.result, []);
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

test('deleted game channel cancels an announcement without starting or awarding anything', async () => {
  const { client, sent, guild, tick, awards } = mockSetup();
  assert.equal(await client.gameNight.announce(guild), null);
  guild.channels.cache.delete('event');
  await tick();
  assert.equal(client.gameNight.state(guild.id).state, 'Cancelled');
  assert.deepEqual(awards, []);
  assert.equal(sent.filter(p => p.components?.length).length, 0);
  assert.ok(sent.some(p => p.embeds?.[0]?.toJSON().title === 'Quick Game cancelled'));
});

test('correct and incorrect totals are public only after the round closes', async () => {
  const { client, guild, tick, sent } = mockSetup({ rounds: [testRounds[0]] });
  assert.equal(await client.gameNight.startNow(guild), null);
  const round = client.gameNight.sessions.get(guild.id).round;
  const a = click(round, 'first'), b = click(round, 'second', 3);
  for (const player of [a, b]) {
    await interactionCreate.execute(player.interaction, client);
    assert.equal(player.deferred(), 1);
    assert.deepEqual(player.result, []);
  }
  assert.doesNotMatch(cardText(sent.at(-1)), /1 correct|1 incorrect/);
  await tick();
  assert.match(cardText(sent.at(-2)), /1 correct.*1 incorrect/);
  assert.match(cardText(sent.at(-2)), /Answer: \*\*Apple\*\*/);
});

test('stale answer clicks never add an alert to the game channel', async () => {
  const { client } = mockSetup();
  const fake = { msg: { id: 'old' }, game: testRounds[0] };
  const first = click(fake, '111'), second = click(fake, '222');
  await interactionCreate.execute(first.interaction, client);
  await interactionCreate.execute(second.interaction, client);
  assert.deepEqual(first.result, []);
  assert.equal(first.deferred(), 1);
  assert.deepEqual(second.result, []);
  assert.equal(second.deferred(), 1);
});

test('standard launch draws five distinct types and plays them all', async () => {
  const { client, guild, tick, sent, awards } = mockSetup({ rounds: null });
  assert.equal(await client.gameNight.startNow(guild), null);
  const session = client.gameNight.sessions.get(guild.id);
  assert.equal(session.rounds.length, 5);
  assert.equal(new Set(session.rounds.map(round => round.id)).size, 5);
  for (let index = 0; index < 5; index++) {
    const round = session.round;
    if (round.game.reveal) await tick();
    assert.match(cardText(sent.at(-1)), new RegExp('Round ' + (index + 1) + '/5'));
    await interactionCreate.execute(click(round, '111').interaction, client);
    await tick();
    if (index < 4) await tick();
  }
  assert.deepEqual(awards, [['111']]);
  assert.match(cardText(sent.at(-2)), /<@111>: 5/);
  assert.equal(client.gameNight.state(guild.id).state, 'Completed');
});

test('a cached fresh riddle keeps the same game type and only credits its source after closing', async () => {
  const riddle = { ...testRounds[0], id: 'riddle' };
  let taken = 0, warmed = 0;
  const { client, guild, tick, sent } = mockSetup({
    rounds: [riddle],
    freshQuestions: {
      refill: async () => { warmed++; },
      take: () => { taken++; return { ...riddle, prompt: 'Which year was this?', choices: ['1901','1902','1903','1904'],
        solution: '1901', sourceUrl: 'https://en.wikipedia.org/wiki/Example' }; },
    },
  });
  assert.equal(await client.gameNight.startNow(guild), null);
  assert.equal(warmed, 1);
  assert.equal(taken, 1);
  const session = client.gameNight.sessions.get(guild.id);
  assert.equal(session.round.game.id, 'riddle');
  assert.match(cardText(sent.at(-1)), /Which year was this/);
  assert.doesNotMatch(cardText(sent.at(-1)), /wikipedia/);
  await tick();
  assert.match(cardText(sent.at(-2)), /Source: Wikipedia.*https:\/\/en\.wikipedia\.org\/wiki\/Example/);
});

test('a failed optional fetch leaves the local riddle playable immediately', async () => {
  const riddle = { ...testRounds[0], id: 'riddle' };
  const { client, guild, sent } = mockSetup({
    rounds: [riddle],
    freshQuestions: {
      refill: async () => { throw new Error('provider unavailable'); },
      take: () => undefined,
    },
  });
  assert.equal(await client.gameNight.startNow(guild), null);
  assert.match(cardText(sent.at(-1)), /Sample round/);
  assert.equal(client.gameNight.sessions.get(guild.id).round.game, riddle);
});

test('a member can start a casual five-round game without consulting rewards or sending pings', async () => {
  const { client, guild, tick, sent, awards, config } = mockSetup({ rounds: null, freshQuestions: {
    refill: async () => assert.fail('Casual games must not use the external question feed'),
    take: () => assert.fail('Casual games must use bundled questions'),
  } });
  client.gameNight.champion.settings = async () => assert.fail('Casual games do not consult reward config');
  config.gameType = 'typing';
  config.pingRoleId = 'notify';
  assert.equal(await client.gameNight.startCasual(guild, 'event'), null);
  const session = client.gameNight.sessions.get('guild');
  assert.ok(session);
  assert.equal(session.practice, true);
  assert.equal(session.rounds.length, 5);
  assert.equal(new Set(session.rounds.map(game => game.id)).size, 5);
  for (let index = 0; index < 5; index++) {
    if (session.round.game.reveal) await tick();
    await interactionCreate.execute(click(session.round, '111').interaction, client);
    await tick();
    if (index < 4) await tick();
  }
  assert.deepEqual(awards, []);
  assert.equal(client.gameNight.state('guild').practice, true);
  assert.match(cardText(sent.at(-1)), /Casual Quick Game winner/);
  assert.equal(sent.at(-1).embeds[0].data.footer, undefined);
  assert.ok(sent.every(post => !post.content));
});

test('an elsewhere casual start cannot skip a Champion countdown', async () => {
  const { client, msg, other, guild, sent, timers } = mockSetup();
  assert.equal(client.gameNight.state(guild.id).state, 'Idle');
  assert.equal(await client.gameNight.announce(guild), null);
  assert.match(await client.gameNight.startCasual(guild, other.id), /already|progress/i);
  assert.equal(client.gameNight.state(guild.id).state, 'Announced');
  assert.equal(timers.size, 2);
});

test('only Manage Server can announce a Champion event from another channel; it starts after 60 seconds', async () => {
  const { client, msg, other, sent, tick, awards, guild, config, delays } = mockSetup({ rounds: [testRounds[0]] });
  config.pingRoleId = 'ping';
  guild.roles.cache.set('ping', { id: 'ping', mentionable: true });
  await messageCreate.execute(msg('.quickgame reward', { channel: other, permissions: new PermissionsBitField() }), client);
  assert.match(cardText(sent.at(-1)), /Manage Server/);
  assert.equal(client.gameNight.hasSession('guild'), false);
  await messageCreate.execute(msg('.quickgame reward', { channel: other }), client);
  const game = client.gameNight.sessions.get('guild');
  assert.equal(game.practice, false);
  assert.equal(game.channel.id, 'event');
  assert.equal(game.phase, 'Announced');
  assert.equal(game.round, null);
  assert.deepEqual(delays, [60_000, 5_000]);
  assert.equal(sent[1].content, '<@&ping>');
  assert.deepEqual(sent[1].allowedMentions, { parse: [], roles: ['ping'] });
  assert.equal(sent[1].channel, 'event');
  assert.equal(sent[2].channel, 'normal');
  await tick();
  assert.equal(game.phase, 'Active');
  assert.match(cardText(sent.at(-1)), /Round 1\/1/);
  await interactionCreate.execute(click(game.round, '111').interaction, client);
  await tick();
  assert.deepEqual(awards, [['111']]);
  assert.equal(sent.at(-1).content, '<@111>');
});

test('casual cooldown does not block the admin reward shortcut', async () => {
  const { client, msg, guild, other } = mockSetup();
  assert.equal(await client.gameNight.startCasual(guild, 'event'), null);
  assert.equal(await client.gameNight.cancel(guild), null);
  assert.match(await client.gameNight.startCasual(guild, 'event'), /casual game can start/i);
  assert.equal(client.gameNight.hasSession('guild'), false);
  await messageCreate.execute(msg('.quickgame reward', { channel: other }), client);
  assert.ok(!client.gameNight.state(guild.id).practice);
  assert.equal(client.gameNight.state(guild.id).state, 'Announced');
});

test('retired direct start points to .qg without starting or posting a round', async () => {
  const { client, msg, sent, guild } = mockSetup();
  await messageCreate.execute(msg('.quickgame start', { permissions: new PermissionsBitField() }), client);
  assert.match(cardText(sent.at(-1)), /\.qg/);
  assert.equal(client.gameNight.state(guild.id).state, 'Idle');
});

test('a reward announcement from the game channel does not post admin confirmations there', async () => {
  const { client, guild, msg, sent, config } = mockSetup();
  const reactions = [];
  await messageCreate.execute({ ...msg('.quickgame reward'), react: async emoji => reactions.push(emoji) }, client);
  assert.equal(client.gameNight.state(guild.id).state, 'Announced');
  assert.equal(sent.filter(p => p.channel === 'event').length, 1);
  assert.ok(reactions.length <= 1);
  await client.gameNight.cancel(guild);
  sent.length = 0;
  config.pingRoleId = 'missing-role';
  await messageCreate.execute({ ...msg('.quickgame reward'), react: async emoji => reactions.push(emoji) }, client);
  assert.equal(client.gameNight.state(guild.id).state, 'Cancelled');
  assert.equal(sent.filter(p => p.channel === 'event').length, 0);
  assert.match(cardText(sent.find(p => p.channel === 'normal')), /role/i);
});

test('a regular member opens .qg and starts there with the button, without role settings or pings', async () => {
  const { client, guild, msg, posted, other, config, sent, tick, awards } = mockSetup({ rounds: [testRounds[0]] });
  const permissions = new PermissionsBitField();
  delete config.channelId;
  await messageCreate.execute(msg('.qg', { permissions, channel: other }), client);
  assert.equal(sent[0].channel, other.id);
  const menu = posted[0];
  const control = menu.payload.components[0].toJSON().components[0];
  assert.match(control.label, /Start Game/i);
  assert.equal(client.gameNight.hasSession(guild.id), false);
  let acknowledged = 0;
  const press = {
    isButton: () => true, isChatInputCommand: () => false, customId: control.custom_id,
    message: menu, guild, guildId: guild.id, channelId: other.id, user: { id: 'member' },
    deferUpdate: async () => { acknowledged++; press.deferred = true; },
    editReply: value => menu.edit(value),
    followUp: async () => assert.fail('No extra message from the menu click'),
  };
  await Promise.all([interactionCreate.execute(press, client), interactionCreate.execute({ ...press }, client)]);
  assert.equal(acknowledged, 2);
  const session = client.gameNight.sessions.get(guild.id);
  assert.ok(session?.practice);
  assert.equal(session.round.msg.payload.embeds[0].data.footer, undefined);
  assert.equal(session.channel.id, other.id);
  assert.equal(menu.payload.components.length, 0);
  await interactionCreate.execute(click(session.round, 'member', 0, other.id).interaction, client);
  await tick();
  assert.equal(awards.length, 0);
  assert.equal(sent.filter(post => post.content).length, 0);
  assert.match(cardText(sent.at(-1)), /Casual Quick Game winner/);
  assert.equal(sent.at(-1).embeds[0].data.description, '<@member> won the game!');
  assert.deepEqual(sent.at(-1).allowedMentions, { parse: [] });
});

test('a latecomer who wins on speed leads every scoreboard, including the top 20', async () => {
  let now = 1_770_000_000_000;
  const { client, guild, sent, tick, awards } = mockSetup({ rounds: testRounds.slice(0, 2), now: () => now });
  const game = client.gameNight;
  await game.startNow(guild);
  const session = game.sessions.get(guild.id);
  now += 2_000;
  for (let i = 0; i < 20; i++) await game.button(click(session.round, 'player' + i).interaction);
  await tick();
  await tick();
  now += 500;
  await game.button(click(session.round, 'fast').interaction);
  await tick();
  assert.deepEqual(awards, [['fast']]);
  const results = sent.at(-2).embeds[0].toJSON().fields[0].value;
  assert.match(results, /^<@fast>: 1\n<@player0>: 1/);
  assert.match(results, /\+1 more$/);
  assert.equal(game.state(guild.id).scores, results);
  assert.equal((await game.status(guild)).toJSON().fields.find(f => f.name === 'Scoreboard').value, results);
});

test('the live scoreboard uses cumulative correct-answer time, with points taking priority', async () => {
  let now = 1_770_000_000_000;
  const { client, guild, sent, tick } = mockSetup({ now: () => now });
  const game = client.gameNight;
  await game.startNow(guild);
  const session = game.sessions.get(guild.id);
  const guess = async (id, delay) => {
    now += delay;
    await game.button(click(session.round, id).interaction);
  };
  await guess('A', 300);
  await guess('B', 500);
  await tick();
  await tick();
  await guess('C', 50);
  await guess('B', 50);
  await guess('A', 1100);
  await tick();
  const order = '<@B>: 2\n<@A>: 2\n<@C>: 1';
  assert.equal(game.state(guild.id).scores, order);
  assert.equal(sent.at(-1).embeds[0].toJSON().fields[0].value, order);
});

test('a failed first casual post releases the lock and allows an immediate retry', async () => {
  const { client, guild, channel, timers } = mockSetup();
  const game = client.gameNight;
  const send = channel.send;
  channel.send = async () => { throw new Error('transient post failure'); };
  assert.match(await game.startCasual(guild, channel.id), /try again/i);
  assert.equal(timers.size, 0);
  channel.send = send;
  assert.equal(await game.startCasual(guild, channel.id), null);
  assert.equal(game.state(guild.id).state, 'Active');
});

test('a missed countdown update recovers without moving the deadline or pinging again', async () => {
  let now = 1_770_000_000_000;
  const { client, guild, posted, timers, config, sent } = mockSetup({ now: () => now });
  config.pingRoleId = 'notify';
  guild.roles.cache.set('notify', { id: 'notify', mentionable: true });
  const game = client.gameNight;
  await game.announce(guild);
  const session = game.sessions.get(guild.id);
  const deadline = session.startsAt;
  const edit = posted[0].edit;
  posted[0].edit = async () => { throw new Error('transient edit failure'); };
  for (let i = 0; i < 2; i++) {
    now += 5000;
    const id = session.countdownRefresh;
    const fire = timers.get(id);
    assert.ok(fire, 'the countdown should keep updating');
    timers.delete(id);
    await fire();
    posted[0].edit = edit;
  }
  assert.equal(session.startsAt, deadline);
  assert.match(cardText(posted[0].payload), /50s left/);
  assert.equal(sent.filter(p => p.content).length, 1);
});

test('a slow countdown edit cannot hold up the first question or overwrite the started card', async () => {
  const { client, guild, posted, timers } = mockSetup();
  const game = client.gameNight;
  await game.announce(guild);
  const session = game.sessions.get(guild.id);
  const edit = posted[0].edit;
  let resume;
  const hold = new Promise(resolve => { resume = resolve; });
  posted[0].edit = async payload => { await hold; await edit(payload); };
  const tick = timers.get(session.countdownRefresh)();
  await new Promise(resolve => setImmediate(resolve));
  const start = timers.get(session.timer)();
  await new Promise(resolve => setImmediate(resolve));
  try {
    assert.ok(session.round?.ready, 'first question should be open at the deadline');
  } finally {
    resume();
    await Promise.all([tick, start, session.announcementEdits]);
  }
  assert.match(cardText(posted[0].payload), /Quick Game started/);
  assert.equal(posted.length, 2);
});

test('cancelling during a pending Memory Flash edit leaves no clickable answers', async () => {
  const { client, guild, posted, tick, timers, awards } = mockSetup({ rounds: [sampleRound('memory')] });
  const game = client.gameNight;
  await game.startNow(guild);
  const question = posted[0];
  const edit = question.edit;
  let resume;
  const hold = new Promise(resolve => { resume = resolve; });
  question.edit = async payload => {
    if (payload.components?.length) await hold;
    await edit(payload);
  };
  const opening = tick();
  await game.cancel(guild);
  resume();
  await opening;
  assert.deepEqual(question.payload.components, []);
  assert.equal(timers.size, 0);
  assert.deepEqual(awards, []);
});

test('leaving during a countdown clears both timers and releases the guild for a fresh game', async () => {
  const { client, guild, timers, posted } = mockSetup();
  const game = client.gameNight;
  await game.announce(guild);
  const callbacks = [...timers.values()];
  game.clear(guild.id);
  assert.equal(timers.size, 0);
  assert.equal(await game.startNow(guild), null);
  for (const callback of callbacks) await callback();
  assert.equal(posted.length, 2);
  assert.equal(game.state(guild.id).state, 'Active');
});

test('leaving before a database claim resolves cannot resurrect a Quick Game', async () => {
  const { client, guild, timers, posted } = mockSetup();
  const game = client.gameNight;
  let resume, signal;
  const hold = new Promise(resolve => { resume = resolve; });
  const entered = new Promise(resolve => { signal = resolve; });
  const claim = game.config.claim;
  game.config.claim = async (...args) => { signal(); await hold; return claim(...args); };
  const launch = game.announce(guild);
  await entered;
  game.clear(guild.id);
  resume();
  await launch;
  assert.equal(posted.length, 0);
  assert.equal(timers.size, 0);
  assert.equal(game.state(guild.id).state, 'Idle');
  assert.equal(await game.startNow(guild), null);
});

test('bot clicks cannot score or win a Champion role', async () => {
  const { client, guild, awards, tick } = mockSetup({ rounds: [testRounds[0]] });
  const game = client.gameNight;
  await game.startNow(guild);
  const { round } = game.sessions.get(guild.id);
  const bot = click(round, 'bot');
  bot.interaction.user.bot = true;
  await game.button(bot.interaction);
  assert.equal(bot.deferred(), 1);
  assert.equal(round.guesses.size, 0);
  await tick();
  assert.deepEqual(awards, []);
});

test('a stale casual start button cannot start a game after the bot leaves and rejoins', async () => {
  const { client, guild, posted, msg, channel } = mockSetup();
  await messageCreate.execute(msg('.qg'), client);
  const menu = posted[0];
  client.gameNight.clear(guild.id);
  await interactionCreate.execute({
    isButton: () => true, isChatInputCommand: () => false,
    customId: menu.payload.components[0].toJSON().components[0].custom_id,
    message: menu, guild, guildId: guild.id, channelId: channel.id, user: { id: 'member' },
    deferUpdate: async () => {}, editReply: async () => {},
  }, client);
  assert.equal(client.gameNight.state(guild.id).state, 'Idle');
  assert.equal(posted.length, 1);
});
