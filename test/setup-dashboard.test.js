import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MessageFlags, PermissionsBitField, PermissionFlagsBits } from 'discord.js';
import messageCreate from '../src/events/messageCreate.js';
import interactionCreate from '../src/events/interactionCreate.js';
import { execute as openGames } from '../src/commands/setup.js';
import { execute as openBoosters } from '../src/commands/bsetup.js';
import BoosterRole from '../src/booster/models/BoosterRole.js';
import BoosterSettings from '../src/booster/models/BoosterSettings.js';
import { ConfigService } from '../src/services/configService.js';
import { isSetupDashboardCommand } from '../src/handlers/setupDashboard.js';

const manageServer = new PermissionsBitField(PermissionFlagsBits.ManageGuild);
const noPermissions = new PermissionsBitField();
const guildId = '123456789012345678';

function message(memberPermissions) {
  const sent = [];
  return {
    sent,
    content: ' .SeTuP ',
    author: { bot: false },
    guild: { id: guildId },
    member: { permissions: memberPermissions },
    channel: { send: async (payload) => { sent.push(payload); } },
  };
}

function button(customId, permissions) {
  const replies = [];
  return {
    replies, customId, guildId, memberPermissions: permissions,
    guild: { id: guildId, iconURL: () => null, channels: { cache: new Map() }, roles: { cache: new Map() } },
    isChatInputCommand: () => false,
    isButton: () => true,
    reply: async (payload) => { replies.push(payload); },
    deferReply: async (payload) => { replies.push(payload); },
    editReply: async (payload) => { replies.push(payload); },
    update: async () => { assert.fail('Must not replace the public dashboard with admin controls'); },
  };
}

test('.setup posts a public, read-only overview without initializing a database record', async () => {
  const config = new ConfigService();
  const msg = message(manageServer);
  config.get = () => { assert.fail('Public overview must not use the persistence-initializing getter'); };
  await messageCreate.execute(msg, { config });
  assert.equal(msg.sent.length, 1);
  const [result] = msg.sent;
  assert.equal(result.flags, undefined);
  assert.deepEqual(result.allowedMentions, { parse: [] });
  const { fields } = result.embeds[0].toJSON();
  assert.deepEqual(fields.map(({ name }) => name), ['Games', 'Booster Manager', 'Quick Game', 'Database']);
  assert.equal(fields[3].value, 'Not connected');
  assert.match(fields[0].value, /8 enabled/);
  assert.deepEqual(result.components[0].toJSON().components.map((b) => b.custom_id), [
    'takina_dashboard_games', 'takina_dashboard_boosters', 'takina_dashboard_night',
  ]);
  assert.equal(config._cache.size, 0);
  assert.equal(config._persistTimers.size, 0);
});

test('.bsetup is a shortcut to the same dashboard; exclamation and slash forms are not prefix commands', async () => {
  const msg = message(manageServer);
  msg.content = '.bsetup';
  await messageCreate.execute(msg, { config: new ConfigService() });
  assert.equal(msg.sent.length, 1);
  assert.equal(msg.sent[0].embeds[0].toJSON().title, 'Takina Setup');
  for (const text of ['!setup', '!bsetup', '/setup', '/bsetup', '.setup extra']) {
    assert.equal(isSetupDashboardCommand(text), false);
  }
});

test('a regular member cannot post or open the admin dashboard', async () => {
  const msg = message(noPermissions);
  await messageCreate.execute(msg, {});
  assert.equal(msg.sent.length, 0);
  for (const id of ['takina_dashboard_games', 'takina_dashboard_boosters', 'takina_dashboard_night']) {
    const press = button(id, noPermissions);
    await interactionCreate.execute(press, { commands: { get: () => assert.fail('Unauthorized dispatch') } });
    assert.equal(press.replies[0].flags, MessageFlags.Ephemeral);
    assert.match(press.replies[0].content ?? press.replies[0].embeds[0].toJSON().description, /Manage Server/);
  }
});

test('a permitted games button opens the real /setup menu privately', async () => {
  const press = button('takina_dashboard_games', manageServer);
  const config = new ConfigService();
  config._cache.set(guildId, {
    enabled: true, minInterval: 10, maxInterval: 20,
    rewardRoleIds: [], allowedChannels: [], games: {}, gameTimeoutSeconds: 30,
  });
  await interactionCreate.execute(press, { config, commands: new Map([['setup', { execute: openGames }]]) });
  assert.equal(press.replies[0].flags, MessageFlags.Ephemeral);
  assert.ok(press.replies[1].components.length);
});

test('a permitted booster button opens the real /bsetup menu privately', async (t) => {
  const press = button('takina_dashboard_boosters', manageServer);
  t.mock.method(BoosterSettings, 'findOneAndUpdate', async () => new BoosterSettings({ guildId }));
  t.mock.method(BoosterRole, 'countDocuments', async () => 0);
  const commands = new Map([
    ['setup', { execute: async () => assert.fail('Wrong dashboard') }],
    ['bsetup', { execute: openBoosters }],
  ]);
  await interactionCreate.execute(press, { commands });
  assert.equal(press.replies[0].flags, MessageFlags.Ephemeral);
  assert.ok(press.replies[1].components.length);
  assert.match(press.replies[1].embeds[0].toJSON().title, /Booster System/);
});

test('Manage Quick Game opens private controls without enabling or pinging anything', async () => {
  const press = button('takina_dashboard_night', manageServer);
  const gameNight = {
    weekly: { settings: async () => ({}), save: async () => assert.fail('opening must not save') },
    champion: { settings: async () => ({}) },
  };
  await interactionCreate.execute(press, { gameNight });
  assert.equal(press.replies[0].flags, MessageFlags.Ephemeral);
  const panel = press.replies[1];
  assert.equal(panel.embeds[0].toJSON().title, 'Manage Quick Game');
  assert.deepEqual(panel.allowedMentions, { parse: [] });
  assert.equal(panel.components.length, 5);
  panel.components.forEach(row => assert.ok(row.toJSON().components.length));
  const role = button('takina_nightpanel_champion', manageServer);
  await interactionCreate.execute(role, { gameNight });
  assert.match(role.replies[0].embeds[0].toJSON().description, /Manage Roles/);
});

function configInteraction(action, kind = 'button', value, messageId = 'quick-setup') {
  const event = button('takina_nightpanel_' + action, manageServer);
  event.message = { id: messageId };
  event.user = { id: 'manager' };
  event.isButton = () => kind === 'button';
  event.isStringSelectMenu = () => kind === 'select';
  event.isModalSubmit = () => kind === 'modal';
  event.isFromMessage = () => true;
  event.isChannelSelectMenu = () => kind === 'channel';
  event.isRoleSelectMenu = () => kind === 'role';
  event.values = [value];
  event.fields = { getTextInputValue: () => value };
  event.deferReply = async () => assert.fail('Must not open another reply for setup edits');
  event.deferUpdate = async () => { event.updated = event.message.id; };
  event.showModal = async modal => { event.modal = modal.toJSON(); };
  return event;
}

function scheduleFixture() {
  let data = {};
  const saved = [];
  const client = { gameNight: {
    weekly: {
      settings: async () => data,
      save: async (_guild, patch) => { saved.push(patch); data = { ...data, ...patch }; },
    },
    champion: { settings: async () => ({ durationText: '7d' }) },
  } };
  const send = async (action, kind, value) => {
    const e = configInteraction(action, kind, value);
    await interactionCreate.execute(e, client);
    assert.equal(e.updated, e.message.id);
    return e.replies.at(-1);
  };
  return { client, saved, send };
}

test('the weekly time picker saves a chosen window by editing the same message', async () => {
  const f = scheduleFixture();
  const start = await f.send('schedule');
  assert.equal(start.embeds[0].toJSON().title, 'Set Quick Game schedule');
  assert.equal(start.components[0].toJSON().components[0].options.length, 7);
  await f.send('pickDay', 'select', 'Fri');
  const earliest = await f.send('pickEarliest');
  assert.equal(earliest.components[0].toJSON().components[0].options.length, 24);
  await f.send('pickHour', 'select', '20');
  await f.send('pickMinuteGroup', 'select', '1');
  await f.send('pickMinute', 'select', '37');
  await f.send('pickTimeDone');
  await f.send('pickLatest');
  await f.send('pickHour', 'select', '22');
  await f.send('pickMinuteGroup', 'select', '0');
  await f.send('pickMinute', 'select', '05');
  await f.send('pickTimeDone');
  assert.deepEqual(f.saved, []);
  const zone = configInteraction('pickZone');
  await interactionCreate.execute(zone, f.client);
  assert.equal(zone.modal.title, 'Quick Game time zone');
  await f.send('pickSaveZone', 'modal', 'Asia/Tokyo');
  const savedView = await f.send('pickSave');
  assert.deepEqual(f.saved, [{ weekday: 'Fri', time: '20:37', endTime: '22:05', timeZone: 'Asia/Tokyo', enabled: false }]);
  assert.match(savedView.embeds[0].toJSON().description, /Schedule saved/);
  assert.match(savedView.embeds[0].toJSON().fields[0].value, /20:37–22:05 \(random\)/);
});

test('an invalid window keeps the picker open; fixed time and Cancel work', async () => {
  const f = scheduleFixture();
  await f.send('schedule');
  await f.send('pickLatest');
  await f.send('pickTimeDone');
  const error = await f.send('pickSave');
  assert.match(error.embeds[0].toJSON().description, /Latest start must be later/);
  assert.deepEqual(f.saved, []);
  await f.send('pickFixed');
  await f.send('pickSave');
  assert.equal(f.saved[0].endTime, null);
  await f.send('schedule');
  await f.send('pickDay', 'select', 'Mon');
  const cancel = await f.send('pickCancel');
  assert.match(cancel.embeds[0].toJSON().description, /not changed/);
  assert.equal(f.saved.length, 1);
});

test('normal controls and modal confirmation edit the same private panel', async () => {
  const f = scheduleFixture();
  const clear = await f.send('clearPing');
  assert.deepEqual(f.saved, [{ pingRoleId: null }]);
  assert.match(clear.embeds[0].toJSON().description, /no longer ping/);
  const e = configInteraction('saveDuration', 'modal', '24h');
  e.memberPermissions = new PermissionsBitField([PermissionFlagsBits.ManageGuild, PermissionFlagsBits.ManageRoles]);
  e.guild.members = { fetch: async () => ({ id: 'manager' }) };
  f.client.gameNight.hasSession = () => false;
  f.client.gameNight.champion.setDuration = async (_guild, _actor, duration) => {
    assert.equal(duration, '24h');
    return 'Duration saved.';
  };
  await interactionCreate.execute(e, f.client);
  assert.equal(e.updated, e.message.id);
  assert.match(e.replies.at(-1).embeds[0].toJSON().description, /^Duration saved\./);
});

test('Manage Champions lists awards, confirms exact removal, and edits the same panel', async () => {
  const award = { userId: '111111111111111111', roleId: '222222222222222222', expiresAt: 1800000000000 };
  let active = [award];
  const client = { gameNight: {
    weekly: { settings: async () => ({}) }, hasSession: () => false,
    champion: {
      settings: async () => ({}), activeAwards: async () => active,
      removeAward: async (_guild, _actor, target) => {
        assert.deepEqual(target, award);
        active = [];
        return 'Champion award removed.';
      },
    },
  } };
  const doAction = async (action, kind, value) => {
    const e = configInteraction(action, kind, value);
    e.memberPermissions = new PermissionsBitField([PermissionFlagsBits.ManageGuild, PermissionFlagsBits.ManageRoles]);
    e.guild.members = { cache: new Map(), fetch: async () => ({ id: 'manager' }) };
    await interactionCreate.execute(e, client);
    assert.equal(e.updated, e.message.id);
    return e.replies.at(-1);
  };
  const view = await doAction('championList');
  assert.match(view.embeds[0].toJSON().description, /expires <t:/);
  const choice = view.components[0].toJSON().components[0].options[0].value;
  const confirmation = await doAction('championChoose', 'select', choice);
  assert.equal(active.length, 1);
  const confirmId = confirmation.components[0].toJSON().components[0].custom_id;
  const done = await doAction(confirmId.replace('takina_nightpanel_', ''));
  assert.match(done.embeds[0].toJSON().description, /removed/);
  assert.equal(active.length, 0);
});
