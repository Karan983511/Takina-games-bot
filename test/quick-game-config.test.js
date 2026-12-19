import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ChannelType, PermissionFlagsBits, PermissionsBitField } from 'discord.js';
import { createQuickGameConfig, QuickGameConfig, canHostNight, canPingNight, canPlayQuickGameHere } from '../src/services/quickGameConfig.js';

test('manual config reuses the legacy collection, removes only schedule fields, and whitelists manual settings', async () => {
  const records = [];
  const model = {
    updateOne: async (...args) => records.push(args),
    collection: { updateMany: async (...args) => records.push(args) },
    findOne: () => ({ select: () => ({ lean: async () => ({ channelId: 'game', pingRoleId: 'notify' }) }) }),
  };
  assert.equal(QuickGameConfig.collection.name, 'gamenightschedules');
  const config = createQuickGameConfig({ model });
  assert.deepEqual(await config.settings('g'), { channelId: 'game', pingRoleId: 'notify' });
  await config.save('g', { adminChannelId: 'admin', gameType: 'typing', enabled: true, weekday: 'Fri' });
  assert.deepEqual(records[0], [{ guildId: 'g' }, { $set: { adminChannelId: 'admin', gameType: 'typing' } }, { upsert: true }]);
  await config.retireScheduling();
  assert.deepEqual(Object.keys(records[1][1].$unset).sort(), ['enabled', 'endTime', 'lastSlot', 'nextAt', 'nextDate', 'nextPhase', 'time', 'timeZone', 'weekday'].sort());
});

test('only the owner of a per-guild launch claim can release it; an abandoned claim expires', async () => {
  let current = {};
  let clock = 0;
  const model = {
    updateOne: async (filter, update) => {
      if (update.$set && (current.launchExpiresAt == null || current.launchExpiresAt <= filter.$or[1].launchExpiresAt.$lte)) {
        current = update.$set;
        return { modifiedCount: 1 };
      }
      if (update.$unset && filter.launchToken === current.launchToken) current = {};
      return { modifiedCount: 0 };
    },
  };
  const config = createQuickGameConfig({ model, now: () => clock });
  assert.equal(await config.claim('guild', 'old', 500), true);
  assert.equal(await config.claim('guild', 'new', 500), false);
  await config.release('guild', 'new');
  assert.equal(await config.claim('guild', 'new', 500), false);
  clock = 500;
  assert.equal(await config.claim('guild', 'new', 1000), true);
  await config.release('guild', 'old');
  assert.equal(await config.claim('guild', 'old', 1000), false);
  await config.release('guild', 'new');
  assert.equal(await config.claim('guild', 'old', 1000), true);
});

test('channel and ping validation excludes @everyone, managed roles, and channels missing permissions', () => {
  const guild = { id: 'guild', members: { me: {} } };
  const p = new PermissionsBitField([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.EmbedLinks]);
  const channel = { type: ChannelType.GuildText, permissionsFor: () => p };
  const role = { id: 'notify', mentionable: false };
  assert.equal(canHostNight(guild, channel), true);
  assert.equal(canPingNight(guild, role, channel), false);
  p.add(PermissionFlagsBits.MentionEveryone);
  assert.equal(canPingNight(guild, role, channel), true);
  assert.equal(canPingNight(guild, { ...role, managed: true }, channel), false);
  assert.equal(canPingNight(guild, { ...role, id: guild.id }, channel), false);
  p.remove(PermissionFlagsBits.EmbedLinks);
  assert.equal(canHostNight(guild, channel), false);
});

test('launch claim initializes an unconfigured guild and rejects a duplicate active claim', async () => {
  let insert = false;
  const config = createQuickGameConfig({ model: {
    updateOne: async (filter, update, options) => {
      assert.equal(filter.guildId, 'new-guild');
      assert.equal(options.upsert, true);
      if (insert) throw Object.assign(new Error(), { code: 11000, keyPattern: { guildId: 1 } });
      insert = true;
      return { modifiedCount: 0, upsertedCount: 1 };
    },
  } });
  assert.equal(await config.claim('new-guild', 'one', 1000), true);
  assert.equal(await config.claim('new-guild', 'two', 1000), false);
});

test('casual channel permissions distinguish active threads from normal channels', () => {
  const guild = { members: { me: {} } };
  const perms = new PermissionsBitField([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.EmbedLinks, PermissionFlagsBits.SendMessagesInThreads]);
  const channel = { type: ChannelType.PublicThread, send() {}, permissionsFor: () => perms };
  assert.ok(canPlayQuickGameHere(guild, channel));
  assert.ok(!canPlayQuickGameHere(guild, { ...channel, archived: true }));
  assert.ok(!canPlayQuickGameHere(guild, { ...channel, type: ChannelType.GuildText }));
  perms.add(PermissionFlagsBits.SendMessages);
  assert.ok(canPlayQuickGameHere(guild, { ...channel, type: ChannelType.GuildText }));
  perms.remove(PermissionFlagsBits.EmbedLinks);
  assert.ok(!canPlayQuickGameHere(guild, channel));
});
