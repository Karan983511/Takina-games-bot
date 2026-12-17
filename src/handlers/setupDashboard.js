import {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, MessageFlags,
  PermissionFlagsBits,
} from 'discord.js';
import { manageGameNight } from './gameNightPanel.js';
import { quickCard } from '../games/quickGameCards.js';
import mongoose from 'mongoose';
import { isAdmin } from '../booster/utils/validators.js';

const BUTTONS = new Map([
  ['takina_dashboard_games', { command: 'setup', label: 'Manage games' }],
  ['takina_dashboard_boosters', { command: 'bsetup', label: 'Manage boosters' }],
  ['takina_dashboard_night', { command: 'night', label: 'Manage Quick Game' }],
]);

export function isSetupDashboardCommand(content) {
  return content === '.setup' || content === '.bsetup';
}

export async function postSetupDashboard(message, client) {
  if (!isAdmin(message.member)) return;

  const games = client.config.getGamesOverview(message.guild.id);
  const database = mongoose.connection.readyState === 1 ? 'Connected' : 'Not connected';
  const embed = new EmbedBuilder()
    .setColor(0xF47FFF)
    .setTitle('Takina Setup')
    .setDescription('Everyone can see this overview. The buttons open private controls for members with Manage Server.')
    .addFields(
      { name: 'Games', value: `Auto-games: ${games.enabled ? 'on' : 'off'} · ${games.enabledCount} enabled`, inline: true },
      { name: 'Booster Manager', value: 'Custom roles, sharing, rotation, and retention.', inline: true },
      { name: 'Quick Game', value: 'Manual starts, announcement settings, and Champion awards.', inline: true },
      { name: 'Database', value: database, inline: true },
    )
    .setFooter({ text: 'Status at the time this menu was posted' });

  const buttons = [...BUTTONS].map(([id, { label }]) => new ButtonBuilder()
    .setCustomId(id)
    .setLabel(label)
    .setStyle(ButtonStyle.Secondary));

  return message.channel.send({
    embeds: [embed],
    components: [new ActionRowBuilder().addComponents(...buttons)],
    allowedMentions: { parse: [] },
  }).catch(() => {
    console.warn('[SetupDashboard] Could not post the dashboard. Check channel permissions.');
  });
}

export async function handleSetupDashboardButton(interaction, client) {
  const action = BUTTONS.get(interaction.customId);
  if (!action || !interaction.isButton()) return;

  if (!interaction.guildId || !interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
    const error = 'You need Manage Server to open these controls.';
    return interaction.reply({ ...(action.command === 'night' ? { embeds: [quickCard('Quick Game', error)], allowedMentions: { parse: [] } } : { content: error }), flags: MessageFlags.Ephemeral });
  }

  if (action.command === 'night') return manageGameNight(interaction, client);
  const command = client.commands.get(action.command);
  if (!command?.execute) {
    return interaction.reply({ content: 'This setup menu is not available right now.', flags: MessageFlags.Ephemeral });
  }

  // Both existing setup commands defer an ephemeral reply. They never edit the public message.
  try {
    return await command.execute(interaction, client);
  } catch {
    const reply = { content: 'Could not open the setup menu. Please try again.', flags: MessageFlags.Ephemeral };
    if (interaction.deferred || interaction.replied) return interaction.followUp(reply).catch(() => {});
    return interaction.reply(reply).catch(() => {});
  }
}
