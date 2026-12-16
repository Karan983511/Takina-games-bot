import fs from 'fs/promises';
import path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import { ApplicationCommandOptionType, ApplicationCommandType, Routes } from 'discord.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export async function loadCommands(client) {
  const commandsPath = path.join(__dirname, '../commands');
  const files = (await fs.readdir(commandsPath)).filter(f => f.endsWith('.js'));

  for (const file of files) {
    const filePath = path.join(commandsPath, file);
    const mod = await import(pathToFileURL(filePath).href);
    const command = mod.default ?? mod;
    if (!command?.data || !command?.execute) {
      console.warn(`[CommandLoader] ${file} is missing data or execute, skipping.`);
      continue;
    }
    client.commands.set(command.data.name, command);
    console.log(`[CommandLoader] Loaded /${command.data.name}`);
  }
}

const LEGACY_SETUP_OPTIONS = ['channels-add', 'channels-clear', 'channels-remove', 'game-toggle'];

function isLegacyGlobalSetup(command, appId) {
  if (command?.application_id !== appId || command.type !== ApplicationCommandType.ChatInput ||
      command.name !== 'setup' || !/^\d+$/.test(command.id ?? '') || !Array.isArray(command.options)) return false;
  const subcommands = new Set(command.options
    .filter((option) => option.type === ApplicationCommandOptionType.Subcommand)
    .map((option) => option.name));
  return LEGACY_SETUP_OPTIONS.every((name) => subcommands.has(name));
}

function hasCurrentGuildPanels(commands) {
  return Array.isArray(commands) && ['setup', 'bsetup'].every((name) =>
    commands.some((cmd) => cmd.name === name && cmd.type === ApplicationCommandType.ChatInput && !cmd.options?.length)
  );
}

export async function reconcileLegacySetup(client, appId, guildId, guildCommands) {
  // Never remove a global entry if this bot is serving other guilds, or if
  // Discord has not confirmed the two replacements in the intended guild.
  const guilds = client.guilds?.cache;
  if (!guildId || guilds?.size !== 1 || !guilds.has(guildId) || !hasCurrentGuildPanels(guildCommands)) return;

  try {
    const globals = await client.rest.get(Routes.applicationCommands(appId));
    if (!Array.isArray(globals)) throw new Error('Unexpected global command response');
    const legacy = globals.find((command) => isLegacyGlobalSetup(command, appId));
    if (!legacy) {
      console.log('[CommandLoader] No matching legacy global /setup found.');
      return;
    }
    await client.rest.delete(Routes.applicationCommand(appId, legacy.id));
    console.log('[CommandLoader] Removed the legacy global /setup subcommands; server setup panels kept.');
  } catch {
    console.warn('[CommandLoader] Could not verify or remove the legacy global /setup; server setup panels kept.');
  }
}

export async function registerCommands(client) {
  const body = client.commands.map(c => c.data.toJSON());
  const guildId = process.env.GUILD_ID;

  if (guildId) {
    // Instant guild-level registration (dev)
    const registered = await client.rest.put(
      Routes.applicationGuildCommands(process.env.CLIENT_ID, guildId),
      { body }
    );
    console.log(`[CommandLoader] Registered ${body.length} commands to guild ${guildId}`);
    await reconcileLegacySetup(client, process.env.CLIENT_ID, guildId, registered);
  } else {
    // Global registration (up to 1 hour)
    await client.rest.put(
      Routes.applicationCommands(process.env.CLIENT_ID),
      { body }
    );
    console.log(`[CommandLoader] Registered ${body.length} commands globally`);
  }
}
