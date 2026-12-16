import assert from 'node:assert/strict';
import { test } from 'node:test';
import { inspectSetup } from '../src/setupConfig.js';

const required = {
  DISCORD_TOKEN: 'dummy-token-not-for-a-live-account',
  CLIENT_ID: '123456789012345678',
  MONGODB_URI: 'mongodb+srv://test:dummy-password@example.invalid/takina_test',
};

test('setup reports all missing required variables in one pass', () => {
  const result = inspectSetup({});
  assert.equal(result.errors.length, 3);
  for (const variable of Object.keys(required)) {
    assert.ok(result.errors.some((error) => error.startsWith(variable)));
  }
});

test('standard Railway variables pass without exposing their values', () => {
  const result = inspectSetup({ ...required, GUILD_ID: '223456789012345678', LOG_LEVEL: 'info' });
  assert.deepEqual(result, { errors: [], warnings: [], commandScope: 'server' });
  assert.deepEqual(inspectSetup(required), { errors: [], warnings: [], commandScope: 'global' });
});

test('invalid IDs and placeholder strings produce safe, actionable errors', () => {
  const result = inspectSetup({
    DISCORD_TOKEN: 'your_bot_token_here',
    CLIENT_ID: 'not-an-id',
    MONGODB_URI: 'mongodb+srv://private-name:<db_password>@example.invalid',
    GUILD_ID: 'not-a-server-id',
    LOG_LEVEL: 'verbose',
  });
  assert.equal(result.errors.length, 4);
  assert.equal(result.warnings.length, 1);
  assert.doesNotMatch(JSON.stringify(result), /private-name|db_password|not-an-id|not-a-server-id/);
});

test('a private MongoDB service can use a standard mongodb URI', () => {
  assert.equal(inspectSetup({ ...required, MONGODB_URI: 'mongodb://db:27017/takina_test' }).errors.length, 0);
});
