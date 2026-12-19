import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ChannelType, PermissionsBitField, PermissionFlagsBits } from 'discord.js';
import { GameNight } from '../src/handlers/gameNight.js';
import { ConfigService } from '../src/services/configService.js';
import messageCreate from '../src/events/messageCreate.js';
import interactionCreate from '../src/events/interactionCreate.js';

const botId = '111111111111111111';
const guildId = '222222222222222222';
const adminId = '333333333333333333';
const eventId = '444444444444444444';
const threadId = '999999999999999999';
const notifyId = '555555555555555555';
const championId = '666666666666666666';
const winnerId = '777777777777777777';
const managerId = '888888888888888888';
const permissions = new PermissionsBitField([PermissionFlagsBits.ManageGuild, PermissionFlagsBits.ManageRoles]);
const embed = payload => payload.embeds[0].toJSON();
const components = payload => payload.components.flatMap(row => row.toJSON().components);
const component = (payload, action) => components(payload).find(c => c.custom_id === 'takina_nightpanel_' + action);
const stateText = payload => embed(payload).fields.find(f => f.name === 'State')?.value;

function fixture(initial = {}) {
  const sent = [];
  const timers = new Map();
  const awards = [];
  const cfg = { ...initial };
  const reward = { durationText: '7d' };
  let id = 0, edits = 0, token;
  const channel = (channelId) => ({
    id: channelId, type: ChannelType.GuildText, permissionsFor: () => ({ has: () => true }),
    async send(payload) {
      const m = {
        id: String(++id), payload, channelId, author: { id: botId },
        async edit(value) { this.payload = { ...this.payload, ...value }; edits++; return this; },
      };
      sent.push(m);
      return m;
    },
  });
  const admin = channel(adminId), event = channel(eventId);
  const thread = { ...channel(threadId), type: ChannelType.PublicThread };
  const guild = {
    id: guildId, channels: { cache: new Map([[adminId, admin], [eventId, event], [threadId, thread]]) },
    roles: { cache: new Map([[notifyId, { id: notifyId }],
      [championId, { id: championId, editable: true, permissions: new PermissionsBitField() }]]) },
    members: { me: { permissions }, cache: new Map(), fetch: async () => ({ id: managerId, permissions }) },
  };
  const client = { user: { id: botId }, config: new ConfigService(), scheduler: { isChannelBusy: () => false } };
  client.gameNight = new GameNight(client, {
    chooseRounds: () => [{ id: 'test', title: 'Example', prompt: 'Choose A.', choices: ['A','B','C','D'], correctIndex: 0, solution: 'A' }],
    config: {
      settings: async () => ({ ...cfg }),
      save: async (_id, patch) => Object.assign(cfg, patch),
      claim: async (_id, owner) => { if (token) return false; token = owner; return true; },
      release: async (_id, owner) => { if (token === owner) token = undefined; },
    },
    champion: {
      settings: async () => ({ ...reward }),
      configure: async (_guild, _actor, roleId) => { reward.roleId = roleId; return 'Reward saved.'; },
      setDuration: async (_guild, _actor, duration) => { reward.durationText = duration; return 'Duration saved.'; },
      activeAwards: async () => awards,
      award: async (_guild, [userId]) => { awards.push({ userId, roleId: championId, expiresAt: 1800000000000 }); return 'Champion role awarded.'; },
      removeAward: async (_guild, _actor, award) => { awards.splice(awards.indexOf(award), 1); return 'Award removed.'; },
    },
    now: () => 1_770_000_000_000,
    setTimer: (fn, ms) => { timers.set(++id, { fn, ms }); return id; },
    clearTimer: value => timers.delete(value),
  });
  const run = (content, opts = {}) => messageCreate.execute({
    content, guild, channel: opts.channel ?? admin, author: { id: managerId },
    member: { permissions: opts.permissions ?? permissions },
  }, client);
  const press = async (m, customId, kind = 'button', value, perms = permissions) => {
    const replies = [];
    const i = {
      customId, message: m, guild, guildId, channel: guild.channels.cache.get(m.channelId), channelId: m.channelId, user: { id: managerId }, memberPermissions: perms,
      isButton: () => kind === 'button', isChatInputCommand: () => false, isChannelSelectMenu: () => kind === 'channel',
      isStringSelectMenu: () => kind === 'select', isRoleSelectMenu: () => kind === 'role', isModalSubmit: () => kind === 'modal',
      fields: { getTextInputValue: () => value }, values: [value],
      reply: async payload => { i.replied = true; replies.push(payload); },
      showModal: async modal => { i.modal = modal.toJSON(); },
      deferUpdate: async () => { i.deferred = true; },
      deferReply: async payload => { i.deferred = true; i.flags = payload?.flags; },
      editReply: async payload => { replies.push(payload); },
      followUp: async payload => { replies.push(payload); },
    };
    await interactionCreate.execute(i, client);
    return { replies, i };
  };
  const click = (m, action, ...args) => {
    const id = component(m.payload, action)?.custom_id;
    assert.ok(id, `Missing control ${action}`);
    return press(m, id, ...args);
  };
  const tick = async ms => {
    const pair = [...timers].find(([, value]) => value.ms === ms);
    assert.ok(pair, `No ${ms} ms timer`);
    timers.delete(pair[0]);
    await pair[1].fn();
  };
  return { cfg, reward, awards, client, guild, admin, event, thread, sent, run, press, click, tick, timers, edits: () => edits };
}

async function until(predicate) {
  for (let n = 0; n < 12; n++) {
    if (predicate()) return;
    await new Promise(resolve => setImmediate(resolve));
  }
  assert.fail('Expected panel update not observed');
}

test('a fresh .setup can configure, preview, announce, play and award without a separate admin channel', async () => {
  const f = fixture();
  await f.run('.setup');
  const overview = f.sent[0];
  const { i } = await f.press(overview, 'takina_dashboard_night');
  assert.equal(i.deferred, true);
  assert.equal(i.flags, undefined);
  assert.equal(f.sent.length, 2);
  assert.equal(embed(overview.payload).title, 'Takina Setup');
  assert.deepEqual(f.cfg, {});
  const panel = f.sent.at(-1);
  assert.equal(stateText(panel.payload), '**Idle**');
  assert.equal(component(panel.payload, 'announce').disabled, true);
  await f.click(panel, 'config');
  const picker = component(panel.payload, 'gameType');
  assert.equal(picker.options.length, 11);
  assert.equal(new Set(picker.options.map(option => option.value)).size, 11);
  await f.click(panel, 'gameType', 'select', 'typing');
  await f.click(panel, 'gameChannel', 'channel', eventId);
  await f.click(panel, 'pingRole', 'role', notifyId);
  assert.deepEqual(f.cfg, { channelId: eventId, gameType: 'typing', pingRoleId: notifyId });
  await f.click(panel, 'home');
  await f.click(panel, 'reward');
  await f.click(panel, 'championRole', 'role', championId);
  const duration = await f.click(panel, 'duration');
  assert.equal(duration.i.modal.title, 'Champion reward duration');
  await f.press(panel, duration.i.modal.custom_id, 'modal', '1d');
  assert.equal(f.reward.durationText, '1d');
  await f.click(panel, 'home');
  assert.equal(component(panel.payload, 'announce').disabled, false);
  const preview = await f.click(panel, 'preview');
  assert.equal(preview.i.flags, undefined);
  assert.equal(preview.replies[0].content, undefined);
  assert.match(embed(preview.replies[0]).title, /preview/i);
  assert.equal(f.sent.length, 2);

  await f.click(panel, 'announce');
  assert.match(stateText(panel.payload), /Announced.*:R>/);
  assert.equal(component(panel.payload, 'announce').disabled, true);
  const event = f.sent.at(-1);
  assert.equal(event.channelId, eventId);
  assert.equal(event.payload.content, '<@&' + notifyId + '>');
  assert.deepEqual(event.payload.allowedMentions, { parse: [], roles: [notifyId] });
  assert.match(embed(event.payload).fields.find(field => field.name === 'Game').value, /Phrase Match/);
  assert.match(embed(event.payload).fields.find(field => field.name === 'Reward').value, /1d/);
  await f.tick(60_000);
  await until(() => /Active/.test(stateText(panel.payload)));
  assert.equal(component(panel.payload, 'start').disabled, true);
  const question = f.sent.at(-1);
  const answer = components(question.payload)[0];
  let acknowledged = false;
  await interactionCreate.execute({
    customId: answer.custom_id, guildId, channelId: eventId, message: question, user: { id: winnerId },
    isButton: () => true, isChatInputCommand: () => false,
    deferUpdate: async () => { acknowledged = true; },
    reply: async () => assert.fail('A valid answer must not post a reply'),
  }, f.client);
  assert.equal(acknowledged, true);
  await f.tick(15_000);
  await until(() => /Completed/.test(stateText(panel.payload)));
  const [result, winner] = f.sent.slice(-2).map(m => m.payload);
  assert.match(embed(result).title, /results/i);
  assert.match(embed(winner).title, /champion/i);
  assert.equal(winner.content, '<@' + winnerId + '>');
  assert.deepEqual(winner.allowedMentions, { parse: [], users: [winnerId] });
  assert.equal(f.awards.length, 1);
  assert.ok(f.edits() >= 8);
  assert.equal(f.sent.filter(m => m.channelId === adminId).length, 2, 'setup overview and one admin panel');
});

test('wrong-channel, non-admin, stale and spoofed clicks never launch a game', async () => {
  const f = fixture({ channelId: eventId, adminChannelId: adminId });
  await f.run('.quickgame', { permissions: new PermissionsBitField() });
  assert.match(embed(f.sent.at(-1).payload).description, /Manage Server/);
  await f.run('.quickgame');
  const panel = f.sent.at(-1);
  const id = component(panel.payload, 'announce').custom_id;
  for (const [m, perms] of [[panel, new PermissionsBitField()], [{ ...panel, channelId: eventId }, permissions], [{ ...panel, id: 'old' }, permissions], [{ ...panel, author: { id: 'other-bot' } }, permissions]]) {
    const result = await f.press(m, id, 'button', undefined, perms);
    assert.equal(result.replies[0].flags, undefined);
    assert.ok(result.replies[0].embeds.length);
  }
  assert.equal(f.timers.size, 0);
  assert.equal(f.client.gameNight.state(guildId).state, 'Idle');
  assert.equal(f.sent.filter(m => m.payload.content).length, 0);
});

test('an invalid main channel shows an embed and cannot post or start anything', async () => {
  const f = fixture({ channelId: eventId, adminChannelId: adminId });
  await f.run('.quickgame');
  const panel = f.sent.at(-1);
  f.guild.channels.cache.delete(eventId);
  await f.click(panel, 'announce');
  assert.match(embed(panel.payload).description, /valid game channel/i);
  assert.equal(component(panel.payload, 'announce').disabled, true);
  assert.equal(f.sent.length, 1);
  assert.equal(f.timers.size, 0);
});

test('Champion removal requires Manage Roles and affects only the confirmed award', async () => {
  const f = fixture({ channelId: eventId, adminChannelId: adminId });
  const first = { userId: winnerId, roleId: championId, expiresAt: 1800000000000 };
  const second = { userId: adminId, roleId: championId, expiresAt: 1800000001000 };
  f.awards.push(first, second);
  await f.run('.quickgame');
  const panel = f.sent.at(-1);
  await f.click(panel, 'championList');
  const target = component(panel.payload, 'championChoose').options[0].value;
  const denied = await f.click(panel, 'championChoose', 'select', target, new PermissionsBitField(PermissionFlagsBits.ManageGuild));
  assert.match(embed(denied.replies[0]).description, /Manage Roles/);
  await f.click(panel, 'championChoose', 'select', target);
  const confirmation = components(panel.payload).find(c => c.label === 'Confirm removal');
  assert.deepEqual(f.awards, [first, second]);
  await f.press(panel, confirmation.custom_id);
  assert.deepEqual(f.awards, [second]);
});

async function dashboardPanel(f, channel) {
  await f.run('.setup', { channel });
  const overview = f.sent.at(-1);
  const { i } = await f.press(overview, 'takina_dashboard_night');
  assert.equal(i.deferred, true);
  const panel = f.sent.at(-1);
  assert.equal(panel.channelId, channel.id);
  assert.equal(embed(panel.payload).title, '🎮 Quick Game control panel');
  return panel;
}

test('Manage Quick Game opens here even with another admin channel, keeping one event across panels', async () => {
  const f = fixture({ channelId: eventId, adminChannelId: adminId, pingRoleId: notifyId });
  await f.run('.quickgame');
  const adminPanel = f.sent[0];
  const panel = await dashboardPanel(f, f.thread);
  await f.click(panel, 'config');
  await f.click(panel, 'gameType', 'select', 'memory');
  assert.equal(f.cfg.gameType, 'memory');
  assert.equal(f.cfg.adminChannelId, adminId);
  await f.click(panel, 'home');
  await f.click(adminPanel, 'refresh');
  assert.equal(embed(adminPanel.payload).fields.find(field => field.name === 'Game type').value, 'Memory Flash');
  await Promise.all([f.click(panel, 'announce'), f.click(adminPanel, 'announce')]);
  assert.deepEqual(f.sent.filter(m => m.payload.content).map(m => m.channelId), [eventId]);
  await until(() => [panel, adminPanel].every(m => /Announced/.test(stateText(m.payload))));
  const cancel = components(adminPanel.payload).find(c => c.label === 'Cancel game');
  await f.press(adminPanel, cancel.custom_id);
  await until(() => /Cancelled/.test(stateText(panel.payload)));
  assert.equal(f.timers.size, 0);
});

test('a new dashboard only replaces controls in its channel and keeps permission checks', async () => {
  const f = fixture({ channelId: eventId, adminChannelId: adminId });
  const first = await dashboardPanel(f, f.event);
  const oldStart = component(first.payload, 'start').custom_id;
  const second = await dashboardPanel(f, f.event);
  assert.deepEqual(first.payload.components, []);
  const denied = await f.press(first, oldStart);
  assert.match(embed(denied.replies[0]).description, /fresh panel/);
  await f.press({ ...second, channelId: threadId }, oldStart);
  await f.press(second, oldStart, 'button', undefined, new PermissionsBitField());
  assert.equal(f.client.gameNight.state(guildId).state, 'Idle');
  await f.click(second, 'reward');
  const noRoles = await f.click(second, 'championRole', 'role', championId, new PermissionsBitField(PermissionFlagsBits.ManageGuild));
  assert.match(embed(noRoles.replies[0]).description, /Manage Roles/);
  assert.equal(f.reward.roleId, undefined);
  await f.click(second, 'home');
  await f.click(second, 'start');
  assert.equal(f.client.gameNight.state(guildId).state, 'Active');
  assert.equal(f.sent.at(-1).channelId, eventId);
});

test('.quickgame opens and stays usable in another channel, without moving the event', async () => {
  const f = fixture({ adminChannelId: 'deleted', channelId: eventId });
  await f.run('.quickgame', { channel: f.thread, permissions: new PermissionsBitField() });
  assert.match(embed(f.sent.at(-1).payload).description, /Manage Server/);
  await f.run('.quickgame', { channel: f.thread });
  const panel = f.sent.at(-1);
  assert.equal(panel.channelId, threadId);
  assert.equal(embed(panel.payload).title, '🎮 Quick Game control panel');
  await f.click(panel, 'config');
  await f.click(panel, 'adminChannel', 'channel', adminId);
  assert.equal(f.cfg.adminChannelId, adminId);
  await f.click(panel, 'home');
  await f.run('.quickgame', { channel: f.event });
  assert.equal(embed(f.sent.at(-1).payload).title, '🎮 Quick Game control panel');
  await f.click(panel, 'start');
  assert.equal(f.sent.at(-1).channelId, eventId);
  assert.equal(f.client.gameNight.state(guildId).state, 'Active');
});

test('start, skip and cancel controls only perform the action shown for the intended game', async () => {
  const f = fixture({ channelId: eventId, adminChannelId: adminId });
  await f.run('.quickgame');
  const panel = f.sent[0];
  const controlId = label => components(panel.payload).find(c => c.label === label).custom_id;
  const start = controlId('Start now');
  await f.click(panel, 'announce');
  const skip = controlId('Skip countdown');
  const cancel = controlId('Cancel game');
  await f.press(panel, start);
  assert.equal(f.client.gameNight.state(guildId).state, 'Announced', 'old Start now cannot skip');
  await f.press(panel, cancel);
  await f.press(panel, skip);
  assert.equal(f.client.gameNight.state(guildId).state, 'Cancelled', 'old skip cannot launch');
  await f.click(panel, 'announce');
  await f.press(panel, cancel);
  await f.press(panel, skip);
  assert.equal(f.client.gameNight.state(guildId).state, 'Announced', 'old clicks cannot affect the next event');
  await f.press(panel, controlId('Skip countdown'));
  assert.equal(f.client.gameNight.state(guildId).state, 'Active');
  await f.press(panel, controlId('Cancel game'));
  assert.equal(f.client.gameNight.state(guildId).state, 'Cancelled');
  assert.equal(f.timers.size, 0);
});

test('even a mentionable ping role needs a configured game channel', async () => {
  const f = fixture({ adminChannelId: adminId });
  f.guild.roles.cache.get(notifyId).mentionable = true;
  await f.run('.quickgame');
  const panel = f.sent[0];
  await f.click(panel, 'config');
  await f.click(panel, 'pingRole', 'role', notifyId);
  assert.equal(f.cfg.pingRoleId, undefined);
  assert.match(embed(panel.payload).description, /main channel first/i);
});

test('a deleted Champion role cannot be promised in a preview or a public announcement', async () => {
  const f = fixture({ channelId: eventId, adminChannelId: adminId, pingRoleId: notifyId });
  f.reward.roleId = championId;
  f.guild.roles.cache.delete(championId);
  await f.run('.quickgame');
  const panel = f.sent[0];
  const preview = await f.click(panel, 'preview');
  assert.match(embed(preview.replies[0]).description, /Champion role/);
  await f.click(panel, 'announce');
  assert.match(embed(panel.payload).description, /Champion role/);
  assert.equal(f.sent.length, 1);
  assert.equal(f.timers.size, 0);
  f.reward.roleId = null;
  await f.click(panel, 'announce');
  assert.equal(f.client.gameNight.state(guildId).state, 'Announced');
});

test('deleting a panel in one channel leaves the other channel and its settings working', async () => {
  const f = fixture({ channelId: eventId, adminChannelId: adminId });
  const panel = await dashboardPanel(f, f.thread);
  const obsolete = await dashboardPanel(f, f.admin);
  const start = component(obsolete.payload, 'start').custom_id;
  obsolete.edit = async () => { throw Object.assign(new Error('Deleted message'), { code: 10008 }); };
  await f.click(panel, 'config');
  const change = await f.click(panel, 'gameType', 'select', 'alpha');
  assert.equal(change.replies.length, 0);
  assert.equal(f.cfg.gameType, 'alpha');
  assert.match(embed(panel.payload).description, /saved/);
  await f.press(obsolete, start);
  assert.equal(f.client.gameNight.state(guildId).state, 'Idle');
  await f.click(panel, 'home');
  await f.click(panel, 'start');
  assert.equal(f.client.gameNight.state(guildId).state, 'Active');
});

test('the same .setup button reuses its panel and leaving clears all controls', async () => {
  const f = fixture({ channelId: eventId });
  const panel = await dashboardPanel(f, f.thread);
  await f.click(panel, 'config');
  await f.press(f.sent[0], 'takina_dashboard_night');
  assert.equal(f.sent.length, 2);
  assert.equal(stateText(panel.payload), '**Idle**');
  const other = await dashboardPanel(f, f.event);
  f.client.gameNight.clear(guildId);
  for (const old of [panel, other]) {
    const result = await f.click(old, 'start');
    assert.match(embed(result.replies[0]).description, /fresh panel/);
  }
  assert.equal(f.timers.size, 0);
  assert.equal(f.client.gameNight.state(guildId).state, 'Idle');
});
