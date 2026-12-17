import {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, ChannelSelectMenuBuilder, ChannelType,
  MessageFlags, ModalBuilder, PermissionFlagsBits, RoleSelectMenuBuilder, StringSelectMenuBuilder, TextInputBuilder, TextInputStyle,
} from 'discord.js';
import { quickCard } from '../games/quickGameCards.js';
import { championSummary } from '../services/gameNightChampion.js';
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

const weekdays = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const drafts = new Map();
const DRAFT_MS = 20 * 60_000;
const pad = value => String(value).padStart(2, '0');
const displayTime = value => {
  const [hour, minute] = value.split(':');
  return `${Number(hour) % 12 || 12}:${minute} ${Number(hour) < 12 ? 'AM' : 'PM'}`;
};
const options = (key, placeholder, choices, current) => row(new StringSelectMenuBuilder()
  .setCustomId(id(key)).setPlaceholder(placeholder)
  .addOptions(choices.map(([value, label]) => ({ value, label, default: value === current }))));
const dayOptions = weekdays.map(day => [day.slice(0, 3), day]);
const hours = Array.from({ length: 24 }, (_, h) => [pad(h), displayTime(`${pad(h)}:00`)]);
const minutes = group => Array.from({ length: 20 }, (_, i) => {
  const value = pad(group * 20 + i);
  return [value, value];
});
const toPanel = (title, description, components, note) => ({
  content: null,
  embeds: [quickCard(title, note ? `${note}\n\n${description}` : description)],
  components,
  allowedMentions: { parse: [] },
});

function schedulePicker(draft, note) {
  if (draft.editor) {
    const [hour, minute] = draft.editTime.split(':');
    const group = draft.minuteGroup;
    return toPanel(draft.editor === 'time' ? 'Choose earliest start' : 'Choose latest start',
      `Selected: **${displayTime(draft.editTime)}** (${draft.timeZone}).`, [
        options('pickHour', 'Choose the hour', hours, hour),
        options('pickMinuteGroup', 'Choose a minute range', [['0', '00 to 19'], ['1', '20 to 39'], ['2', '40 to 59']], String(group)),
        options('pickMinute', 'Choose the minute', minutes(group), minute),
        row(button('pickTimeDone', 'Use this time', ButtonStyle.Primary), button('pickTimeBack', 'Back')),
      ], note);
  }
  return toPanel('Set Quick Game schedule', [
    `Day: **${dayOptions.find(([id]) => id === draft.weekday)?.[1] ?? draft.weekday}**`,
    `Earliest: **${displayTime(draft.time)}**`,
    `Latest: **${draft.endTime ? displayTime(draft.endTime) : 'None (fixed time)'}**`,
    `Time zone: **${draft.timeZone}**`,
    'A latest time gives Takina a window to pick from. Nothing changes until you save.',
  ].join('\n'), [
    options('pickDay', 'Choose the weekday', dayOptions, draft.weekday),
    row(button('pickEarliest', 'Earliest start'), button('pickLatest', 'Latest start'), button('pickFixed', 'Use fixed time'), button('pickZone', 'Time zone')),
    row(button('pickSave', 'Save schedule', ButtonStyle.Success), button('pickCancel', 'Cancel')),
  ], note);
}

function draftKey(interaction) {
  return interaction.message?.id && interaction.user?.id
    ? `${interaction.guild.id}:${interaction.user.id}:${interaction.message.id}` : null;
}
function pruneDrafts(now) {
  for (const [key, draft] of drafts) if (draft.expiresAt <= now) drafts.delete(key);
}

const PAGE_SIZE = 8;
const awardKey = award => `${award.userId}:${award.roleId}:${award.expiresAt}`;
const matchesAward = value => {
  const found = /^(\d{17,20}):(\d{17,20}):(\d{10,15})$/.exec(value);
  return found ? { userId: found[1], roleId: found[2], expiresAt: Number(found[3]) } : null;
};
function championsPanel(guild, awards, page, canRemove, note = null) {
  const last = Math.max(0, Math.ceil(awards.length / PAGE_SIZE) - 1);
  page = Math.max(0, Math.min(last, page));
  const visible = awards.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);
  const rows = [];
  if (visible.length && canRemove) rows.push(row(new StringSelectMenuBuilder()
    .setCustomId(id('championChoose')).setPlaceholder('Select one Champion to review removal')
    .addOptions(visible.map(award => {
      const member = guild.members.cache?.get(award.userId);
      const role = guild.roles.cache.get(award.roleId);
      return {
        value: awardKey(award),
        label: (member?.displayName ?? award.userId).slice(0, 100),
        description: (role?.name ?? 'Champion award').slice(0, 100),
      };
    }))));
  rows.push(row(button(`championPage:${page - 1}`, 'Previous').setDisabled(page === 0),
    button(`championPage:${page + 1}`, 'Next').setDisabled(page === last),
    button('championBack', 'Back to setup')));
  return toPanel('Manage Champions',
    `**Tracked active awards · ${page + 1}/${last + 1}**\n${championSummary(visible, PAGE_SIZE)}\n\n` +
      (canRemove ? 'Select a Champion to review removal. Nothing is removed until you confirm.' : 'Manage Roles is required to remove an award.'),
    rows, note);
}

export function nightPanel(config, reward, note, awards = []) {
  const status = config.enabled ? 'On' : 'Off';
  const schedule = config.weekday ? `${config.weekday} · ${config.time}${config.endTime ? `–${config.endTime} (random)` : ''} · ${config.timeZone}` : 'Not set';
  const subtitle = 'Weekly Quick Game is separate from the regular games and Booster Manager.';
  const embed = quickCard('Manage Quick Game', note ? `${note}\n\n${subtitle}` : subtitle)
    .addFields(
      { name: 'Weekly start', value: `${status} · ${schedule}`, inline: true },
      { name: 'Quick Game channel', value: config.channelId ? `<#${config.channelId}>` : 'Not set', inline: true },
      { name: 'Ping role', value: config.pingRoleId ? `<@&${config.pingRoleId}>` : 'None', inline: true },
      { name: 'Champion role', value: reward.roleId ? `<@&${reward.roleId}>` : 'None', inline: true },
      { name: 'Winner rule', value: 'One winner · fastest correct answers break score ties', inline: true },
      { name: 'Role duration', value: reward.durationText ?? '7d', inline: true },
      { name: 'Current Champions', value: championSummary(awards) },
    );
  return {
    content: null, embeds: [embed],
    components: [
      row(new ChannelSelectMenuBuilder().setCustomId(id('channel')).setPlaceholder('Choose the event channel').addChannelTypes(ChannelType.GuildText)),
      row(new RoleSelectMenuBuilder().setCustomId(id('ping')).setPlaceholder('Choose the ping role')),
      row(new RoleSelectMenuBuilder().setCustomId(id('champion')).setPlaceholder('Choose the cosmetic Champion role')),
      row(button('schedule', 'Set day & time window'), button('toggle', config.enabled ? 'Disable weekly start' : 'Enable weekly start', config.enabled ? ButtonStyle.Danger : ButtonStyle.Success), button('clearPing', 'Clear ping')),
      row(button('duration', 'Champion duration'), button('championList', 'Manage Champions'), button('clearChampion', 'Turn off awards')),
    ], allowedMentions: { parse: [] },
  };
}

export async function manageGameNight(interaction, client, action = 'open') {
  const whisper = content => interaction.reply({ embeds: [quickCard('Manage Quick Game', content)], flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
  if (!interaction.guild || !interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
    return whisper('You need Manage Server to open or change Quick Game controls.');
  }
  const guild = interaction.guild;
  const game = client.gameNight;
  const canRemove = interaction.memberPermissions.has(PermissionFlagsBits.ManageRoles);
  const removal = action === 'championChoose' || action.startsWith('championRemove:');
  const championActions = ['champion', 'duration', 'saveDuration', 'clearChampion'];
  if ((championActions.includes(action) || removal) && !canRemove) {
    return whisper('You need Manage Roles to change Champion settings.');
  }
  const key = draftKey(interaction);
  const now = Date.now();
  pruneDrafts(now);
  let draft = key && drafts.get(key);
  const list = () => game.champion.activeAwards?.(guild) ?? Promise.resolve([]);
  const view = async note => {
    const [config, reward, awards] = await Promise.all([game.weekly.settings(guild.id), game.champion.settings(guild.id), list()]);
    return nightPanel(config, reward, note, awards);
  };
  try {
    if (action === 'open') {
      // The entry button is on the public dashboard; keep the initial controls private.
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      return interaction.editReply(await view());
    }
    if (action === 'duration' && interaction.isButton()) {
      const modal = new ModalBuilder().setCustomId(id('saveDuration')).setTitle('Champion role duration')
        .addComponents(field('duration', '24h, 7d, or default', null, 8));
      return interaction.showModal(modal);
    }
    if (action === 'pickZone' && draft && interaction.isButton()) {
      const modal = new ModalBuilder().setCustomId(id('pickSaveZone')).setTitle('Quick Game time zone')
        .addComponents(field('tz', 'Time zone (e.g. Asia/Kolkata)', draft.timeZone, 64));
      return interaction.showModal(modal);
    }

    if (!interaction.message?.id || (interaction.isModalSubmit?.() && !interaction.isFromMessage?.())) {
      return whisper('Open a fresh Manage Quick Game panel and try again.');
    }
    await interaction.deferUpdate();
    const done = async msg => interaction.editReply(await view(msg));
    if (championActions.includes(action) && game.hasSession(guild.id)) return done('End the current Quick Game before changing the reward.');
    if (action === 'championBack') return done();
    if (action === 'championList' || action.startsWith('championPage:')) {
      const page = Number(action.split(':')[1]) || 0;
      return interaction.editReply(championsPanel(guild, await list(), page, canRemove));
    }
    if (action === 'championChoose' && interaction.isStringSelectMenu?.()) {
      const key = interaction.values[0];
      const selected = (await list()).find(award => awardKey(award) === key);
      if (!selected) return interaction.editReply(championsPanel(guild, await list(), 0, canRemove, 'That award changed or expired.'));
      return interaction.editReply(toPanel('Remove this Champion award?',
        `${championSummary([selected])}\n\nThis only removes the selected award. Other Champions keep their roles.`,
        [row(button(`championRemove:${key}`, 'Confirm removal', ButtonStyle.Danger), button('championList', 'Cancel'))]));
    }
    if (action.startsWith('championRemove:') && interaction.isButton()) {
      const target = matchesAward(action.slice('championRemove:'.length));
      if (!target) return done('That confirmation is no longer valid.');
      const actor = await guild.members.fetch(interaction.user.id);
      const result = await game.champion.removeAward(guild, actor, target);
      return interaction.editReply(championsPanel(guild, await list(), 0, canRemove, result));
    }
    const cfg = await game.weekly.settings(guild.id);
    if (action === 'schedule' && key && interaction.isButton()) {
      draft = {
        weekday: cfg.weekday ?? 'Sat', time: cfg.time ?? '20:00', endTime: cfg.endTime ?? null,
        timeZone: cfg.timeZone ?? 'Asia/Kolkata', expiresAt: now + DRAFT_MS,
      };
      drafts.set(key, draft);
      return interaction.editReply(schedulePicker(draft));
    }
    if (action.startsWith('pick')) {
      if (!draft) return done('That schedule editor expired. Open Set day & time window to try again.');
      draft.expiresAt = now + DRAFT_MS;
      const value = interaction.isStringSelectMenu?.() ? interaction.values[0] : null;
      if (action === 'pickDay' && dayOptions.some(([day]) => day === value)) draft.weekday = value;
      if (action === 'pickEarliest' || action === 'pickLatest') {
        draft.editor = action === 'pickEarliest' ? 'time' : 'endTime';
        draft.editTime = draft[draft.editor] ?? draft.time;
        draft.minuteGroup = Math.floor(Number(draft.editTime.slice(3)) / 20);
      }
      if (draft.editor && action === 'pickHour' && hours.some(([hour]) => hour === value)) draft.editTime = `${value}:${draft.editTime.slice(3)}`;
      if (draft.editor && action === 'pickMinuteGroup' && ['0', '1', '2'].includes(value)) draft.minuteGroup = Number(value);
      if (draft.editor && action === 'pickMinute' && minutes(draft.minuteGroup).some(([min]) => min === value)) draft.editTime = `${draft.editTime.slice(0, 2)}:${value}`;
      if (draft.editor && action === 'pickTimeDone') {
        draft[draft.editor] = draft.editTime;
        draft.editor = null;
      }
      if (action === 'pickTimeBack') draft.editor = null;
      if (action === 'pickFixed') draft.endTime = null;
      if (action === 'pickSaveZone' && interaction.isModalSubmit()) {
        const valid = parseWeekly('Saturday', '20:00', interaction.fields.getTextInputValue('tz'));
        if (!valid) return interaction.editReply(schedulePicker(draft, 'Use a time zone like Asia/Kolkata. Your other selections are unchanged.'));
        draft.timeZone = valid.timeZone;
      }
      if (action === 'pickCancel') {
        drafts.delete(key);
        return done('Schedule not changed.');
      }
      if (action === 'pickSave') {
        const weekly = parseWeekly(draft.weekday, draft.time, draft.timeZone, draft.endTime ?? '');
        if (!weekly) return interaction.editReply(schedulePicker(draft, 'Latest start must be later on the same day. Or choose Use fixed time.'));
        if (['weekday', 'time', 'endTime', 'timeZone'].every(field => (cfg[field] ?? null) === weekly[field])) {
          drafts.delete(key);
          return done('Schedule unchanged.');
        }
        await game.weekly.save(guild.id, { ...weekly, enabled: false });
        drafts.delete(key);
        return done('Schedule saved. Enable weekly start when you’re ready.');
      }
      return interaction.editReply(schedulePicker(draft));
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
    return interaction.deferred ? interaction.editReply({ content: null, embeds: [quickCard('Manage Quick Game', message)], allowedMentions: { parse: [] } }).catch(() => {}) : whisper(message).catch(() => {});
  }
}

export const nightPanelAction = customId => customId?.startsWith(id('')) ? customId.slice(id('').length) : null;
