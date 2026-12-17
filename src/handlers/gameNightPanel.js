import {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, ChannelSelectMenuBuilder, ChannelType, EmbedBuilder,
  MessageFlags, ModalBuilder, PermissionFlagsBits, RoleSelectMenuBuilder, TextInputBuilder, TextInputStyle,
} from 'discord.js';
import { canHostNight, canPingNight, parseWeekly } from '../services/gameNightSchedule.js';

const id = key => `takina_nightpanel_${key}`;
const row = (...components) => new ActionRowBuilder().addComponents(...components);
const button = (key, label, style = ButtonStyle.Secondary) => new ButtonBuilder().setCustomId(id(key)).setLabel(label).setStyle(style);
const field = (key, label, preset, limit, required = true) => {
  const value = new TextInputBuilder().setCustomId(key).setLabel(label).setStyle(TextInputStyle.Short)
    .setMaxLength(limit).setRequired(required);
  if (preset) value.setValue(preset);
  return row(value);
};

export function nightPanel(config, reward, note) {
  const status = config.enabled ? 'On' : 'Off';
  const schedule = config.weekday ? `${config.weekday} · ${config.time}${config.endTime ? `–${config.endTime} (random)` : ''} · ${config.timeZone}` : 'Not set';
  const embed = new EmbedBuilder().setTitle('Manage Quick Game').setColor(0xF5B942)
    .setDescription('Weekly Quick Game is separate from the regular games and Booster Manager.')
    .addFields(
      { name: 'Weekly start', value: `${status} · ${schedule}`, inline: true },
      { name: 'Quick Game channel', value: config.channelId ? `<#${config.channelId}>` : 'Not set', inline: true },
      { name: 'Ping role', value: config.pingRoleId ? `<@&${config.pingRoleId}>` : 'None', inline: true },
      { name: 'Champion role', value: reward.roleId ? `<@&${reward.roleId}>` : 'None', inline: true },
      { name: 'Winner rule', value: 'One winner · fastest correct answers break score ties', inline: true },
      { name: 'Role duration', value: reward.durationText ?? '7d', inline: true },
    );
  return {
    content: note ?? null, embeds: [embed],
    components: [
      row(new ChannelSelectMenuBuilder().setCustomId(id('channel')).setPlaceholder('Choose the event channel').addChannelTypes(ChannelType.GuildText)),
      row(new RoleSelectMenuBuilder().setCustomId(id('ping')).setPlaceholder('Choose the ping role')),
      row(new RoleSelectMenuBuilder().setCustomId(id('champion')).setPlaceholder('Choose the cosmetic Champion role')),
      row(button('schedule', 'Set day & time window'), button('toggle', config.enabled ? 'Disable weekly start' : 'Enable weekly start', config.enabled ? ButtonStyle.Danger : ButtonStyle.Success), button('clearPing', 'Clear ping')),
      row(button('duration', 'Champion duration'), button('clearChampion', 'Turn off awards')),
    ], allowedMentions: { parse: [] },
  };
}

export async function manageGameNight(interaction, client, action = 'open') {
  const whisper = content => interaction.reply({ content, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
  if (!interaction.guild || !interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
    return whisper('You need Manage Server to open or change Quick Game controls.');
  }
  const guild = interaction.guild;
  const game = client.gameNight;
  const championActions = ['champion', 'duration', 'saveDuration', 'clearChampion'];
  if (championActions.includes(action) && !interaction.memberPermissions.has(PermissionFlagsBits.ManageRoles)) {
    return whisper('You need Manage Roles to change Champion settings.');
  }
  const fields = action === 'schedule' || action === 'duration';
  if (!fields) await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const view = async note => nightPanel(await game.weekly.settings(guild.id), await game.champion.settings(guild.id), note);
  try {
    const cfg = await game.weekly.settings(guild.id);
    if (action === 'open') return interaction.editReply(await view());
    if (fields && interaction.isButton()) {
      const modal = new ModalBuilder().setCustomId(id(action === 'schedule' ? 'saveSchedule' : 'saveDuration'))
        .setTitle(action === 'schedule' ? 'Weekly Quick Game' : 'Champion role duration');
      if (action === 'schedule') {
        modal.addComponents(field('day', 'Day (e.g. Saturday)', cfg.weekday, 12),
          field('time', 'Earliest start (24-hour HH:MM)', cfg.time, 5),
          field('endTime', 'Latest start (optional for a fixed time)', cfg.endTime, 5, false),
          field('tz', 'Time zone (e.g. Asia/Kolkata)', cfg.timeZone ?? 'Asia/Kolkata', 64));
      } else modal.addComponents(field('duration', '24h, 7d, or default', null, 8));
      return interaction.showModal(modal);
    }
    const done = async msg => interaction.editReply(await view(msg));
    if (championActions.includes(action) && game.hasSession(guild.id)) return done('End the current Quick Game before changing the reward.');
    if (action === 'saveSchedule' && interaction.isModalSubmit()) {
      const read = key => interaction.fields.getTextInputValue(key);
      const weekly = parseWeekly(read('day'), read('time'), read('tz'), read('endTime'));
      if (!weekly) return done('Use a weekday, a 24-hour start time, and a zone like Asia/Kolkata. If you set a latest time, it must be later on the same day.');
      await game.weekly.save(guild.id, { ...weekly, enabled: false });
      return done('Schedule saved. Enable weekly start when you’re ready.');
    }
    if (action === 'channel' && interaction.isChannelSelectMenu()) {
      const channelId = interaction.values[0];
      if (!canHostNight(guild, guild.channels.cache.get(channelId))) return done('Choose a text channel Takina can view, post in, and send embeds to.');
      await game.weekly.save(guild.id, { channelId, enabled: false });
      return done('Channel saved. Enable weekly start when you’re ready.');
    }
    if (action === 'ping' && interaction.isRoleSelectMenu()) {
      const role = guild.roles.cache.get(interaction.values[0]);
      if (!role || role.id === guild.id || role.managed) return done('Choose a regular server role, not @everyone or a bot-managed role.');
      if (!canPingNight(guild, role, guild.channels.cache.get(cfg.channelId))) {
        return done('For a private ping role, choose the event channel first and grant Takina the role-mention permission in that channel.');
      }
      const reward = await game.champion.settings(guild.id);
      if (reward.roleId === role.id) return done('Choose a separate ping role, not the Champion role.');
      await game.weekly.save(guild.id, { pingRoleId: role.id, enabled: false });
      return done('Ping role saved. Enable weekly start when you’re ready.');
    }
    if (action === 'clearPing') {
      await game.weekly.save(guild.id, { pingRoleId: null });
      return done('Weekly starts no longer ping a role.');
    }
    if (action === 'toggle') {
      if (!cfg.enabled) {
        if (!cfg.weekday || !cfg.time || !cfg.timeZone || !canHostNight(guild, guild.channels.cache.get(cfg.channelId))) {
          return done('Set the day, time, and event channel first.');
        }
        if (cfg.pingRoleId && !canPingNight(guild, guild.roles.cache.get(cfg.pingRoleId), guild.channels.cache.get(cfg.channelId))) {
          return done('Make sure Takina can mention the selected role in this channel, or clear the ping role.');
        }
      }
      await game.weekly.save(guild.id, { enabled: !cfg.enabled });
      return done(cfg.enabled ? 'Weekly starts are off.' : 'Weekly starts are on.');
    }
    const actor = await guild.members.fetch(interaction.user.id);
    if (action === 'champion' && interaction.isRoleSelectMenu()) {
      if (cfg.pingRoleId === interaction.values[0]) return done('Choose a separate cosmetic Champion role, not the ping role.');
      return done(await game.champion.configure(guild, actor, interaction.values[0]));
    }
    if (action === 'clearChampion') return done(await game.champion.configure(guild, actor, 'off'));
    if (action === 'saveDuration' && interaction.isModalSubmit()) {
      return done(await game.champion.setDuration(guild, actor, interaction.fields.getTextInputValue('duration').trim()));
    }
    return done('Unknown Quick Game action.');
  } catch {
    const message = 'Could not open or save Quick Game settings. Try again.';
    return interaction.deferred ? interaction.editReply({ content: message }).catch(() => {}) : whisper(message).catch(() => {});
  }
}

export const nightPanelAction = customId => customId?.startsWith(id('')) ? customId.slice(id('').length) : null;
