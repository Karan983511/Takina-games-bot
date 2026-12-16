import 'dotenv/config';
import { Client, GatewayIntentBits, Collection } from 'discord.js';
import { REST } from '@discordjs/rest';
import { loadCommands } from './handlers/commandLoader.js';
import { loadEvents } from './handlers/eventLoader.js';
import { GameScheduler } from './handlers/gameScheduler.js';
import { ConfigService } from './services/configService.js';
import { inspectSetup, printSetupIssues } from './setupConfig.js';

// ─── Validate environment ──────────────────────────────────────────────────────
const setup = inspectSetup(process.env);
printSetupIssues(setup);
if (setup.errors.length) process.exit(1);

// ─── Create client ─────────────────────────────────────────────────────────────
const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMembers,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.GuildVoiceStates,
    GatewayIntentBits.MessageContent,
  ],
});

// ─── Attach shared state ───────────────────────────────────────────────────────
client.commands       = new Collection();
client.config         = new ConfigService();
client.scheduler      = new GameScheduler(client);
client.recentActivity = new Map();

client.rest = new REST({ version: '10' }).setToken(process.env.DISCORD_TOKEN);

// ─── Boot ──────────────────────────────────────────────────────────────────────
async function start() {
  let stage = 'MongoDB connection';
  try {
    console.log('[Takina] Connecting to MongoDB...');
    await client.config.connect();

    stage = 'booster startup';
    console.log('[Takina] Initializing booster module...');
    const { initBooster } = await import('./booster/index.js');
    await initBooster(client);

    stage = 'command loading';
    console.log('[Takina] Loading commands...');
    await loadCommands(client);

    stage = 'event loading';
    console.log('[Takina] Loading events...');
    await loadEvents(client);

    stage = 'Discord login';
    console.log('[Takina] Logging into Discord...');
    await client.login(process.env.DISCORD_TOKEN);
  } catch (err) {
    if (stage === 'MongoDB connection') {
      console.error('[Takina] MongoDB connection failed. Check the database credentials and network access.');
    } else if (stage === 'Discord login') {
      console.error('[Takina] Discord login failed. Check the bot token, the enabled intents, and Discord availability.');
    } else {
      console.error(`[Takina] Failed during ${stage}:`, err);
    }
    process.exit(1);
  }
}

start();

export default client;
