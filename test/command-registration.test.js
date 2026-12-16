import assert from 'node:assert/strict';
import { test } from 'node:test';
import { reconcileLegacySetup } from '../src/handlers/commandLoader.js';

const appId = '100000000000000001';
const guildId = '100000000000000002';
const panels = [{ name: 'setup', type: 1 }, { name: 'bsetup', type: 1 }];
const oldSetup = {
  id: '100000000000000003', application_id: appId, name: 'setup', type: 1,
  options: ['channels-add', 'channels-clear', 'channels-remove', 'game-toggle', 'disable']
    .map((name) => ({ name, type: 1 })),
};

function clientWith(globals, guildIds = [guildId]) {
  const requests = [];
  return {
    requests,
    guilds: { cache: new Map(guildIds.map((id) => [id, {}])) },
    rest: {
      get: async (route) => { requests.push(['GET', route]); return globals; },
      delete: async (route) => { requests.push(['DELETE', route]); },
    },
  };
}

test('only the matching legacy global command is deleted by its ID', async () => {
  const client = clientWith([
    { ...oldSetup, id: '100000000000000004', name: 'other' },
    { ...oldSetup, id: '100000000000000005', options: [] },
    oldSetup,
  ]);
  await reconcileLegacySetup(client, appId, guildId, panels);
  assert.deepEqual(client.requests, [
    ['GET', `/applications/${appId}/commands`],
    ['DELETE', `/applications/${appId}/commands/${oldSetup.id}`],
  ]);
});

test('modern commands and commands for a different app are untouched', async () => {
  const client = clientWith([
    { ...oldSetup, application_id: '100000000000000009' },
    { ...oldSetup, options: [] },
  ]);
  await reconcileLegacySetup(client, appId, guildId, panels);
  assert.equal(client.requests.length, 1);
});

test('cleanup requires the two replacements and exactly the intended guild', async () => {
  for (const [guilds, commands] of [
    [[guildId], panels.slice(0, 1)],
    [[guildId], [{ ...oldSetup }, panels[1]]],
    [[guildId, '100000000000000010'], panels],
    [['100000000000000010'], panels],
  ]) {
    const client = clientWith([oldSetup], guilds);
    await reconcileLegacySetup(client, appId, guildId, commands);
    assert.deepEqual(client.requests, []);
  }
});

test('a failed legacy lookup does not fail startup', async () => {
  const client = clientWith([]);
  client.rest.get = async () => { throw new Error('offline'); };
  await assert.doesNotReject(reconcileLegacySetup(client, appId, guildId, panels));
  assert.deepEqual(client.requests, []);
});
