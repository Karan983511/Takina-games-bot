const SNOWFLAKE = /^\d{17,20}$/;
const LOG_LEVELS = ['error', 'warn', 'info', 'debug'];

// Only return fixed messages. Credentials must never be part of setup output.
export function inspectSetup(env) {
  const errors = [];
  const warnings = [];

  if (!env.DISCORD_TOKEN?.trim() || env.DISCORD_TOKEN === 'your_bot_token_here') {
    errors.push('DISCORD_TOKEN is missing. Copy the bot token from the Discord Developer Portal into your host’s Variables.');
  }
  if (!SNOWFLAKE.test(env.CLIENT_ID ?? '')) {
    errors.push('CLIENT_ID must be the numeric Application ID from Discord Developer Portal → General Information.');
  }
  if (!/^mongodb(?:\+srv)?:\/\/[^\s/][^\s]*$/.test(env.MONGODB_URI ?? '') ||
      /<db_password>|<password>|your_mongodb_connection_string_here/i.test(env.MONGODB_URI ?? '')) {
    errors.push('MONGODB_URI must be a complete MongoDB connection string with no password placeholder.');
  }
  if (env.GUILD_ID && !SNOWFLAKE.test(env.GUILD_ID)) {
    errors.push('GUILD_ID must be the numeric server ID. Leave it empty only for global slash-command registration.');
  }
  if (env.LOG_LEVEL && !LOG_LEVELS.includes(env.LOG_LEVEL)) {
    warnings.push('LOG_LEVEL should be error, warn, info, or debug.');
  }

  return { errors, warnings, commandScope: env.GUILD_ID ? 'server' : 'global' };
}

export function printSetupIssues({ errors, warnings }) {
  for (const warning of warnings) console.warn(`[Setup] ${warning}`);
  for (const error of errors) console.error(`[Setup] ${error}`);
}
