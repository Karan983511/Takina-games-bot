import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ChannelType, PermissionFlagsBits } from 'discord.js';
import { parseWeekly, weeklySlot, canPingNight, createNightSchedule } from '../src/services/gameNightSchedule.js';

const local = parseWeekly('Saturday', '20:00', 'Asia/Kolkata');
const start = new Date('2026-12-19T14:30:00Z');

test('a weekly schedule uses its local time and never sends a late catch-up ping', () => {
  assert.equal(local.weekday, 'Sat');
  assert.equal(parseWeekly('Funday', '20:00', 'Asia/Kolkata'), null);
  assert.equal(parseWeekly('Saturday', '25:00', 'Asia/Kolkata'), null);
  assert.equal(parseWeekly('Saturday', '20:00', 'Invented/Zone'), null);
  assert.equal(weeklySlot(local, start), null);
  assert.equal(weeklySlot({ ...local, enabled: true }, start), '2026-12-19');
  assert.equal(weeklySlot({ ...local, enabled: true }, new Date(+start - 60_000)), null);
  assert.equal(weeklySlot({ ...local, enabled: true }, new Date(+start + 600_000)), null);
  assert.equal(canPingNight({ id: 'same' }, { id: 'same', mentionable: true }), false);
  assert.equal(canPingNight({ id: 'guild' }, { id: 'pink', mentionable: false }), false);
});

test('weekly starts wait for a free channel and claim the slot only once across restarts', async () => {
  const cfg = { ...local, enabled: true, guildId: 'guild', channelId: 'main', pingRoleId: 'pink' };
  const model = {
    findOne: () => ({ lean: async () => ({ ...cfg }) }),
    updateOne: async (filter, update) => {
      assert.equal(filter.enabled, true);
      assert.equal(filter.pingRoleId, 'pink');
      if (cfg.lastSlot === filter.lastSlot.$ne) return { modifiedCount: 0 };
      Object.assign(cfg, update.$set);
      return { modifiedCount: 1 };
    },
  };
  const channel = { id: 'main', type: ChannelType.GuildText, permissionsFor: () => ({ has: () => true }) };
  const guild = { id: 'guild', channels: { cache: new Map([['main', channel]]) },
    members: { me: {} }, roles: { cache: new Map([['pink', { id: 'pink', mentionable: true }]]) } };
  let busy = true;
  const client = { guilds: { cache: new Map([[guild.id, guild]]) }, scheduler: { isChannelBusy: () => busy } };
  const calls = [];
  const game = { hasSession: () => false, startNight: async (...args) => calls.push(args) };
  const options = { model, now: () => start };
  const service = createNightSchedule(options);
  await service.tick(client, game);
  assert.equal(calls.length, 0);
  busy = false;
  await Promise.all([service.tick(client, game), createNightSchedule(options).tick(client, game)]);
  await createNightSchedule(options).tick(client, game);
  assert.equal(calls.length, 1);
  assert.equal(calls[0][1].id, 'main');
  assert.equal(calls[0][2].pingRoleId, 'pink');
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
