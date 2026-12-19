import {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, ChannelSelectMenuBuilder, ChannelType,
  ModalBuilder, PermissionFlagsBits, RoleSelectMenuBuilder, StringSelectMenuBuilder,
  TextInputBuilder, TextInputStyle,
} from 'discord.js';
import { nightGameChoices } from '../games/nightGames.js';
import { quickCard } from '../games/quickGameCards.js';
import { championSummary } from '../services/gameNightChampion.js';
import { canHostNight, canPingNight, discordTime } from '../services/quickGameConfig.js';

const PREFIX = 'takina_nightpanel_';
const NO_PINGS = { parse: [] };
const PANEL_TITLE = '🎮 Quick Game control panel';
const PANEL_WAIT = 'Open a fresh panel here with `.setup` → **Manage Quick Game**.';
const PAGE_SIZE = 8;
const sessions = new WeakMap();

const row = (...components) => new ActionRowBuilder().addComponents(...components);
const button = (key, label, style = ButtonStyle.Secondary, disabled = false) =>
  new ButtonBuilder().setCustomId(PREFIX + key).setLabel(label).setStyle(style).setDisabled(disabled);
const channelPicker = (key, label) => row(new ChannelSelectMenuBuilder()
  .setCustomId(PREFIX + key).setPlaceholder(label).addChannelTypes(ChannelType.GuildText));
const rolePicker = (key, label) => row(new RoleSelectMenuBuilder().setCustomId(PREFIX + key).setPlaceholder(label));
const message = (embed, components = []) => ({ embeds: [embed], components, allowedMentions: NO_PINGS });
const notePayload = (text, title = PANEL_TITLE) => message(quickCard(title, text));
const busy = state => ['Announced', 'Active'].includes(state);
const asFooter = progress => `Quick Game: ${progress.state}${
  progress.state === 'Active' && progress.round ? ` · round ${progress.round}/${progress.total}` : ''
}${progress.finishing ? ' · posting results' : ''}`;
const channelText = id => id ? `<#${id}>` : 'Not configured';
const roleText = id => id ? `<@&${id}>` : 'None';
const gameLabel = id => nightGameChoices.find(item => item.id === id)?.title ?? 'Random mix (5 rounds)';
const awardKey = award => `${award.userId}:${award.roleId}:${award.expiresAt}`;
const actorCan = (interaction, permission) => interaction.memberPermissions?.has(permission);
const listAwards = (game, guild) => game.champion.activeAwards?.(guild) ?? Promise.resolve([]);

function stateFor(client, id) {
  let byGuild = sessions.get(client);
  if (!byGuild) sessions.set(client, byGuild = new Map());
  let state = byGuild.get(id);
  if (!state) byGuild.set(id, state = { queue: Promise.resolve(), panels: new Map() });
  return state;
}

function serial(state, work) {
  const next = state.queue.catch(() => {}).then(work);
  state.queue = next;
  return next;
}

function mainView(cfg, reward, progress, note, gameChannelUsable) {
  const status = progress.state;
  const live = progress.finishing ? ' · posting results' : status === 'Announced' && progress.startsAt ? ` · starts ${discordTime(progress.startsAt)}` :
    status === 'Active' && progress.round ? ` · round ${progress.round}/${progress.total}` : '';
  const embed = quickCard(PANEL_TITLE, note || (!gameChannelUsable && !busy(status)
    ? 'Open **Game settings** and choose a game channel where Takina can send messages and embeds.'
    : 'Preview before posting, or start without an announcement.'))
    .addFields(
      { name: 'State', value: `**${status}**${live}`, inline: true },
      { name: 'Game type', value: gameLabel((busy(status) ? progress.gameType : null) ?? cfg.gameType), inline: true },
      { name: 'Game channel', value: channelText((busy(status) ? progress.channelId : null) ?? cfg.channelId), inline: true },
      { name: 'Announcement role', value: roleText(cfg.pingRoleId), inline: true },
      { name: 'Champion reward', value: busy(status) && progress.practice ? 'Casual game · No role reward' : reward.roleId ? `${roleText(reward.roleId)} · ${reward.durationText ?? '7d'}` : 'None', inline: true },
      { name: 'Admin channel (optional)', value: channelText(cfg.adminChannelId), inline: true },
    );
  if (progress.scores) embed.addFields({ name: 'Scoreboard', value: String(progress.scores).slice(0, 1024) });
  return message(embed, [
    row(button('preview', 'Preview announcement', ButtonStyle.Secondary, !gameChannelUsable || busy(status)),
      button('announce', 'Announce · 60s', ButtonStyle.Primary, !gameChannelUsable || busy(status)),
      status === 'Announced' ? button(`skip:${progress.sessionId}`, 'Skip countdown', ButtonStyle.Success, !gameChannelUsable)
        : button('start', 'Start now', ButtonStyle.Success, status === 'Active' || !gameChannelUsable),
      button(busy(status) ? `cancel:${progress.sessionId}` : 'cancel', 'Cancel game', ButtonStyle.Danger, !busy(status) || Boolean(progress.finishing))),
    row(button('config', 'Game settings'), button('reward', 'Reward settings'),
      button('championList', 'Manage Champions'), button('refresh', 'Status / refresh')),
  ]);
}

function settingsView(cfg, reward, progress, note) {
  const embed = quickCard('⚙️ Quick Game settings', note || 'Choose where games are played. The optional admin channel is for `.quickgame` and notices.')
    .addFields(
      { name: 'Game type', value: gameLabel(cfg.gameType), inline: true },
      { name: 'Game channel', value: channelText(cfg.channelId), inline: true },
      { name: 'Admin channel (optional)', value: channelText(cfg.adminChannelId), inline: true },
      { name: 'Announcement role', value: roleText(cfg.pingRoleId), inline: true },
    );
  const controls = [row(button('home', 'Back'), button('clearPing', 'Clear ping role', ButtonStyle.Secondary, busy(progress.state) || !cfg.pingRoleId))];
  if (!busy(progress.state)) {
    const types = nightGameChoices;
    controls.unshift(
      row(new StringSelectMenuBuilder().setCustomId(PREFIX + 'gameType').setPlaceholder('Choose a game type')
        .addOptions(types.map(type => ({ value: type.id, label: type.title, default: type.id === (cfg.gameType ?? 'random') })))),
      channelPicker('gameChannel', 'Choose the main game channel'),
      channelPicker('adminChannel', 'Admin channel for .quickgame and notices (optional)'),
      rolePicker('pingRole', 'Choose the announcement role'),
    );
  }
  return message(embed, controls);
}

function rewardView(cfg, reward, progress, note) {
  const embed = quickCard('🏆 Quick Game reward settings', note || 'Choose a cosmetic role with no extra permissions. Each winner keeps their own expiry.')
    .addFields(
      { name: 'Champion role', value: roleText(reward.roleId), inline: true },
      { name: 'Award duration', value: reward.durationText ?? '7d', inline: true },
      { name: 'Tie-breaker', value: 'Fastest correct answers', inline: true },
    );
  const controls = [row(button('home', 'Back'), button('championList', 'Manage Champions'))];
  if (!busy(progress.state)) controls.unshift(rolePicker('championRole', 'Choose the cosmetic Champion role'),
    row(button('duration', 'Set duration'), button('clearChampion', 'Turn off new awards', ButtonStyle.Secondary, !reward.roleId)));
  return message(embed, controls);
}

function championsView(guild, awards, page, note) {
  const last = Math.max(0, Math.ceil(awards.length / PAGE_SIZE) - 1);
  page = Math.min(Math.max(0, page), last);
  const visible = awards.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);
  const rows = [];
  if (visible.length) rows.push(row(new StringSelectMenuBuilder().setCustomId(PREFIX + 'championChoose')
    .setPlaceholder('Select an award to review removal')
    .addOptions(visible.map(award => ({
      value: awardKey(award),
      label: (guild.members.cache?.get(award.userId)?.displayName ?? award.userId).slice(0, 100),
      description: (guild.roles.cache.get(award.roleId)?.name ?? 'Champion award').slice(0, 100),
    })))));
  rows.push(row(button(`championPage:${page - 1}`, 'Previous', ButtonStyle.Secondary, page === 0),
    button(`championPage:${page + 1}`, 'Next', ButtonStyle.Secondary, page === last), button('home', 'Back')));
  return message(quickCard('🏅 Manage Champions', [
    note,
    `**Tracked active awards · ${page + 1}/${last + 1}**\n${championSummary(visible, PAGE_SIZE)}`,
    'Manage Roles is required to remove an award. Nothing changes until you confirm.',
  ].filter(Boolean).join('\n\n')), rows);
}

const settings = (game, guild) => Promise.all([game.config.settings(guild.id), game.champion.settings(guild.id)]);

async function render(game, guild, panel, snapshot) {
  const [cfg, reward] = snapshot ?? await settings(game, guild);
  const progress = game.state(guild.id);
  const withState = payload => {
    payload.embeds[0].setFooter({ text: asFooter(progress) });
    return payload;
  };
  if (panel.page === 'config') return withState(settingsView(cfg, reward, progress, panel.note));
  if (panel.page === 'reward') return withState(rewardView(cfg, reward, progress, panel.note));
  if (panel.page === 'champions') return withState(championsView(guild, await listAwards(game, guild), panel.index, panel.note));
  if (panel.page === 'confirm' && panel.target) return withState(message(
    quickCard('Remove this Champion award?', `${championSummary([panel.target])}\n\nOnly this person’s tracked award will be removed.`),
    [row(button(`championRemove:${awardKey(panel.target)}`, 'Confirm removal', ButtonStyle.Danger), button('championList', 'Back'))]));
  return mainView(cfg, reward, progress, panel.note, canHostNight(guild, guild.channels.cache.get(cfg.channelId)));
}

export function clearQuickGamePanels(client, guildId) {
  const byGuild = sessions.get(client);
  const state = byGuild?.get(guildId);
  if (!state) return;
  state.panels.clear();
  state.closed = true;
  byGuild.delete(guildId);
}

async function refresh(game, guild, state, panel, snapshot) {
  const current = () => state.panels.get(panel.channelId) === panel;
  if (!current()) return;
  try {
    const payload = await render(game, guild, panel, snapshot);
    if (current()) await panel.message.edit(payload);
  } catch (error) {
    if ([10003, 10008, 50001, 50013].includes(error?.code) && current()) {
      state.panels.delete(panel.channelId);
      if (!state.panels.size) game.watchPanel?.(guild.id, null);
    }
    throw error;
  }
}

// Share reads and serialize changes per server, while each channel keeps its own page.
async function refreshPanels(game, guild, state, source) {
  const panels = [...state.panels.values()];
  if (!panels.length) return;
  const snapshot = await settings(game, guild);
  const results = await Promise.allSettled(panels.map(panel => refresh(game, guild, state, panel, snapshot)));
  // A deleted panel in an unrelated channel must not fail this interaction.
  if (!source) return;
  const result = results[panels.indexOf(source)];
  if (result?.status === 'rejected') throw result.reason;
}

// Bot-authored messages can keep updating after the interaction token expires.
async function showPanel(game, guild, state, channel, dashboardId) {
  const snapshot = await settings(game, guild);
  const [cfg] = snapshot;
  if (state.closed) return;
  if (!dashboardId) {
    if (!canHostNight(guild, guild.channels.cache.get(cfg.adminChannelId))) {
      return channel.send(notePayload('No usable admin channel is configured. ' + PANEL_WAIT));
    }
    if (channel.id !== cfg.adminChannelId) {
      return channel.send(notePayload('Use `.quickgame` in ' + channelText(cfg.adminChannelId) + '. ' + PANEL_WAIT));
    }
  }
  if (!cfg.gameType || ['random', 'riddle'].includes(cfg.gameType)) game.warmFreshQuestions?.();
  const old = state.panels.get(channel.id);
  if (old && (!dashboardId || old.dashboardId === dashboardId)) {
    Object.assign(old, { page: 'main', note: null });
    try { return await refresh(game, guild, state, old, snapshot); }
    catch (error) { if (state.closed || state.panels.has(channel.id)) throw error; }
  }

  const panel = { page: 'main', note: null, channelId: channel.id, dashboardId };
  panel.message = await channel.send(await render(game, guild, panel, snapshot));
  if (state.closed) return;
  if (!state.panels.size) {
    game.watchPanel?.(guild.id, () => {
      // Launch/cancel can already hold this queue. Schedule the refresh without waiting.
      void serial(state, () => refreshPanels(game, guild, state)).catch(() => {});
    });
  }
  state.panels.set(channel.id, panel);
  if (old) await old.message.edit(notePayload('A newer Quick Game panel replaced these controls.')).catch(() => {});
}

export async function openQuickGamePanel(msg, client) {
  const guild = msg.guild;
  const say = text => msg.channel.send(notePayload(text)).catch(() => {});
  if (!guild || !msg.member?.permissions?.has(PermissionFlagsBits.ManageGuild)) return say('You need Manage Server to open Quick Game controls.');
  const state = stateFor(client, guild.id);
  return serial(state, () => showPanel(client.gameNight, guild, state, msg.channel))
    .catch(() => say('Could not open Quick Game controls. Check Takina’s channel permissions and try again.'));
}

function actionAllowed(page, action) {
  if (action === 'home') return page !== 'main';
  if (action === 'championList') return ['main', 'reward', 'confirm'].includes(page);
  if (page === 'main') return ['preview', 'announce', 'start', 'refresh', 'config', 'reward'].includes(action) ||
    action.startsWith('skip:') || action.startsWith('cancel:');
  if (page === 'config') return ['gameType', 'gameChannel', 'adminChannel', 'pingRole', 'clearPing'].includes(action);
  if (page === 'reward') return ['championRole', 'duration', 'saveDuration', 'clearChampion'].includes(action);
  if (page === 'champions') return action === 'championChoose' || action.startsWith('championPage:');
  return page === 'confirm' && action.startsWith('championRemove:');
}

export async function manageGameNight(interaction, client, action = 'open') {
  const respond = (response) => {
    const payload = typeof response === 'string' ? notePayload(response) : response;
    if (interaction.deferred || interaction.replied) return interaction.followUp(payload).catch(() => {});
    return interaction.reply(payload).catch(() => {});
  };
  const guild = interaction.guild;
  if (!guild || !actorCan(interaction, PermissionFlagsBits.ManageGuild)) {
    return respond('You need Manage Server to open or change Quick Game controls.');
  }
  const game = client.gameNight;
  const state = stateFor(client, guild.id);
  try {
    const authored = interaction.message?.author?.id === client.user?.id && !!client.user?.id;
    if (!authored || !interaction.message?.id || !interaction.channelId ||
        interaction.message.channelId !== interaction.channelId) return respond(PANEL_WAIT);

    if (action === 'open') {
      // Acknowledge the dashboard without replacing it or redirecting the admin.
      await interaction.deferUpdate();
      const channel = interaction.channel ?? guild.channels.cache.get(interaction.channelId);
      if (!channel?.send) return respond('I can’t post the Quick Game panel here. Check my channel permissions.');
      return await serial(state, () => showPanel(game, guild, state, channel, interaction.message.id));
    }

    const panel = state.panels.get(interaction.channelId);
    if (!panel || panel.message.id !== interaction.message.id) return respond(PANEL_WAIT);
    if (!actionAllowed(panel.page, action)) return respond('That control is no longer on this page. Try the current controls.');
    const rewardAction = ['championRole', 'duration', 'saveDuration', 'clearChampion', 'championChoose'].includes(action) ||
      action.startsWith('championRemove:');
    if (rewardAction && !actorCan(interaction, PermissionFlagsBits.ManageRoles)) return respond('You need Manage Roles to change or remove Champion awards.');

    // Opening a modal must be the immediate interaction response.
    if (action === 'duration' && interaction.isButton()) {
      if (busy(game.state(guild.id).state)) return respond('End this Quick Game before changing its reward.');
      return await interaction.showModal(new ModalBuilder().setCustomId(PREFIX + 'saveDuration').setTitle('Champion reward duration').addComponents(
        row(new TextInputBuilder().setCustomId('duration').setLabel('1m–30d (e.g. 24h, 7d, or default)')
          .setStyle(TextInputStyle.Short).setMaxLength(8).setRequired(true))));
    }
    if (action === 'preview' && interaction.isButton()) {
      await interaction.deferReply();
      try { return await interaction.editReply(message(await game.preview(guild))); }
      catch { return await interaction.editReply(notePayload('Preview unavailable. Check the game channel, announcement role, and reward settings.')); }
    }

    await interaction.deferUpdate();
    return await serial(state, async () => {
      const cfg = await game.config.settings(guild.id);
      if (state.panels.get(panel.channelId) !== panel || (!panel.dashboardId && cfg.adminChannelId !== panel.channelId)) {
        return respond(PANEL_WAIT);
      }
      if (!actionAllowed(panel.page, action)) return respond('That control is no longer on this page. Try the current controls.');
      const done = (note = null) => { panel.note = note; return refresh(game, guild, state, panel); };
      const saved = note => {
        panel.note = note;
        return refreshPanels(game, guild, state, panel);
      };
      const progress = game.state(guild.id);

      if (action === 'home' || action === 'refresh') { panel.page = 'main'; return done(); }
      if (action === 'config' || action === 'reward') { panel.page = action; return done(); }
      if (action === 'championList' || action.startsWith('championPage:')) {
        panel.page = 'champions';
        panel.index = Math.max(0, Number(action.split(':')[1]) || 0);
        return done();
      }
      if (action === 'championChoose' && interaction.isStringSelectMenu()) {
        panel.target = (await listAwards(game, guild)).find(award => awardKey(award) === interaction.values[0]);
        if (!panel.target) return done('That award changed or expired.');
        panel.page = 'confirm';
        panel.targetBy = interaction.user.id;
        panel.confirmBy = Date.now() + 120_000;
        return done();
      }
      if (action.startsWith('championRemove:') && interaction.isButton()) {
        if (!panel.target || action !== `championRemove:${awardKey(panel.target)}` || Date.now() > panel.confirmBy) {
          panel.page = 'champions';
          panel.target = null;
          return done('This confirmation expired. Select the intended award again.');
        }
        if (panel.targetBy !== interaction.user.id) return respond('Only the admin who selected this award can confirm its removal.');
        const actor = await guild.members.fetch(interaction.user.id);
        const result = await game.champion.removeAward(guild, actor, panel.target);
        panel.page = 'champions';
        panel.target = null;
        panel.index = 0;
        return saved(result);
      }
      // The same panel is reused across games. A delayed click must still refer
      // to the session and action the admin actually saw.
      if ((action.startsWith('skip:') || action.startsWith('cancel:')) && interaction.isButton()) {
        const skip = action.startsWith('skip:');
        if (!progress.sessionId || action.split(':')[1] !== progress.sessionId || (skip && progress.state !== 'Announced')) {
          return done('That control has expired. Use the current controls.');
        }
        if (progress.finishing) return done('Results are already being posted.');
        return done(await (skip ? game.startNow(guild) : game.cancel(guild)));
      }
      if (['announce', 'start'].includes(action) && interaction.isButton()) {
        if (busy(progress.state)) return done('A Quick Game is already announced or active.');
        return done(await (action === 'announce' ? game.announce(guild) : game.startNow(guild)));
      }
      if (busy(progress.state)) return done('End this Quick Game before changing its settings.');

      if (action === 'gameType' && interaction.isStringSelectMenu()) {
        const gameType = interaction.values[0];
        if (gameType !== 'random' && !nightGameChoices.some(item => item.id === gameType)) return done('Choose an available game type.');
        await game.config.save(guild.id, { gameType });
        return saved('Game type saved.');
      }
      if (['gameChannel', 'adminChannel'].includes(action) && interaction.isChannelSelectMenu()) {
        const value = interaction.values[0];
        const channel = guild.channels.cache.get(value);
        if (!canHostNight(guild, channel)) return done('Choose a server text channel where Takina can view, post messages, and send embeds.');
        if (action === 'adminChannel') {
          if (value === cfg.adminChannelId) return done('Admin channel unchanged.');
          await game.config.save(guild.id, { adminChannelId: value });
          const previous = state.panels.get(cfg.adminChannelId);
          if (previous && !previous.dashboardId) {
            state.panels.delete(previous.channelId);
            if (!state.panels.size) game.watchPanel?.(guild.id, null);
            await previous.message.edit(notePayload('Admin shortcut moved to ' + channelText(value) + '. ' + PANEL_WAIT)).catch(() => {});
            if (previous === panel) return refreshPanels(game, guild, state);
          }
          return saved('Admin channel saved. You can keep using this panel.');
        }
        if (cfg.pingRoleId && !canPingNight(guild, guild.roles.cache.get(cfg.pingRoleId), channel)) {
          return done('Takina cannot mention the existing announcement role there. Clear the announcement role first or adjust the channel’s permissions.');
        }
        await game.config.save(guild.id, { channelId: value });
        return saved('Main game channel saved.');
      }
      if (action === 'pingRole' && interaction.isRoleSelectMenu()) {
        const value = interaction.values[0];
        const role = guild.roles.cache.get(value);
        if (!role || role.managed || role.id === guild.id) return done('Choose a normal server role, not @everyone or a managed role.');
        if ((await game.champion.settings(guild.id)).roleId === value) return done('Choose a different role from the Champion reward.');
        const channel = guild.channels.cache.get(cfg.channelId);
        if (!canHostNight(guild, channel) || !canPingNight(guild, role, channel)) {
          return done('Set the main channel first, then choose a role Takina can mention there.');
        }
        await game.config.save(guild.id, { pingRoleId: value });
        return saved('Announcement role saved.');
      }
      if (action === 'clearPing' && interaction.isButton()) {
        await game.config.save(guild.id, { pingRoleId: null });
        return saved('Announcements will not ping a role.');
      }
      if (action === 'championRole' && interaction.isRoleSelectMenu()) {
        if (cfg.pingRoleId === interaction.values[0]) return done('Choose a cosmetic role separate from the announcement role.');
        return saved(await game.champion.configure(guild, await guild.members.fetch(interaction.user.id), interaction.values[0]));
      }
      if (action === 'clearChampion' && interaction.isButton()) {
        return saved(await game.champion.configure(guild, await guild.members.fetch(interaction.user.id), 'off'));
      }
      if (action === 'saveDuration' && interaction.isModalSubmit()) {
        return saved(await game.champion.setDuration(guild, await guild.members.fetch(interaction.user.id),
          interaction.fields.getTextInputValue('duration').trim()));
      }
      return respond('That Quick Game control is unavailable. Try the current controls.');
    });
  } catch {
    const payload = notePayload('Could not complete that action. Check Takina’s permissions and try again.');
    return respond(payload);
  }
}

export const nightPanelAction = customId => typeof customId === 'string' && customId.startsWith(PREFIX) ?
  customId.slice(PREFIX.length) || null : null;
