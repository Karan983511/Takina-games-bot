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
const PANEL_WAIT = 'Open a fresh panel with `.quickgame` in the admin channel.';
const PAGE_SIZE = 8;
const BOOTSTRAP_MS = 15 * 60_000;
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
  if (!state) byGuild.set(id, state = { queue: Promise.resolve(), panel: null, bootstrap: null });
  return state;
}

function serial(state, work) {
  const next = state.queue.catch(() => {}).then(work);
  state.queue = next;
  return next;
}

function setupPayload() {
  return message(quickCard(PANEL_TITLE, 'Choose an admin text channel Takina can view and post embeds in. Then run `.quickgame` there to open the live controls.'),
    [channelPicker('bootstrapAdmin', 'Choose the admin channel')]);
}

function mainView(cfg, reward, progress, note, gameChannelUsable) {
  const status = progress.state;
  const live = progress.finishing ? ' · posting results' : status === 'Announced' && progress.startsAt ? ` · starts ${discordTime(progress.startsAt)}` :
    status === 'Active' && progress.round ? ` · round ${progress.round}/${progress.total}` : '';
  const missing = !gameChannelUsable || !cfg.adminChannelId;
  const embed = quickCard(PANEL_TITLE, note || (!gameChannelUsable && !busy(status)
    ? 'Choose a main text channel Takina can view, post in, and send embeds to.'
    : 'Preview before posting, or start without an announcement.'))
    .addFields(
      { name: 'State', value: `**${status}**${live}`, inline: true },
      { name: 'Game type', value: gameLabel((busy(status) ? progress.gameType : null) ?? cfg.gameType), inline: true },
      { name: 'Game channel', value: channelText((busy(status) ? progress.channelId : null) ?? cfg.channelId), inline: true },
      { name: 'Announcement role', value: roleText(cfg.pingRoleId), inline: true },
      { name: 'Champion reward', value: busy(status) && progress.practice ? 'Casual game · No role reward' : reward.roleId ? `${roleText(reward.roleId)} · ${reward.durationText ?? '7d'}` : 'None', inline: true },
      { name: 'Admin channel', value: channelText(cfg.adminChannelId), inline: true },
    );
  if (progress.scores) embed.addFields({ name: 'Scoreboard', value: String(progress.scores).slice(0, 1024) });
  return message(embed, [
    row(button('preview', 'Preview announcement', ButtonStyle.Secondary, missing || busy(status)),
      button('announce', 'Announce · 60s', ButtonStyle.Primary, missing || busy(status)),
      button('start', status === 'Announced' ? 'Skip countdown' : 'Start now', ButtonStyle.Success, status === 'Active' || missing),
      button('cancel', 'Cancel game', ButtonStyle.Danger, !busy(status) || Boolean(progress.finishing))),
    row(button('config', 'Game settings'), button('reward', 'Reward settings'),
      button('championList', 'Manage Champions'), button('refresh', 'Status / refresh')),
  ]);
}

function settingsView(cfg, reward, progress, note) {
  const embed = quickCard('⚙️ Quick Game settings', note || 'Changes apply to the next game. Announcements are always started manually.')
    .addFields(
      { name: 'Game type', value: gameLabel(cfg.gameType), inline: true },
      { name: 'Game channel', value: channelText(cfg.channelId), inline: true },
      { name: 'Admin channel', value: channelText(cfg.adminChannelId), inline: true },
      { name: 'Announcement role', value: roleText(cfg.pingRoleId), inline: true },
    );
  const controls = [row(button('home', 'Back'), button('clearPing', 'Clear ping role', ButtonStyle.Secondary, busy(progress.state) || !cfg.pingRoleId))];
  if (!busy(progress.state)) {
    const types = nightGameChoices;
    controls.unshift(
      row(new StringSelectMenuBuilder().setCustomId(PREFIX + 'gameType').setPlaceholder('Choose a game type')
        .addOptions(types.map(type => ({ value: type.id, label: type.title, default: type.id === (cfg.gameType ?? 'random') })))),
      channelPicker('gameChannel', 'Choose the main game channel'),
      channelPicker('adminChannel', 'Choose the admin channel'),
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

async function render(game, guild, panel) {
  const [cfg, reward] = await Promise.all([game.config.settings(guild.id), game.champion.settings(guild.id)]);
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

function discard(game, guild, state, reason) {
  const old = state.panel;
  state.panel = null;
  game.watchPanel?.(guild.id, null);
  return old?.message.edit(notePayload(reason)).catch(() => {});
}

async function refresh(game, guild, state, panel) {
  if (state.panel !== panel) return;
  try {
    const payload = await render(game, guild, panel);
    if (state.panel === panel) await panel.message.edit(payload);
  } catch (error) {
    if ([10003, 10008, 50001, 50013].includes(error?.code) && state.panel === panel) {
      state.panel = null;
      game.watchPanel?.(guild.id, null);
    }
    throw error;
  }
}

// Persistent bot-authored message: editing it doesn't depend on the 15-minute interaction token.
export async function openQuickGamePanel(msg, client) {
  const guild = msg.guild;
  const game = client.gameNight;
  const say = text => msg.channel.send(notePayload(text)).catch(() => {});
  if (!guild || !msg.member?.permissions?.has(PermissionFlagsBits.ManageGuild)) return say('You need Manage Server to open Quick Game controls.');
  const state = stateFor(client, guild.id);
  return serial(state, async () => {
    const cfg = await game.config.settings(guild.id);
    if (!canHostNight(guild, guild.channels.cache.get(cfg.adminChannelId))) {
      return say('No usable Quick Game admin channel is configured. Open `.setup` → **Manage Quick Game** to set one.');
    }
    if (msg.channel.id !== cfg.adminChannelId) return say('Open `.quickgame` in ' + channelText(cfg.adminChannelId) + '.');
    if (!cfg.gameType || ['random', 'riddle'].includes(cfg.gameType)) game.warmFreshQuestions?.();
    if (state.panel?.channelId === msg.channel.id) {
      Object.assign(state.panel, { page: 'main', note: null });
      try { return await refresh(game, guild, state, state.panel); }
      catch { if (state.panel) throw new Error('Could not refresh the panel.'); }
    }
    if (state.panel) await discard(game, guild, state, 'These controls moved. ' + PANEL_WAIT);
    const panel = { page: 'main', note: null, channelId: msg.channel.id };
    panel.message = await msg.channel.send(await render(game, guild, panel));
    state.panel = panel;
    game.watchPanel?.(guild.id, () => {
      // Do not await this queue from the engine; actions can themselves change state.
      void serial(state, () => refresh(game, guild, state, panel)).catch(() => {});
    });
  }).catch(() => say('Could not open Quick Game controls. Check Takina’s channel permissions and try again.'));
}

function actionAllowed(page, action) {
  if (action === 'home') return page !== 'main';
  if (action === 'championList') return ['main', 'reward', 'confirm'].includes(page);
  if (page === 'main') return ['preview', 'announce', 'start', 'cancel', 'refresh', 'config', 'reward'].includes(action);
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
    if (action === 'open') {
      await interaction.deferReply();
      return await serial(state, async () => {
        const cfg = await game.config.settings(guild.id);
        if (canHostNight(guild, guild.channels.cache.get(cfg.adminChannelId))) {
          return interaction.editReply(notePayload('Open `.quickgame` in ' + channelText(cfg.adminChannelId) + '.'));
        }
        const original = state.bootstrap;
        state.bootstrap = null;
        await original?.message.edit(notePayload('A newer Quick Game setup panel replaced these controls.')).catch(() => {});
        const posted = await interaction.editReply(setupPayload());
        if (posted?.id) state.bootstrap = {
          message: posted, channelId: interaction.channelId, actorId: interaction.user.id,
          expiresAt: Date.now() + BOOTSTRAP_MS,
        };
      });
    }

    const authored = interaction.message?.author?.id === client.user?.id && !!client.user?.id;
    if (!authored || !interaction.message?.id) return respond(PANEL_WAIT);

    if (action === 'bootstrapAdmin') {
      const bootstrap = state.bootstrap;
      const matches = () => bootstrap && state.bootstrap === bootstrap &&
        bootstrap.message.id === interaction.message.id && bootstrap.channelId === interaction.channelId &&
        bootstrap.actorId === interaction.user.id && bootstrap.expiresAt > Date.now();
      if (!interaction.isChannelSelectMenu() || !matches()) {
        return respond('Only the admin who opened the current **Manage Quick Game** setup can use it. If it expired, open a fresh one from `.setup`.');
      }
      await interaction.deferUpdate();
      return await serial(state, async () => {
        if (!matches()) return respond('This setup panel expired or was replaced. Open a fresh one from `.setup`.');
        const cfg = await game.config.settings(guild.id);
        if (canHostNight(guild, guild.channels.cache.get(cfg.adminChannelId))) {
          state.bootstrap = null;
          return interaction.editReply(notePayload('The admin channel is already set to ' + channelText(cfg.adminChannelId) + '. Run `.quickgame` there.'));
        }
        const channelId = interaction.values[0];
        if (!canHostNight(guild, guild.channels.cache.get(channelId))) {
          const payload = setupPayload();
          payload.embeds[0].setDescription('Choose a server text channel where Takina can view, post messages, and send embeds.');
          return interaction.editReply(payload);
        }
        await game.config.save(guild.id, { adminChannelId: channelId });
        state.bootstrap = null;
        if (state.panel) await discard(game, guild, state, 'These controls moved. ' + PANEL_WAIT);
        return interaction.editReply(notePayload('Admin channel saved: ' + channelText(channelId) + '. Run `.quickgame` there.'));
      });
    }

    const panel = state.panel;
    if (!panel || panel.message.id !== interaction.message.id || panel.channelId !== interaction.channelId) return respond(PANEL_WAIT);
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
      if (state.panel !== panel || cfg.adminChannelId !== panel.channelId || !canHostNight(guild, guild.channels.cache.get(cfg.adminChannelId))) return respond(PANEL_WAIT);
      if (!actionAllowed(panel.page, action)) return respond('That control is no longer on this page. Try the current controls.');
      const done = (note = null) => { panel.note = note; return refresh(game, guild, state, panel); };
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
        return done(result);
      }
      if (['announce', 'start', 'cancel'].includes(action) && interaction.isButton()) {
        if (action === 'cancel' && progress.finishing) return done('Results are already being posted.');
        const method = { announce: 'announce', start: 'startNow', cancel: 'cancel' }[action];
        return done(await game[method](guild) ?? null);
      }
      if (busy(progress.state)) return done('End this Quick Game before changing its settings.');

      if (action === 'gameType' && interaction.isStringSelectMenu()) {
        const gameType = interaction.values[0];
        if (gameType !== 'random' && !nightGameChoices.some(item => item.id === gameType)) return done('Choose an available game type.');
        await game.config.save(guild.id, { gameType });
        return done('Game type saved.');
      }
      if (['gameChannel', 'adminChannel'].includes(action) && interaction.isChannelSelectMenu()) {
        const value = interaction.values[0];
        const channel = guild.channels.cache.get(value);
        if (!canHostNight(guild, channel)) return done('Choose a server text channel where Takina can view, post messages, and send embeds.');
        if (action === 'adminChannel') {
          if (value === cfg.adminChannelId) return done('Admin channel unchanged.');
          await game.config.save(guild.id, { adminChannelId: value });
          return discard(game, guild, state, 'Controls moved to ' + channelText(value) + '. Run `.quickgame` there.');
        }
        if (cfg.pingRoleId && !canPingNight(guild, guild.roles.cache.get(cfg.pingRoleId), channel)) {
          return done('Takina cannot mention the existing announcement role there. Clear the announcement role first or adjust the channel’s permissions.');
        }
        await game.config.save(guild.id, { channelId: value });
        return done('Main game channel saved.');
      }
      if (action === 'pingRole' && interaction.isRoleSelectMenu()) {
        const value = interaction.values[0];
        const role = guild.roles.cache.get(value);
        if (!role || role.managed || role.id === guild.id) return done('Choose a normal server role, not @everyone or a managed role.');
        if ((await game.champion.settings(guild.id)).roleId === value) return done('Choose a different role from the Champion reward.');
        if (!canPingNight(guild, role, guild.channels.cache.get(cfg.channelId))) {
          return done('Set the main channel first, then choose a role Takina can mention there.');
        }
        await game.config.save(guild.id, { pingRoleId: value });
        return done('Announcement role saved.');
      }
      if (action === 'clearPing' && interaction.isButton()) {
        await game.config.save(guild.id, { pingRoleId: null });
        return done('Announcements will not ping a role.');
      }
      if (action === 'championRole' && interaction.isRoleSelectMenu()) {
        if (cfg.pingRoleId === interaction.values[0]) return done('Choose a cosmetic role separate from the announcement role.');
        return done(await game.champion.configure(guild, await guild.members.fetch(interaction.user.id), interaction.values[0]));
      }
      if (action === 'clearChampion' && interaction.isButton()) {
        return done(await game.champion.configure(guild, await guild.members.fetch(interaction.user.id), 'off'));
      }
      if (action === 'saveDuration' && interaction.isModalSubmit()) {
        return done(await game.champion.setDuration(guild, await guild.members.fetch(interaction.user.id),
          interaction.fields.getTextInputValue('duration').trim()));
      }
      return respond('That Quick Game control is unavailable. Try the current controls.');
    });
  } catch {
    const payload = notePayload('Could not complete that action. Check Takina’s permissions and try again.');
    if (action === 'open' && interaction.deferred) return interaction.editReply(payload).catch(() => {});
    return respond(payload);
  }
}

export const nightPanelAction = customId => typeof customId === 'string' && customId.startsWith(PREFIX) ?
  customId.slice(PREFIX.length) || null : null;
