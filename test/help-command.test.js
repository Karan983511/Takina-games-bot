import test from 'node:test';
import assert from 'node:assert/strict';
import messageCreate from '../src/events/messageCreate.js';
import interactionCreate from '../src/events/interactionCreate.js';

const client = {
  user: { id: 'takina' },
  gameNight: { command: async () => false },
  scheduler: { handleMessage: async () => {} },
};
const buttonOf = p => p.components[0].toJSON().components[0];
const embedOf = p => p.embeds[0].toJSON();

async function runCommand(content) {
  const sent = [];
  await messageCreate.execute({
    content, author: { bot: false }, guild: {},
    channel: { send: async payload => sent.push(payload) },
  }, client);
  return sent;
}

async function press(button, author = 'takina') {
  const updated = [];
  await interactionCreate.execute({
    guildId: 'guild', message: { id: 'the-same-help-message', author: { id: author } },
    customId: button.custom_id, isButton: () => true, isChatInputCommand: () => false,
    update: async payload => updated.push(payload),
    reply: async () => assert.fail('Help pages must not create new or private replies'),
  }, client);
  return updated;
}

test('.help opens Members with exactly one Admin help button; .type no longer opens help', async () => {
  const sent = await runCommand('  .HELP  ');
  assert.equal(sent.length, 1);
  const menu = sent[0], embed = embedOf(menu);
  assert.match(embed.title, /Members$/);
  assert.equal(menu.components.length, 1);
  assert.equal(menu.components[0].toJSON().components.length, 1);
  assert.equal(buttonOf(menu).label, 'Admin help');
  const fields = embed.fields.map(({ value }) => value).join('\n');
  for (const name of ['.qg', '.quickgame status', '.role setup', '.loot']) assert.ok(fields.includes('`' + name + '`'), name);
  for (const name of ['.quickgame start', '.quickgame reward', '/setup', '/bsetup']) assert.ok(!fields.includes('`' + name + '`'), name);
  assert.deepEqual(await runCommand('.type'), []);
});

test('the single button edits the public help message to Admins and back to Members', async () => {
  const [members] = await runCommand('.help');
  const [admins] = await press(buttonOf(members));
  const adminEmbed = embedOf(admins);
  assert.match(adminEmbed.title, /Admins$/);
  assert.equal(admins.components[0].toJSON().components.length, 1);
  assert.equal(buttonOf(admins).label, 'Member help');
  const fields = adminEmbed.fields.map(({ value }) => value).join('\n');
  for (const name of [
    '.quickgame', '.quickgame reward', '.setup', '.bsetup', '/setup', '/bsetup',
  ]) assert.ok(fields.includes('`' + name + '`'), name);
  assert.match(adminEmbed.description, /permissions/);
  assert.doesNotMatch(fields, /\.quickgame (start|stop|role|duration)/);
  const [membersAgain] = await press(buttonOf(admins));
  assert.deepEqual(embedOf(membersAgain), embedOf(members));
  assert.deepEqual(buttonOf(membersAgain), buttonOf(members));
});

test('the help button cannot edit a message not authored by the bot', async () => {
  const [members] = await runCommand('.help');
  assert.deepEqual(await press(buttonOf(members), 'another-author'), []);
});
