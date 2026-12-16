import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ChannelType } from 'discord.js';
import { isOldRegularGame, sweepStartupGameHistory } from '../src/services/startupGameHistory.js';

const cutoff = Date.parse('2026-12-16T14:00:00Z');
const idAt = (ms, sequence = 0) => String(((BigInt(ms) - 1420070400000n) << 22n) + BigInt(sequence));
const regularTitle = '🏳️  Flag Guess!';
const ember = (title = regularTitle, footer = 'Takina Games', description = 'Guess the flag.') => ({ title, description, footer: { text: footer } });
function fixture() {
  const deleted = [];
  const scans = [];
  const live = new Map();
  const bot = { id: 'takina' };
  const msg = (sequence, overrides = {}) => {
    const time = overrides.createdTimestamp ?? cutoff - 60_000 + sequence;
    const id = idAt(time, sequence);
    return { id, createdTimestamp: time, author: bot, pinned: false, content: '', attachments: new Map(),
      embeds: [ember()], delete: async () => { deleted.push(id); }, ...overrides };
  };
  const good = msg(1);
  const newlyPinned = msg(2);
  const result = msg(3, { embeds: [ember('📊 Would You Rather — Results')] });
  const night = msg(4, { content: '**Round 1/3**', embeds: [ember('Memory Flash')] });
  const member = msg(5, { author: { id: 'random' } });
  const later = msg(6, { createdTimestamp: cutoff + 500 });
  const otherBotPost = msg(7, { embeds: [ember('Takina Setup')] });
  const pinned = msg(8, { pinned: true });
  const channel = (id, list, access = true) => ({
    id, type: ChannelType.GuildText, permissionsFor: () => ({ has: () => access }),
    messages: { fetch: async (query) => {
      assert.equal(query.cache, false);
      if (query.message) return live.get(query.message);
      scans.push(id);
      const ordered = list.filter(m => BigInt(m.id) < BigInt(query.before))
        .sort((a, b) => BigInt(a.id) < BigInt(b.id) ? 1 : -1);
      return new Map(ordered.slice(0, query.limit).map(m => [m.id, m]));
    } },
  });
  for (const m of [good, newlyPinned, result, night, member, later, otherBotPost, pinned]) live.set(m.id, m);
  live.set(newlyPinned.id, { ...newlyPinned, pinned: true });
  const allowed = [
    channel('games-one', [good, newlyPinned, night, member, later]),
    channel('games-two', [result, otherBotPost, pinned]),
    channel('unreadable', [msg(9)], false),
  ];
  const guild = { id:'wind', members:{me:bot}, channels:{cache:new Map(allowed.map(c=>[c.id,c]))} };
  const other = { id:'other', members:{me:bot}, channels:{cache:new Map([['other-c', channel('other-c', [msg(10)])]])} };
  const client = { user:bot, guilds:{cache:new Map([['wind',guild],['other',other]])} };
  const settings = { guildId:'wind', cutoff, pageSize:2, pause:async()=>{}, log:()=>{}, warn:()=>{} };
  return { client,settings,deleted,scans,good,result,newlyPinned,night,member,later,otherBotPost,pinned };
}

test('known legacy regular-game posts match; other authors, pinned posts, new messages and Game Night do not', () => {
  const f = fixture();
  assert.ok(isOldRegularGame(f.good, 'takina', cutoff));
  assert.ok(isOldRegularGame(f.result, 'takina', cutoff));
  for (const m of [f.night,f.member,f.later,f.otherBotPost,f.pinned]) assert.equal(isOldRegularGame(m, 'takina', cutoff), false);
  assert.equal(isOldRegularGame({...f.good, embeds:[ember("⏰ Time's Up!",'Takina Games','Unrelated alert')]},'takina',cutoff), false);
});

test('preview scans pages in the configured guild only and never deletes', async () => {
  const f=fixture();
  const off=await sweepStartupGameHistory(f.client,{...f.settings,mode:'off'});
  assert.equal(off.channels,0);
  const result=await sweepStartupGameHistory(f.client,{...f.settings,mode:'preview'});
  assert.equal(result.channels,2);
  assert.equal(result.skippedChannels,1);
  assert.equal(result.matches,3);
  assert.equal(result.removed,0);
  assert.ok(f.scans.filter(c=>c==='games-one').length>1);
  assert.ok(f.scans.every(c=>c==='games-one'||c==='games-two'));
  assert.deepEqual(f.deleted,[]);
});

test('explicit delete mode re-verifies each exact match and preserves newly pinned posts', async () => {
  const f=fixture();
  const result=await sweepStartupGameHistory(f.client,{...f.settings,mode:'delete'});
  assert.equal(result.matches,3);
  assert.equal(result.skippedPosts,1);
  assert.equal(result.removed,2);
  assert.deepEqual(f.deleted,[f.good.id,f.result.id]);
});
