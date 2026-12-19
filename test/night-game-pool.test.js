import assert from 'node:assert/strict';
import { test } from 'node:test';
import { nightEmbed, pickNightRounds } from '../src/games/nightGames.js';
import { createChampionService } from '../src/services/gameNightChampion.js';

let seed = 24;
const random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);

test('ten different exclusive games can be picked, five distinct games per event', () => {
  const seen = new Set();
  for (let i = 0; i < 250; i++) {
    const rounds = pickNightRounds(random);
    assert.equal(new Set(rounds.map(game => game.id)).size, 5);
    for (const game of rounds) {
      seen.add(game.id);
      assert.ok(nightEmbed(game).toJSON().description);
      assert.equal(game.choices.length, 4);
      assert.doesNotMatch(nightEmbed(game).toJSON().description, /\*\*[A-D]\.\*\*/);
      assert.equal(new Set(game.choices.map(choice => choice.toLowerCase())).size, 4);
      assert.equal(game.choices[game.correctIndex], game.solution);
      if (game.id === 'memory') {
        assert.match(game.solution, /^[1-9]{5}$/);
        assert.match(nightEmbed(game).toJSON().description, /Which code/);
      }
    }
  }
  assert.deepEqual([...seen].sort(), ['alpha', 'anagram', 'count', 'double', 'emoji', 'gap', 'memory', 'odd', 'riddle', 'typing']);
});

const roleId = '100000000000000001';
function fixture({ channelGrant = false, failWrite = false, durationMs } = {}) {
  let clock = Date.UTC(2026, 11, 16);
  const log = [];
  const role = { id: roleId, managed: false, mentionable: false, editable: true, permissions: { bitfield: 0n } };
  const member = (id, owns) => {
    const cache = new Map(owns ? [[roleId, role]] : []);
    return { id, roles: { cache,
      add: async () => { cache.set(roleId, role); log.push(['add', id]); },
      remove: async () => {
        cache.delete(roleId); log.push(['remove', id]);
      },
    } };
  };
  const old = member('old', true), winner = member('winner', false), second = member('second', false), manual = member('manual', true);
  const roleHolder = { value: { roleId, championId: 'old', durationMs } };
  const model = {
    findOne: () => ({ lean: async () => roleHolder.value }),
    updateOne: async (_filter, op) => {
      if (failWrite && op.$set?.timedAwards?.some(x => x.userId === 'winner')) return { matchedCount: 0 };
      roleHolder.value = { ...roleHolder.value, ...op.$set };
      if (op.$pull?.timedAwards) {
        const old = op.$pull.timedAwards;
        roleHolder.value.timedAwards = roleHolder.value.timedAwards.filter(l =>
          l.roleId !== old.roleId || l.userId !== old.userId || +l.expiresAt !== +old.expiresAt);
      }
      return { matchedCount: 1 };
    },
    deleteOne: async () => { roleHolder.value = null; },
  };
  const allow = { bitfield: channelGrant ? 1n : 0n };
  const guild = {
    id: 'guild', ownerId: 'admin', roles: { cache: new Map([[roleId, role]]) },
    channels: { cache: new Map([['channel', { permissionOverwrites: { cache: new Map([[roleId, { allow }]]) } }]]) },
    members: { me: { permissions: { has: () => true } }, fetch: async (request) => request ? ({old, winner, second, manual})[request.user] : new Map([['old', old], ['winner', winner], ['second', second]]) },
  };
  const actor = { id: 'admin', permissions: { has: () => true } };
  const createService = () => createChampionService({ model, now: () => clock });
  return { service: createService(), createService, guild, actor, log, roleHolder, advance: (delta) => { clock += delta; } };
}
test('default awards last one week and overlapping winners keep separate timers', async () => {
  const day = 86_400_000;
  const { service, guild, log, roleHolder, advance } = fixture();
  assert.match(await service.award(guild, ['winner']), /7d/);
  advance(day);
  await service.award(guild, ['second', 'manual']);
  assert.deepEqual(log, [['add', 'winner'], ['add', 'second']]);
  const times = new Map(roleHolder.value.timedAwards.map(lease => [lease.userId, +lease.expiresAt]));
  assert.equal(times.get('old'), times.get('winner')); // Existing tracked untimed role is preserved and now has a timer.
  assert.equal(times.get('second') - times.get('winner'), day);
  assert.ok(!times.has('manual'));
  advance(6 * day);
  await service.expire(guild);
  assert.deepEqual(log.slice(2), [['remove', 'old'], ['remove', 'winner']]);
  assert.deepEqual(roleHolder.value.timedAwards.map(lease => lease.userId), ['second']);
});
test('rejects a role that grants any channel permissions', async () => {
  const { service, guild, actor, log } = fixture({ channelGrant: true });
  assert.match(await service.configure(guild, actor, roleId), /no server or channel permissions/);
  assert.match(await service.award(guild, ['winner', 'second', 'manual']), /wasn’t awarded/);
  assert.deepEqual(log, []);
});
test('if saving a new award fails, undo only the newly added role', async () => {
  const { service, guild, log, roleHolder } = fixture({ failWrite: true });
  assert.match(await service.award(guild, ['winner']), /may not have completed/);
  assert.deepEqual(log, [['add', 'winner'], ['remove', 'winner']]);
  assert.deepEqual(roleHolder.value.timedAwards.map(lease => lease.userId), ['old']);
});

test('duration settings accept 24h and 7d and require Manage Roles', async () => {
  const { service, guild, actor, roleHolder } = fixture();
  assert.match(await service.setDuration(guild, { permissions: { has: () => false } }, '24h'), /Manage Roles/);
  assert.match(await service.setDuration(guild, actor, '31d'), /Allowed range/);
  assert.match(await service.setDuration(guild, actor, '24h'), /1d/);
  assert.equal(roleHolder.value.durationMs, 86_400_000);
  assert.match(await service.setDuration(guild, actor, '7d'), /7d/);
  assert.match(await service.setDuration(guild, actor, 'default'), /7d/);
});

test('timed winners keep individual expiry dates across nights and restart, including with awards off', async () => {
  const hour = 3_600_000;
  const { service, createService, guild, actor, log, roleHolder, advance } = fixture({ durationMs: 24 * hour });
  await service.award(guild, ['winner', 'manual']);
  assert.deepEqual(log, [['add', 'winner']]);
  assert.deepEqual(roleHolder.value.timedAwards.map(x => x.userId), ['old','winner']);
  advance(hour);
  await service.setDuration(guild, actor, '7d');
  await service.award(guild, ['second']);
  assert.deepEqual(log.at(-1), ['add', 'second']);
  advance(23 * hour - 1);
  const restarted = createService();
  await restarted.expire(guild);
  assert.equal(log.length, 2);
  await restarted.configure(guild, actor, 'off');
  advance(1);
  await restarted.expire(guild);
  assert.deepEqual(log.at(-1), ['remove', 'winner']);
  assert.deepEqual(roleHolder.value.timedAwards.map(x => x.userId), ['second']);
  advance(7 * 24 * hour);
  await restarted.expire(guild);
  assert.deepEqual(log.at(-1), ['remove', 'second']);
  assert.deepEqual(roleHolder.value.timedAwards, []);
  assert.ok(!log.some(([,id]) => id === 'manual'));
});

test('earning Champion again restarts that winner’s timed award', async () => {
  const hour = 3_600_000;
  const { service, guild, roleHolder, advance, log } = fixture({ durationMs: 24 * hour });
  await service.award(guild, ['winner']);
  const firstExpiry = +roleHolder.value.timedAwards.find(x => x.userId === 'winner').expiresAt;
  advance(hour);
  await service.award(guild, ['winner']);
  assert.equal(+roleHolder.value.timedAwards.find(x => x.userId === 'winner').expiresAt, firstExpiry + hour);
  advance(23 * hour);
  await service.expire(guild);
  assert.ok(!log.some(([action,id]) => action === 'remove' && id === 'winner'));
  advance(hour);
  await service.expire(guild);
  assert.deepEqual(log.at(-1), ['remove', 'winner']);
});

test('winning again with a shorter setting never cuts a current lease short', async () => {
  const { service, guild, actor, roleHolder, advance } = fixture({ durationMs: 7 * 86_400_000 });
  await service.award(guild, ['winner']);
  const end = +roleHolder.value.timedAwards.find(x => x.userId === 'winner').expiresAt;
  advance(86_400_000);
  await service.setDuration(guild, actor, '1d');
  await service.award(guild, ['winner']);
  assert.equal(+roleHolder.value.timedAwards.find(x => x.userId === 'winner').expiresAt, end);
});

test('Missing Letter choices all match the visible pattern, even when checking every clue', () => {
  const seen = new Set();
  for (let i = 0; i < 350; i++) {
    for (const round of pickNightRounds(random).filter(game => game.id === 'gap')) {
      const mask = round.prompt.match(/# ([A-Z_]+)/)[1];
      assert.match(round.prompt, /\*\*Clue:\*\*/);
      const pattern = new RegExp('^' + mask.replace('_', '[A-Z]') + '$');
      assert.equal(round.choices.length, 4);
      assert.equal(new Set(round.choices).size, 4);
      round.choices.forEach(word => assert.match(word, pattern));
      assert.equal(round.choices[round.correctIndex], round.solution);
      seen.add(mask);
    }
  }
  assert.ok(seen.size >= 20, `Expected at least 20 Missing Letter patterns, got ${seen.size}`);
});

test('the generated visual, alphabetical, and anagram rounds have just one valid choice', () => {
  const sorted = value => [...value.toUpperCase()].sort().join('');
  const seen = new Set();
  for (let i = 0; i < 280; i++) {
    for (const round of pickNightRounds(random)) {
      if (!['anagram', 'count', 'double', 'alpha', 'emoji'].includes(round.id)) continue;
      seen.add(round.id);
      let correct;
      if (round.id === 'anagram') {
        const scramble = round.prompt.match(/# ([A-Z]+)/)[1];
        assert.ok(round.choices.every(choice => choice.length === scramble.length));
        correct = round.choices.filter(choice => sorted(choice) === sorted(scramble));
      } else if (round.id === 'count') {
        const target = round.prompt.match(/How many (\S+) do you see/)[1];
        const tiles = round.prompt.split('\n\n').at(-1).split(/\s+/);
        assert.equal(tiles.length, 14);
        correct = [String(tiles.filter(tile => tile === target).length)];
      } else if (round.id === 'double') {
        const tiles = round.prompt.split('\n# ')[1].split(' ');
        correct = round.choices.filter(choice => tiles.filter(tile => tile === choice).length === 2);
      } else if (round.id === 'alpha') {
        correct = [[...round.choices].sort().at(round.prompt.includes('**last**') ? -1 : 0)];
      } else {
        assert.match(round.prompt, /\*\*Text clue:\*\*/);
        assert.equal(round.buttonsPerRow, 2);
        continue;
      }
      assert.deepEqual(correct, [round.solution]);
    }
  }
  assert.equal(seen.size, 5);
});

test('removing one active Champion only clears that exact lease and requires Manage Roles', async () => {
  const { service, guild, actor, log } = fixture();
  await service.award(guild, ['winner', 'second']);
  const awards = await service.activeAwards(guild);
  assert.equal(awards.length, 3);
  const winner = awards.find(award => award.userId === 'winner');
  assert.match(await service.removeAward(guild, { permissions: { has: () => false } }, winner), /Manage Roles/);
  assert.deepEqual(log, [['add', 'winner'], ['add', 'second']]);
  assert.match(await service.removeAward(guild, actor, winner), /award removed/);
  assert.deepEqual(log, [['add', 'winner'], ['add', 'second'], ['remove', 'winner']]);
  assert.deepEqual((await service.activeAwards(guild)).map(a => a.userId).sort(), ['old', 'second']);
});

test('a stale confirmation cannot remove a renewed Champion award', async () => {
  const { service, guild, actor, log, advance } = fixture();
  await service.award(guild, ['winner']);
  const award = (await service.activeAwards(guild)).find(a => a.userId === 'winner');
  advance(1000);
  await service.award(guild, ['winner']);
  assert.match(await service.removeAward(guild, actor, award), /changed or expired/);
  assert.deepEqual(log, [['add', 'winner']]);
});

test('a shorter reward setting does not show a false expiry when the winner still has longer left', async () => {
  const day = 86_400_000;
  const { service, guild, actor, advance } = fixture({ durationMs: 7 * day });
  await service.award(guild, ['winner']);
  const end = (await service.activeAwards(guild)).find(a => a.userId === 'winner').expiresAt;
  advance(day);
  await service.setDuration(guild, actor, '1d');
  const result = await service.award(guild, ['winner']);
  assert.ok(result.includes('<t:' + Math.floor(end / 1000) + ':R>'));
  assert.doesNotMatch(result, /for 1d/);
});

test('an uncached Champion role is verified before expiry discards its saved timer', async () => {
  const { service, guild, roleHolder, advance, log } = fixture({ durationMs: 60_000 });
  await service.award(guild, ['winner']);
  const role = guild.roles.cache.get(roleId);
  guild.roles.cache.clear();
  guild.roles.fetch = async () => { throw new Error('Discord is temporarily unavailable'); };
  advance(60_000);
  await service.expire(guild);
  assert.equal(roleHolder.value.timedAwards.length, 2);
  guild.roles.fetch = async () => role;
  await service.expire(guild);
  assert.equal(roleHolder.value.timedAwards.length, 0);
  assert.deepEqual(log.slice(1), [['remove', 'old'], ['remove', 'winner']]);
});
