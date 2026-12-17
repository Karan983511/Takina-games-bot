import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ChannelType } from 'discord.js';
import { GameScheduler } from '../src/handlers/gameScheduler.js';
import { createRegularGamePostMemory } from '../src/services/regularGamePostMemory.js';

function fixture(enabled = ['math']) {
  const events = [];
  const messages = new Map();
  let next = 0;
  let clock = 100;
  const refs = new Map();
  const store = {
    find: async guildId => refs.get(guildId),
    save: async (guildId, ref) => { refs.set(guildId, ref); return true; },
  };
  const createChannel = id => ({
    id, type: ChannelType.GuildText, permissionsFor: () => ({ has: () => true }),
    messages: { fetch: async msgId => {
      if (typeof msgId === 'object') {
        assert.equal(msgId.cache, false);
        assert.equal(msgId.force, true);
        msgId = msgId.message;
        assert.ok(msgId, 'Must fetch one exact post, not channel history');
      }
      events.push('fetch:' + id + ':' + msgId);
      return messages.get(id + ':' + msgId) ?? null;
    } },
    send: async () => {
      const msgId = String(++next);
      events.push('send:' + id + ':' + msgId);
      const message = { id: msgId, author: { id: 'takina' }, createdTimestamp: clock += 10, edit: async () => {}, delete: async () => {
        events.push('delete:' + id + ':' + msgId);
        messages.delete(id + ':' + msgId);
      } };
      messages.set(id + ':' + msgId, message);
      return message;
    },
  });
  const a = createChannel('a'), b = createChannel('b');
  const guild = { id: 'guild', members: { me: {} }, channels: { cache: new Map([['a', a], ['b', b]]) } };
  const config = { allowedChannels: ['a'] };
  const client = {
    user: { id: 'takina' },
    guilds: { cache: new Map([[guild.id, guild]]) },
    config: { get: () => config, enabledGames: () => enabled },
  };
  const warnings = [];
  const boot = (storage = store) => {
    const postMemory = createRegularGamePostMemory({
      store: storage, startedAt: clock + 1, log: () => {}, warn: (...args) => warnings.push(args),
    });
    const s = new GameScheduler(client, { postMemory });
    s.questionFeeds = { take: () => undefined };
    return s;
  };
  const post = async (s, channel) => {
    config.allowedChannels = [channel.id];
    await s._runGame(guild.id);
    const state = s.active.get(guild.id);
    if (state) clearTimeout(state.timeoutHandle);
    return state;
  };
  return { a,b,guild,boot,post,events,messages,refs,config,client,warnings };
}

test('old cleanup starts before the third game posts, even in a different channel', async () => {
  const f = fixture(), s = f.boot();
  await f.post(s,f.a);
  await f.post(s,f.a);
  assert.deepEqual(f.events,['send:a:1','send:a:2']);
  await f.post(s,f.b);
  assert.deepEqual(f.events,['send:a:1','send:a:2','fetch:a:1','send:b:3','delete:a:1']);
  assert.deepEqual([...f.messages.keys()],['a:2','b:3']);
});

test('after loading fresh memory, restart checks only the latest regular post and does so before sending', async () => {
  const f = fixture(), original = f.boot();
  await f.post(original,f.a);
  await f.post(original,f.a);
  assert.equal(f.refs.get(f.guild.id).messageId, '2');

  // A separate send by Takina, such as a Game Night post, must not be inferred from the channel's last message.
  await f.a.send({ content: 'Game Night round' });
  const restarted = f.boot();
  await f.post(restarted,f.b);
  assert.deepEqual(f.events,['send:a:1','send:a:2','send:a:3','fetch:a:2','delete:a:2','send:b:4']);
  assert.deepEqual([...f.messages.keys()],['a:1','a:3','b:4']);
  await f.post(restarted,f.b);
  assert.equal(f.events.filter(x => x.startsWith('fetch:')).length, 1);
  await f.post(restarted,f.b);
  await new Promise(setImmediate);
  assert.deepEqual([...f.messages.keys()],['a:1','a:3','b:5','b:6']);
});

test('a real reward announcement is never recorded and survives restart cleanup', async (t) => {
  const f = fixture(), original = f.boot();
  f.config.rewardRoleIds = ['gold'];
  f.client.config.getUserCollection = () => ({ owned: [] });
  f.client.config.addOwnedRole = () => {};
  f.client.config.equipRole = () => {};
  f.guild.roles = { cache: new Map([['gold', { color: 123 }]]) };
  f.guild.members.fetch = async () => ({ roles: { add: async () => {} } });
  t.mock.method(Math, 'random', () => 0);
  await f.post(original,f.a);
  await original._endGame(f.guild.id, { id: 'winner' });
  original.stopGuild(f.guild.id);
  assert.equal(f.refs.get(f.guild.id).messageId, '1');
  assert.ok(f.messages.has('a:2'), 'The reward message was actually sent');

  await f.post(f.boot(),f.b);
  assert.deepEqual([...f.messages.keys()],['a:2','b:3']);
});

test('an older untracked message and a pinned tracked game are left alone', async () => {
  const f = fixture();
  await f.a.send();
  const original = f.boot();
  await f.post(original,f.a);
  f.messages.get('a:2').pinned = true;
  await f.post(f.boot(),f.b);
  assert.deepEqual([...f.messages.keys()],['a:1','a:2','b:3']);
  assert.deepEqual(f.events,['send:a:1','send:a:2','fetch:a:2','send:b:3']);
});

test('unavailable memory does not prevent new games from posting', async () => {
  const f = fixture();
  const fail = async () => { throw new Error('MongoDB unavailable'); };
  await f.post(f.boot({find: fail, save: fail}),f.a);
  assert.deepEqual(f.events,['send:a:1']);
  assert.equal(f.warnings.length, 2);
});

test('old Would You Rather results are deleted with the tracked oldest game', async () => {
  const f = fixture(['wouldYouRather']),s=f.boot();
  await f.post(s,f.a);
  await s._endGame(f.guild.id, null);
  s.stopGuild(f.guild.id);
  await f.post(s,f.a);
  await f.post(s,f.b);
  await new Promise(setImmediate);
  assert.ok(f.events.includes('delete:a:1'));
  assert.ok(f.events.includes('delete:a:2'));
  assert.deepEqual([...f.messages.keys()], ['a:3','b:4']);
});

test('a missing or mismatched recorded post never triggers broader cleanup', async () => {
  for (const missing of [true, false]) {
    const f = fixture();
    await f.post(f.boot(),f.a);
    if (missing) f.messages.delete('a:1');
    else f.messages.get('a:1').author.id = 'someone-else';
    await f.post(f.boot(),f.b);
    assert.deepEqual(f.events,['send:a:1','fetch:a:1','send:b:2']);
  }
});
