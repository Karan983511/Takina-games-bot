import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Client, Events } from 'discord.js';
import { ConfigService } from '../src/services/configService.js';
import { stopCleanupService } from '../src/booster/services/cleanupService.js';
import { stopRotationService } from '../src/booster/services/rotationService.js';
import { ALL_GAMES } from '../src/games/index.js';

test('the bot starts and loads its handlers without live services', { timeout: 5000 }, async (t) => {
  const env = { DISCORD_TOKEN: 'offline-token', CLIENT_ID: '123456789012345678', MONGODB_URI: 'mongodb://127.0.0.1:1/offline' };
  for (const [key, value] of Object.entries(env)) {
    const original = process.env[key];
    process.env[key] = value;
    t.after(() => {
      if (original === undefined) delete process.env[key];
      else process.env[key] = original;
    });
  }
  t.after(stopCleanupService);
  t.after(stopRotationService);

  let finishLogin;
  const login = new Promise((resolve) => { finishLogin = resolve; });
  const connect = t.mock.method(ConfigService.prototype, 'connect', async () => {});
  t.mock.method(Client.prototype, 'login', async function (token) {
    finishLogin({ client: this, token });
  });

  await import('../index.js');
  const { client, token } = await login;

  assert.equal(connect.mock.callCount(), 1);
  assert.equal(token, env.DISCORD_TOKEN);
  assert.deepEqual([...client.commands.keys()].sort(), ['bsetup', 'setup']);
  for (const name of [
    Events.ClientReady, Events.GuildCreate, Events.GuildDelete, Events.GuildBanAdd,
    Events.GuildMemberAdd, Events.GuildMemberRemove, Events.GuildMemberUpdate,
    Events.InteractionCreate, Events.MessageCreate,
  ]) {
    assert.ok(client.listenerCount(name) > 0, `Missing event: ${name}`);
  }
});

test('all eight mini-games build their opening Discord messages', () => {
  assert.deepEqual(Object.keys(ALL_GAMES).sort(), [
    'buttonRace', 'colorPicker', 'flag', 'math', 'numberSequence', 'trivia', 'wordBackwards', 'wouldYouRather',
  ]);
  for (const [name, game] of Object.entries(ALL_GAMES)) {
    const state = { ...game.build(), timeoutSeconds: 30 };
    const embed = game.embed(state).toJSON();
    assert.ok(embed.title || embed.description, `Empty opening message for ${name}`);
    for (const row of game.rows?.(state) ?? []) {
      assert.ok(row.toJSON().components.length > 0, `Empty button row for ${name}`);
    }
  }
});

test('all eight regular games handle valid answers or votes and render their ending cards', () => {
  const serialize = card => assert.ok(card?.toJSON().title || card?.toJSON().description);
  for (const [name, def] of Object.entries(ALL_GAMES)) {
    const game = def.build();
    serialize(def.timeout(game));
    if (def.check) {
      const answer = name === 'flag' ? game.answers[0] : String(game.answer);
      assert.equal(def.check(game, { content: answer }), true, name);
      assert.equal(def.check(game, { content: 'definitely not the answer!' }), false, name);
    } else {
      const ids = def.rows(game).flatMap(row => row.toJSON().components.map(item => item.custom_id));
      if (def.isWyr) {
        const [a,b] = ids.filter(def.isVote);
        def.voteFor(game, 'first', a);
        def.voteFor(game, 'first', b);
        assert.deepEqual([...game.votesA, ...game.votesB], ['first']);
        serialize(def.votersEmbed(game));
      } else {
        if (name === 'buttonRace') {
          assert.ok(ids.some(id => def.isWrong(game, id)));
          game.waiting = false;
        }
        assert.equal(ids.filter(id => def.isCorrect(game, id)).length, 1, name);
      }
    }
    if (def.win) serialize(def.win('<@123456789012345678>', game));
  }
});
