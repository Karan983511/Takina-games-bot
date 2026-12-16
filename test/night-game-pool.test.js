import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkNightAnswer, nightEmbed, pickNightRounds } from '../src/games/nightGames.js';
import { createChampionService } from '../src/services/gameNightChampion.js';

let seed = 24;
const random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);

test('ten different exclusive games can be picked, three distinct games per event', () => {
  const seen = new Set();
  for (let i = 0; i < 250; i++) {
    const rounds = pickNightRounds(random);
    assert.equal(new Set(rounds.map(game => game.id)).size, 3);
    for (const game of rounds) {
      seen.add(game.id);
      assert.ok(nightEmbed(game).toJSON().description);
      if (game.choices) {
        assert.equal(game.choices[game.correctIndex], game.solution);
        assert.equal(checkNightAnswer(game, game.solution), false); // button-only
      } else assert.equal(checkNightAnswer(game, game.solution), true);
      if (game.id === 'memory') {
        assert.match(game.solution, /^[1-9]{5}$/);
        assert.doesNotMatch(nightEmbed(game).toJSON().description, new RegExp(game.solution));
      }
    }
  }
  assert.deepEqual([...seen].sort(), ['alpha', 'anagram', 'count', 'double', 'emoji', 'gap', 'memory', 'odd', 'riddle', 'typing']);
});

const roleId = '100000000000000001';
function fixture({ channelGrant = false, failRemove = false } = {}) {
  const log = [];
  const role = { id: roleId, managed: false, mentionable: false, editable: true, permissions: { bitfield: 0n } };
  const member = (id, owns) => {
    const cache = new Map(owns ? [[roleId, role]] : []);
    return { id, roles: { cache,
      add: async () => { cache.set(roleId, role); log.push(['add', id]); },
      remove: async () => {
        if (id === 'old' && failRemove) throw new Error('permission lost');
        cache.delete(roleId); log.push(['remove', id]);
      },
    } };
  };
  const old = member('old', true), winner = member('winner', false);
  const roleHolder = { value: { roleId, championId: 'old' } };
  const model = {
    findOne: () => ({ lean: async () => roleHolder.value }),
    updateOne: async (_filter, op) => {
      roleHolder.value = { ...roleHolder.value, ...op.$set };
      return { matchedCount: 1 };
    },
    deleteOne: async () => { roleHolder.value = null; },
  };
  const allow = { bitfield: channelGrant ? 1n : 0n };
  const guild = {
    id: 'guild', ownerId: 'admin', roles: { cache: new Map([[roleId, role]]) },
    channels: { cache: new Map([['channel', { permissionOverwrites: { cache: new Map([[roleId, { allow }]]) } }]]) },
    members: { me: { permissions: { has: () => true } }, fetch: async (id) => id === 'old' ? old : winner },
  };
  const actor = { id: 'admin', permissions: { has: () => true } };
  return { service: createChampionService({ model }), guild, actor, log, roleHolder };
}
test('champion transfer adds the new winner and removes only the tracked previous holder', async () => {
  const { service, guild, log, roleHolder } = fixture();
  assert.match(await service.award(guild, 'winner'), /Champion role/);
  assert.deepEqual(log, [['add', 'winner'], ['remove', 'old']]);
  assert.equal(roleHolder.value.championId, 'winner');
});
test('rejects a role that grants any channel permissions', async () => {
  const { service, guild, actor, log } = fixture({ channelGrant: true });
  assert.match(await service.configure(guild, actor, roleId), /no server or channel permissions/);
  assert.match(await service.award(guild, 'winner'), /wasn’t awarded/);
  assert.deepEqual(log, []);
});
test('if transfer fails, a newly added reward is removed and prior champion remains recorded', async () => {
  const { service, guild, log, roleHolder } = fixture({ failRemove: true });
  assert.match(await service.award(guild, 'winner'), /may not have completed/);
  assert.deepEqual(log, [['add', 'winner'], ['remove', 'winner']]);
  assert.equal(roleHolder.value.championId, 'old');
});
