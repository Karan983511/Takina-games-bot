import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ChannelType, PermissionFlagsBits } from 'discord.js';
import { parseWeekly, chooseWeeklyStart, canPingNight, createNightSchedule } from '../src/services/gameNightSchedule.js';
import { GameNight } from '../src/handlers/gameNight.js';
import messageCreate from '../src/events/messageCreate.js';

const local = parseWeekly('Saturday', '20:00', 'Asia/Kolkata', '22:00');
const start = Date.parse('2026-12-19T14:30:00Z');

test('weekly selection stays within the local window, including fixed times and DST gaps', () => {
  const cfg = { ...local, enabled: true, channelId: 'main' };
  assert.equal(local.weekday, 'Sat');
  assert.equal(parseWeekly('Funday', '20:00', 'Asia/Kolkata'), null);
  assert.equal(parseWeekly('Saturday', '25:00', 'Asia/Kolkata'), null);
  assert.equal(parseWeekly('Saturday', '20:00', 'Invented/Zone'), null);
  assert.equal(parseWeekly('Saturday', '20:00', 'Asia/Kolkata', '19:00'), null);
  assert.equal(chooseWeeklyStart({ ...cfg, enabled: false }, start), null);
  assert.equal(chooseWeeklyStart(cfg, start - 90_000, () => 0).nextAt, start);
  assert.equal(chooseWeeklyStart(cfg, start - 90_000, () => 0.99).nextAt, start + 119 * 60_000);
  assert.equal(chooseWeeklyStart({ ...cfg, endTime: null }, start - 90_000, () => 0.99).nextAt, start);
  assert.equal(chooseWeeklyStart({ ...cfg, lastSlot: '2026-12-19' }, start, () => 0).nextDate, '2026-12-26');
  const dst = { ...parseWeekly('Sunday','02:30','America/New_York'), enabled: true, channelId: 'main' };
  assert.equal(chooseWeeklyStart(dst, Date.parse('2026-03-07T12:00:00Z'), () => 0).nextDate, '2026-03-15');
});

function fixture({ mentionable = true } = {}) {
  const cfg = { ...local, enabled: true, guildId: 'guild', channelId: 'main', pingRoleId: 'pink' };
  let clock = start - 120_000;
  let busy = false;
  const calls = [];
  const model = {
    findOne: () => ({ lean: async () => ({ ...cfg }) }),
    updateOne: async (filter, update, opts) => {
      if (!opts?.upsert && !Object.entries(filter).every(([k,v]) => (cfg[k] ?? null) === v)) return { modifiedCount: 0 };
      Object.assign(cfg, update.$set);
      return { modifiedCount: 1 };
    },
  };
  const channel = {
    id: 'main', type: ChannelType.GuildText,
    permissionsFor: () => ({ has: flags => Array.isArray(flags) }),
    send: async (data) => { calls.push(['send', data]); return { createdTimestamp: clock }; },
  };
  const guild = { id: 'guild', channels: { cache: new Map([['main', channel]]) },
    members: { me: {} }, roles: { cache: new Map([['pink', { id: 'pink', mentionable }], ['reward', { id: 'reward' }]]) } };
  const client = { guilds: { cache: new Map([[guild.id, guild]]) }, scheduler: { isChannelBusy: () => busy } };
  const game = {
    hasSession: () => false, startNight: async (...args) => { calls.push(['start', ...args]); return null; },
    champion: { settings: async () => ({ roleId:'reward', durationText:'7d' }) },
  };
  const boot = () => createNightSchedule({ model, now: () => new Date(clock), random: () => 0, setTimeoutFn: () => null });
  return { boot, client, guild, game, cfg, calls, channel, setClock: v => { clock = v; }, setBusy: v => { busy = v; } };
}

test('one pre-game ping explains rounds and reward; restart keeps the time and does not ping twice', async () => {
  const f = fixture(), service = f.boot();
  const first = await service.nextFor('guild');
  assert.equal(first.startsAt, start);
  assert.deepEqual(f.calls, []);
  f.setClock(start - 60_000);
  await Promise.all([service.tick(f.client, f.game), f.boot().tick(f.client, f.game)]);
  assert.equal(f.calls.length, 1);
  const notice = f.calls[0][1];
  assert.deepEqual(notice.allowedMentions, { parse: [], roles: ['pink'] });
  assert.equal(notice.content, '<@&pink>');
  const card = notice.embeds[0].toJSON();
  assert.match(card.title, /60 seconds/);
  assert.match(card.fields.find(field => field.name === 'How to play').value, /Three rounds, four choices/);
  assert.match(card.fields.find(field => field.name.includes('Reward')).value, /<@&reward> · 7d/);
  assert.equal((await service.nextFor('guild')).announced, true);
  assert.equal(service.isPendingInChannel('guild','main'), true);

  const restarted = f.boot();
  f.setClock(start - 1);
  await restarted.tick(f.client, f.game);
  assert.equal(f.calls.length, 1);
  f.setClock(start);
  await Promise.all([restarted.tick(f.client, f.game), f.boot().tick(f.client, f.game)]);
  assert.equal(f.calls.length, 2);
  assert.equal(f.calls[1][0], 'start');
  assert.equal(f.calls[1][2].id, 'main');
  assert.equal(f.calls[1][3].pingRoleId, null);
  assert.equal((await restarted.nextFor('guild')).startsAt, start + 7 * 86_400_000);
});

test('announcement sent five seconds into the window still gives a full minute', async () => {
  const f = fixture(), service = f.boot();
  await service.nextFor('guild');
  f.setClock(start - 55_000);
  await service.tick(f.client, f.game);
  f.setClock(start);
  await service.tick(f.client, f.game);
  assert.equal(f.calls.length, 1);
  f.setClock(start + 5000);
  await service.tick(f.client, f.game);
  assert.equal(f.calls[1][0], 'start');
});

test('turning off an announced start or missing the timing window never starts or resends it', async () => {
  const f = fixture(), service = f.boot();
  await service.nextFor('guild');
  f.setClock(start - 60_000);
  await service.tick(f.client, f.game);
  await service.save('guild', { enabled: false });
  f.setClock(start);
  await f.boot().tick(f.client, f.game);
  assert.equal(f.calls.length, 1);

  const missed = fixture(), other = missed.boot();
  await other.nextFor('guild');
  missed.setBusy(true);
  missed.setClock(start - 60_000);
  await other.tick(missed.client, missed.game);
  missed.setBusy(false);
  missed.setClock(start + 20_000);
  await missed.boot().tick(missed.client, missed.game);
  assert.equal(missed.calls.length, 0);
});

test('if Discord no longer allows the configured ping, the announcement is quiet', async () => {
  const f = fixture({ mentionable: false }), service = f.boot();
  await service.nextFor('guild');
  f.setClock(start - 60_000);
  await service.tick(f.client, f.game);
  assert.deepEqual(f.calls[0][1].allowedMentions, { parse: [] });
  assert.equal(f.calls[0][1].content, undefined);
});

test('.quickgame status uses a relative start time and does not ping in the reply', async () => {
  const f = fixture();
  f.client.gameNight = new GameNight(f.client, { weekly: f.boot(), champion: f.game.champion });
  await messageCreate.execute({ content: '.quickgame status', author: { bot: false }, guild: f.guild, channel: f.channel }, f.client);
  const reply = f.calls[0][1];
  assert.equal(reply.content, undefined);
  const status = reply.embeds[0].toJSON().fields.find(field => field.name.includes('Next scheduled start')).value;
  assert.match(status, new RegExp(`<t:${start / 1000}:R>`));
  assert.match(status, /<#main>/);
  assert.deepEqual(reply.allowedMentions, { parse: [] });
});

test('an unmentionable ping role needs Takina’s mention permission in the selected channel', () => {
  const guild = { id: 'guild', members: { me: { id: 'takina' } } };
  const role = { id: 'notification', mentionable: false };
  const channel = permitted => ({ permissionsFor: member => {
    assert.equal(member.id, 'takina');
    return { has: permission => permitted && permission === PermissionFlagsBits.MentionEveryone };
  } });
  assert.equal(canPingNight(guild, role, channel(false)), false);
  assert.equal(canPingNight(guild, role, channel(true)), true);
  assert.equal(canPingNight(guild, { id: 'guild', mentionable: false }, channel(true)), false);
  assert.equal(canPingNight(guild, { ...role, managed: true }, channel(true)), false);
});
