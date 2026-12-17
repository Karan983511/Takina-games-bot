import assert from 'node:assert/strict';
import { test } from 'node:test';
import guildDelete from '../src/events/guildDelete.js';
import { GameScheduler } from '../src/handlers/gameScheduler.js';

test('leaving a server clears only its own in-memory timers and games', async () => {
  const guild = { id: 'leaving', name: 'test server' };
  const other = 'other';
  const clearedQuick = [];
  const client = { gameNight: { clear: id => clearedQuick.push(id) } };
  client.scheduler = new GameScheduler(client);
  const timer = () => setTimeout(() => {}, 60_000).unref();
  const game = { timeoutHandle: timer(), goHandle: timer(), ended: false };
  for (const [map, item] of [[client.scheduler.timers, timer()], [client.scheduler.cooldowns, timer()],
    [client.scheduler.active, game], [client.scheduler.pendingChannels, 'channel'],
    [client.scheduler.msgRefQueue, ['message']]]) {
    map.set(guild.id, item);
    map.set(other, 'untouched');
  }
  await guildDelete.execute(guild, client);
  assert.equal(game.ended, true);
  assert.deepEqual(clearedQuick, [guild.id]);
  for (const map of [client.scheduler.timers, client.scheduler.cooldowns, client.scheduler.active,
    client.scheduler.pendingChannels, client.scheduler.msgRefQueue]) {
    assert.equal(map.has(guild.id), false);
    assert.equal(map.get(other), 'untouched');
  }
});
