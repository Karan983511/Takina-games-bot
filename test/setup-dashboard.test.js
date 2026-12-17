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
    assert.match(press.replies[0].content, /Manage Server/);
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
  assert.match(role.replies[0].content, /Manage Roles/);
});

test('Quick Game setup exposes and saves a weekly window without enabling a ping', async () => {
  let data = {};
  const saved = [];
  const gameNight = {
    weekly: {
      settings: async () => data,
      save: async (_guild, patch) => { saved.push(patch); data = { ...data, ...patch }; },
    },
    champion: { settings: async () => ({ durationText: '7d' }) },
  };
  const open = button('takina_nightpanel_schedule', manageServer);
  open.showModal = async modal => { open.modal = modal.toJSON(); };
  await interactionCreate.execute(open, { gameNight });
  const end = open.modal.components.map(row => row.components[0]).find(field => field.custom_id === 'endTime');
  assert.equal(end.required, false);
  assert.deepEqual(saved, []);

  const submit = button(open.modal.custom_id, manageServer);
  submit.isButton = () => false;
  submit.isModalSubmit = () => true;
  const input = { day: 'Saturday', time: '20:00', endTime: '22:00', tz: 'Asia/Kolkata' };
  submit.fields = { getTextInputValue: name => input[name] };
  await interactionCreate.execute(submit, { gameNight });
  assert.equal(saved[0].enabled, false);
  assert.equal(saved[0].weekday, 'Sat');
  assert.equal(saved[0].time, '20:00');
  assert.equal(saved[0].endTime, '22:00');
  assert.match(submit.replies.at(-1).embeds[0].toJSON().fields[0].value, /20:00–22:00 \(random\)/);
});
