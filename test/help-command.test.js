import test from 'node:test';
import assert from 'node:assert/strict';
import messageCreate from '../src/events/messageCreate.js';

test('both .help and .type show Game Night, Champion rewards, and existing commands', async () => {
  const sent = [];
  const client = { gameNight: { command: async () => false } };
  for (const content of ['.help', '  .TYPE  ']) {
    await messageCreate.execute({
      content,
      author: { bot: false },
      guild: {},
      channel: { send: async payload => sent.push(payload.embeds[0].toJSON()) },
    }, client);
  }
  assert.equal(sent.length, 2);
  assert.deepEqual(sent[0], sent[1]);
  const fields = sent[0].fields.map(({value}) => value).join('\n');
  for (const command of [
    '.gamenight start', '.gamenight status', '.gamenight stop', '.gamenight role ROLE_ID',
    '.gamenight role off', '.gamenight duration 24h', '.role setup', '.loot', '.setup', '.bsetup', '/setup', '/bsetup',
  ]) assert.ok(fields.includes('`' + command + '`'), command);
});
