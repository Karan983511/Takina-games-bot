import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ChannelType } from 'discord.js';
import { GameScheduler } from '../src/handlers/gameScheduler.js';

function fixture(enabled = ['math']) {
  const events = [];
  const messages = new Map();
  let next = 0;
  const createChannel = id => ({
    id, type: ChannelType.GuildText, permissionsFor: () => ({ has: () => true }),
    messages: { fetch: async msgId => {
      events.push('fetch:' + id + ':' + msgId);
      return messages.get(id + ':' + msgId) ?? null;
    } },
    send: async () => {
      const msgId = String(++next);
      events.push('send:' + id + ':' + msgId);
      const message = { id: msgId, edit: async () => {}, delete: async () => {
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
    guilds: { cache: new Map([[guild.id, guild]]) },
    config: { get: () => config, enabledGames: () => enabled },
  };
  const boot = () => {
    const s = new GameScheduler(client);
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
  return { a,b,guild,boot,post,events,messages };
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

test('a restart forgets old game-post IDs and never scans channel history', async () => {
  const f = fixture(), original = f.boot();
  await f.post(original,f.a);
  await f.post(original,f.a);
  const restarted = f.boot();
  await f.post(restarted,f.b);
  assert.deepEqual(f.events,['send:a:1','send:a:2','send:b:3']);
  assert.deepEqual([...f.messages.keys()],['a:1','a:2','b:3']);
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
