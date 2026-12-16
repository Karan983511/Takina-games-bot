import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ChannelType } from 'discord.js';
import { createRegularGameMessages } from '../src/services/regularGameMessages.js';
import { GameScheduler } from '../src/handlers/gameScheduler.js';

function fixture() {
  const docs = new Map();
  const deleted = [];
  const messages = new Map();
  const reports = [];
  const errors = new Map();
  const model = {
    async updateOne({ messageId, guildId }, { $setOnInsert, $addToSet }) {
      if ($setOnInsert && !docs.has(messageId)) docs.set(messageId, { ...$setOnInsert, messageId, replyIds: [] });
      if ($addToSet && docs.get(messageId)?.guildId === guildId) docs.get(messageId).replyIds.push($addToSet.replyIds);
    },
    find({ guildId }) {
      let from, limit;
      return {
        sort() { return this; },
        skip(n) { from = n; return this; },
        limit(n) { limit = n; return this; },
        async lean() {
          return [...docs.values()].filter(x => x.guildId === guildId)
            .sort((a,b) => b.postedAt - a.postedAt).slice(from, from + limit);
        },
      };
    },
    async deleteOne({ messageId }) { docs.delete(messageId); },
  };
  const service = () => createRegularGameMessages({ model, report: (...args) => reports.push(args) });
  const channel = id => ({
    id, type: ChannelType.GuildText, permissionsFor: () => ({ has: () => true }),
    messages: { fetch: async key => {
      if (errors.has(key)) throw Object.assign(new Error('mock Discord error'), { code: errors.get(key) });
      const value = messages.get(id + ':' + key);
      if (!value) throw Object.assign(new Error('missing'), { code: 10008 });
      return value;
    } },
  });
  const a = channel('a'), b = channel('b');
  const guild = { id: 'guild', members: { me: {} }, channels: { cache: new Map([['a', a], ['b', b]]) } };
  const make = (ch, id, time, author = 'bot') => {
    const m = { id, author: { id: author }, createdTimestamp: time, delete: async () => {
      deleted.push(ch.id + ':' + id);
      messages.delete(ch.id + ':' + id);
    } };
    messages.set(ch.id + ':' + id, m);
    return m;
  };
  return { a,b,guild,service,make,docs,deleted,reports,errors };
}

test('retains two regular game posts across a restart and channel change; prunes only exact tracked IDs', async () => {
  const f = fixture();
  const before = f.service();
  await before.posted(f.guild, f.a, f.make(f.a,'one',10), 'bot');
  await before.recordReply(f.guild.id,'one', f.make(f.a,'results',11), 'bot');
  await before.posted(f.guild, f.a, f.make(f.a,'two',20), 'bot');
  f.make(f.a,'gamenight',19);
  f.make(f.a,'member-chat',18,'member');
  assert.deepEqual(f.deleted, []);
  const restarted = f.service();
  await restarted.posted(f.guild, f.b, f.make(f.b,'three',30), 'bot');
  assert.deepEqual(f.deleted, ['a:one','a:results']);
  assert.deepEqual([...f.docs.keys()], ['two','three']);
});

test('does not delete another author, retires missing refs, and retries permission failures', async () => {
  const f = fixture(), s = f.service();
  const first = f.make(f.a,'one',10);
  await s.posted(f.guild,f.a,first,'bot');
  await s.recordReply(f.guild.id,'one',f.make(f.a,'results',11),'bot');
  f.make(f.a,'one',10,'member');
  f.errors.set('results', 50001);
  await s.posted(f.guild,f.a,f.make(f.a,'two',20),'bot');
  await s.posted(f.guild,f.b,f.make(f.b,'three',30),'bot');
  assert.deepEqual(f.deleted, []);
  assert.ok(f.docs.has('one'));
  assert.equal(f.reports.length, 1);
  f.errors.set('results',10008);
  await s.posted(f.guild,f.b,f.make(f.b,'four',40),'bot');
  assert.deepEqual(f.deleted, ['a:two']);
  assert.deepEqual([...f.docs.keys()], ['three','four']);
});

test('a failed regular post does not trigger cleanup', async () => {
  const f = fixture();
  const client = {
    guilds: { cache: new Map([[f.guild.id, f.guild]]) }, user: { id: 'bot' },
    config: { get: () => ({ allowedChannels: ['a'] }), enabledGames: () => ['math'] },
  };
  f.a.send = async () => { throw new Error('Discord unavailable'); };
  const scheduler = new GameScheduler(client, {
    gameMessages: { posted: () => assert.fail('A failed send must not start cleanup') },
  });
  scheduler.questionFeeds = { take: () => undefined };
  await scheduler._runGame(f.guild.id);
  assert.equal(scheduler.active.size, 0);
});
