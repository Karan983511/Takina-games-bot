import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Collection } from 'discord.js';
import BoosterRole from '../src/booster/models/BoosterRole.js';
import { handleBoostLost } from '../src/booster/services/roleService.js';

test('booster-loss cleanup preserves the saved role profile while removing only the owned role', async t => {
  const calls = [];
  const doc = { userId: 'owner', active: true, roleId: 'cosmetic', name: 'Maple', color: '#F5B942',
    sharedWith: ['shared'], save: async () => calls.push('saved profile') };
  const role = { id: 'cosmetic', delete: async () => calls.push('deleted cosmetic role') };
  const member = id => ({ id, roles: { cache: new Set(['cosmetic']), remove: async r => calls.push(`${id}:${r.id}`) } });
  const guild = { id: 'guild', roles: { cache: new Map([[role.id, role]]) },
    members: { cache: new Collection([['owner', member('owner')], ['shared', member('shared')]]) } };
  const find = t.mock.method(BoosterRole, 'findOne', async () => doc);
  assert.equal(await handleBoostLost(guild, 'owner'), doc);
  assert.deepEqual(find.mock.calls[0].arguments, [{ guildId: guild.id, userId: 'owner', active: true }]);
  assert.deepEqual(calls, ['shared:cosmetic', 'owner:cosmetic', 'deleted cosmetic role', 'saved profile']);
  assert.equal(doc.active, false);
  assert.equal(doc.roleId, null);
  assert.ok(doc.softDeletedAt instanceof Date);
  assert.equal(doc.name, 'Maple');
  assert.deepEqual(doc.sharedWith, ['shared']);
});
