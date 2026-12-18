import { randomUUID } from 'node:crypto';
import { ActionRowBuilder, ButtonBuilder, ButtonStyle, PermissionFlagsBits } from 'discord.js';
import { quickCard } from '../games/quickGameCards.js';
import { nightEmbed, nightGameChoices, createQuickGamePicker, QUICK_GAME_ANSWER_SECONDS } from '../games/nightGames.js';
import { canHostNight, canPingNight, createQuickGameConfig, discordTime } from '../services/quickGameConfig.js';
import { createChampionService, championSummary, canAwardChampion } from '../services/gameNightChampion.js';
import { createQuickGameFreshQuestions } from '../services/quickGameFreshQuestions.js';
import { clearQuickGamePanels, openQuickGamePanel } from './gameNightPanel.js';
import { clearQuickGamePlayMenu } from './quickGamePlayMenu.js';

const COMMAND = /^\.quickgame(?:\s+(.+))?$/i;
const ANSWER_TIME_MS = QUICK_GAME_ANSWER_SECONDS * 1000;
const NEXT_ROUND_MS = 12_000;
const FLASH_MS = 5_000;
const COUNTDOWN_MS = 60_000;
const COUNTDOWN_REFRESH_MS = 5_000;
const PRACTICE_COOLDOWN_MS = 2 * 60_000;
// Five rounds plus the countdown fit within this lease, with room for I/O.
// It prevents overlap during deployment; orphaned games are never resumed.
const LEASE_MS = 5 * 60_000;
const BUTTON_PREFIX = 'takina_night_';
const NO_PINGS = { parse: [] };
const gameTitle = type => nightGameChoices.find(game => game.id === type)?.title ?? 'Random mix';

// Rank before clipping the display so the winner always appears first, even in a large tie.
function rankedScores(session) {
  return [...session.scores].sort(([a, pointsA], [b, pointsB]) => {
    if (pointsA !== pointsB) return pointsB - pointsA;
    const left = session.speeds.get(a);
    const right = session.speeds.get(b);
    return left.elapsed - right.elapsed || left.entries - right.entries || left.first - right.first;
  });
}

function publicSource(value) {
  if (typeof value !== 'string' || value.length > 500) return '';
  try {
    const url = new URL(value);
    if (url.origin !== 'https://en.wikipedia.org' || !url.pathname.startsWith('/wiki/') || url.username || url.password) return '';
    return `\n[Source: Wikipedia contributors](<${url.href}>) · [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/)`;
  } catch { return ''; }
}

export function isGameNightButton(customId) {
  return typeof customId === 'string' && customId.startsWith(BUTTON_PREFIX);
}

export class GameNight {
  constructor(client, { setTimer = setTimeout, clearTimer = clearTimeout, chooseRounds = createQuickGamePicker(), freshQuestions = createQuickGameFreshQuestions(),
    champion = createChampionService(), config = createQuickGameConfig(), now = Date.now } = {}) {
    this.client = client;
    this.setTimer = setTimer;
    this.clearTimer = clearTimer;
    this.sessions = new Map();
    this.last = new Map();
    this.launching = new Map();
    this.watchers = new Map();
    this.practiceUntil = new Map();
    this.chooseRounds = chooseRounds;
    this.champion = champion;
    this.freshQuestions = freshQuestions;
    this.config = config;
    this.now = now;
  }

  warmFreshQuestions() {
    // Question fetching can never delay a launch or consume a game timer.
    void Promise.resolve().then(() => this.freshQuestions.refill()).catch(() => {});
  }

  startChampionExpiry() { this.champion.start(this.client); }

  hasSession(guildId) { return this.sessions.has(guildId); }

  isChannelActive(guildId, channelId) {
    return this.sessions.get(guildId)?.channel.id === channelId;
  }

  state(guildId) {
    const session = this.sessions.get(guildId);
    if (!session) return this.last.get(guildId) ?? { state: 'Idle' };
    const { phase, channel, startsAt, gameType, index, rounds, finishing, practice } = session;
    const sessionId = session.token;
    return phase === 'Announced'
      ? { state: phase, sessionId, channelId: channel.id, startsAt, gameType }
      : { state: phase, sessionId, channelId: channel.id, gameType, round: index + 1, total: rounds.length, practice,
          scores: this.scoreboard(session, '\n'), finishing: Boolean(finishing) };
  }

  watchPanel(guildId, callback) {
    if (typeof callback !== 'function') {
      this.watchers.delete(guildId);
      return;
    }
    const watcher = { callback, tail: Promise.resolve() };
    this.watchers.set(guildId, watcher);
    return () => { if (this.watchers.get(guildId) === watcher) this.watchers.delete(guildId); };
  }

  notifyPanel(guildId) {
    const watcher = this.watchers.get(guildId);
    if (!watcher) return;
    watcher.tail = watcher.tail.then(() => {
      if (this.watchers.get(guildId) === watcher) return watcher.callback(this.state(guildId));
    }).catch(() => {});
  }

  async status(guild) {
    const current = this.state(guild.id);
    const status = quickCard('🎮 Quick Game status',
      current.state === 'Idle' ? 'There’s no Quick Game running.' :
        [current.channelId ? `Channel: <#${current.channelId}>` : '',
          current.startsAt ? `Starts ${discordTime(current.startsAt)}` : '',
          current.round ? `Round **${current.round}/${current.total}**` : ''].filter(Boolean).join('\n'));
    const awards = await Promise.resolve().then(() => this.champion.activeAwards?.(guild))
      .catch(() => null);
    status.addFields(
      { name: 'State', value: current.state, inline: true },
      ...(current.channelId ? [{ name: 'Mode', value: current.practice ? 'Just for fun · No roles' : 'Champion event', inline: true }] : []),
      ...(current.gameType ? [{ name: 'Game', value: gameTitle(current.gameType), inline: true }] : []),
      ...(current.scores ? [{ name: 'Scoreboard', value: current.scores }] : []),
      { name: '🏆 Current Champions', value: awards === null ? 'Couldn’t load the awards right now.' : championSummary(awards ?? []) },
    );
    return status;
  }

  async command(message) {
    const match = message.content.trim().match(COMMAND);
    if (!match || !message.guild) return false;
    const { guild, channel } = message;
    const action = match[1]?.trim().toLowerCase();
    const say = text => channel.send({ embeds: [quickCard('🎮 Quick Game', text)], allowedMentions: NO_PINGS });
    const react = async emoji => { try { await message.react?.(emoji); } catch { /* No public fallback in the game channel. */ } };
    let inGameChannel;
    try {
      if (action === 'start') {
        await say('Use `.qg` to open Quick Game.');
        return true;
      }
      const cfg = await this.config.settings(guild.id);
      inGameChannel = channel.id === cfg.channelId || this.isChannelActive(guild.id, channel.id);
      if (!action) {
        if (inGameChannel && (cfg.adminChannelId !== channel.id || !message.member?.permissions?.has(PermissionFlagsBits.ManageGuild))) await react('🎮');
        else await openQuickGamePanel(message, this.client);
      } else if (action === 'status') {
        await channel.send({ embeds: [await this.status(guild)], allowedMentions: NO_PINGS });
      } else if (action === 'reward') {
        if (!message.member?.permissions?.has(PermissionFlagsBits.ManageGuild)) {
          if (inGameChannel) await react('⛔');
          else await say('You need Manage Server to announce a Champion event.');
        } else {
          const error = await this.announce(guild);
          if (inGameChannel) {
            await react(error ? '⚠️' : '✅');
            if (error) await this.reportIssue(guild, error, channel.id);
          } else {
            await say(error || `Champion event announced in <#${this.state(guild.id).channelId}>. It starts after the 60-second countdown.`);
          }
        }
      } else if (inGameChannel) await react('🎮');
      else await say('Use `.qg` to play or `.quickgame status` to check scores. Admins can use `.quickgame reward` to announce a Champion event.');
    } catch {
      if (inGameChannel !== false) {
        await react('⚠️');
        if (action === 'reward' && message.member?.permissions?.has(PermissionFlagsBits.ManageGuild)) {
          await this.reportIssue(guild, 'I couldn’t open Quick Game. Check the channel configuration and Takina’s permissions.', channel.id);
        }
      } else {
        await say('I couldn’t open Quick Game. Check the channel configuration and Takina’s permissions.').catch(() => {});
      }
    }
    return true;
  }

  async reportIssue(guild, reason, gameChannelId) {
    console.warn('[QuickGame]', reason);
    try {
      const cfg = await this.config.settings(guild.id);
      if (!cfg.adminChannelId || cfg.adminChannelId === cfg.channelId || cfg.adminChannelId === gameChannelId) return;
      const admin = await this.getChannel(guild, cfg.adminChannelId);
      if (!canHostNight(guild, admin)) return;
      await admin.send({ embeds: [quickCard('Quick Game notice', reason)], allowedMentions: NO_PINGS });
    } catch { /* The console already has a non-sensitive diagnostic. */ }
  }

  async getChannel(guild, channelId) {
    if (!channelId) return null;
    if (guild.channels.fetch) return guild.channels.fetch(channelId, { force: true }).catch(() => null);
    return guild.channels.cache.get(channelId);
  }

  async getRole(guild, roleId) {
    if (!roleId) return null;
    if (guild.roles.fetch) return guild.roles.fetch(roleId, { force: true }).catch(() => null);
    return guild.roles.cache.get(roleId);
  }

  async plan(guild, ping, { practice = false, originChannelId } = {}) {
    const cfg = await this.config.settings(guild.id);
    if (practice && (!cfg.channelId || originChannelId !== cfg.channelId)) {
      return { error: cfg.channelId
        ? 'Play casual Quick Game in <#' + cfg.channelId + '> with `.qg`.'
        : 'Casual Quick Game isn’t available here yet.' };
    }
    const channel = await this.getChannel(guild, cfg.channelId);
    if (!canHostNight(guild, channel)) return { error: practice ? 'Casual Quick Game isn’t available in this channel right now.' :
      'Choose a valid game channel where Takina can view, send messages, and embed links.' };
    const role = ping && cfg.pingRoleId ? await this.getRole(guild, cfg.pingRoleId) : null;
    if (ping && cfg.pingRoleId && !canPingNight(guild, role, channel)) {
      return { error: 'Takina cannot ping the selected role here. Pick another announcement role or clear it.' };
    }
    const reward = practice ? {} : await this.champion.settings(guild.id);
    if (reward.roleId && !canAwardChampion(guild, await this.getRole(guild, reward.roleId))) {
      return { error: 'I can’t verify the Champion role. Check its permissions and position, select another role, or turn off new awards.' };
    }
    return { channel, role, reward, gameType: practice ? 'random' : cfg.gameType || 'random' };
  }

  announcement(plan, startsAt, preview = false) {
    const { gameType, reward } = plan;
    const seconds = Math.max(0, Math.ceil((startsAt - this.now()) / 1000));
    const card = quickCard(preview ? '🔎 Quick Game announcement preview' : '🎮 Quick Game is starting',
      'Pick one answer per round. If scores are tied, the faster player wins.')
      .addFields(
        { name: 'Game', value: gameTitle(gameType), inline: true },
        { name: 'Reward', value: reward?.roleId ? `<@&${reward.roleId}>${reward.durationText ? ` for ${reward.durationText}` : ''}` : 'No role reward', inline: true },
        { name: 'Countdown', value: preview ? '60 seconds' : `**${seconds}s left** · Starts ${discordTime(startsAt)}`, inline: true },
      );
    card.setFooter({ text: preview ? 'Only a preview • No announcement or ping sent' : 'Starts automatically' });
    return card;
  }

  async preview(guild) {
    const plan = await this.plan(guild, true);
    return plan.error ? quickCard('Quick Game setup needed', plan.error) : this.announcement(plan, this.now() + COUNTDOWN_MS, true);
  }

  announce(guild) { return this.launch(guild, true); }

  startNow(guild) { return this.launch(guild, false); }

  startCasual(guild, channelId) { return this.launch(guild, false, { practice: true, originChannelId: channelId }); }

  async launch(guild, countdown, { practice = false, originChannelId } = {}) {
    const guildId = guild.id;
    if (this.launching.has(guildId)) return 'Quick Game is processing another action. Try again in a moment.';
    const token = randomUUID();
    this.launching.set(guildId, token);
    let session;
    try {
      const running = this.sessions.get(guildId);
      if (running) {
        if (!practice && !countdown && running.phase === 'Announced') return await this.activate(running);
        return 'A Quick Game is already announced or active in this server.';
      }
      const plan = await this.plan(guild, countdown, { practice, originChannelId });
      if (this.launching.get(guildId) !== token) return 'This Quick Game was cancelled.';
      if (plan.error) return plan.error;
      const { channel, role, gameType } = plan;
      if (practice && (this.practiceUntil.get(guildId) ?? 0) > this.now()) {
        return `Another casual game can start ${discordTime(this.practiceUntil.get(guildId))}.`;
      }
      const rounds = this.chooseRounds(Math.random, gameType, guildId);
      if (!rounds?.length) return 'No rounds are available for that game type.';
      const leaseEndsAt = this.now() + LEASE_MS;
      if (!await this.config.claim(guildId, token, leaseEndsAt)) {
        return practice ? 'Quick Game isn’t ready just yet. Try again in a moment.' :
          'Another Quick Game was just launched, or this bot recently restarted during one. Try again in a few minutes.';
      }
      if (this.launching.get(guildId) !== token || this.now() >= leaseEndsAt) {
        await this.release(guildId, token);
        return 'This Quick Game was cancelled.';
      }
      if (this.client.scheduler?.isChannelBusy(guildId, channel.id)) {
        await this.release(guildId, token);
        return 'A regular Takina game is still running here. Wait for it to finish before starting Quick Game.';
      }
      session = {
        guildId, guild, channel, gameType, rounds, token, leaseEndsAt, practice, index: 0,
        phase: countdown ? 'Announced' : 'Active', scores: new Map(), speeds: new Map(),
        round: null, timer: null,
      };
      this.sessions.set(guildId, session);
      if (!practice && rounds.some(round => round.id === 'riddle')) this.warmFreshQuestions();
      if (!countdown) {
        this.notifyPanel(guildId);
        return await this.openRound(session);
      }

      session.startsAt = this.now() + COUNTDOWN_MS;
      session.announcement = await channel.send({
        embeds: [this.announcement(plan, session.startsAt)], ...this.sendKey(session, 'a'),
        ...(role ? { content: `<@&${role.id}>`, allowedMentions: { parse: [], roles: [role.id] } } : { allowedMentions: NO_PINGS }),
      });
      if (this.sessions.get(guildId) !== session) return 'This Quick Game was cancelled.';
      session.timer = this.setTimer(() => this.activate(session).catch(() =>
        this.cancelSession(session, 'I couldn’t start the announced game.')), Math.max(0, session.startsAt - this.now()));
      this.refreshCountdown(session, plan);
      this.notifyPanel(guildId);
      return null;
    } catch {
      if (session && this.sessions.get(guildId) === session) {
        if (session.announcement) await this.cancelSession(session, 'The countdown could not be started.');
        else await this.terminate(session, 'Cancelled');
      }
      return practice ? 'Couldn’t start this game. Try again in a moment.' :
        'I couldn’t start Quick Game. Check the configuration and my channel permissions.';
    } finally {
      if (this.launching.get(guildId) === token) this.launching.delete(guildId);
    }
  }

  async activate(session) {
    if (this.sessions.get(session.guildId) !== session || session.phase !== 'Announced') return 'That countdown has ended.';
    this.clearTimer(session.timer);
    session.timer = null;
    if (this.now() >= session.leaseEndsAt) {
      await this.cancelSession(session, 'The countdown expired.');
      return 'This countdown expired.';
    }
    // Set phase before awaiting any network requests so a click and timer cannot both start it.
    session.phase = 'Active';
    this.clearCountdownRefresh(session);
    session.startsAt = null;
    this.notifyPanel(session.guildId);
    const channel = await this.getChannel(session.guild, session.channel.id);
    if (this.sessions.get(session.guildId) !== session) return 'That Quick Game was cancelled.';
    if (!canHostNight(session.guild, channel)) {
      await this.cancelSession(session, 'Takina lost access to the game channel.');
      return 'I can no longer post in the game channel.';
    }
    if (this.now() >= session.leaseEndsAt || this.client.scheduler?.isChannelBusy(session.guildId, channel.id)) {
      await this.cancelSession(session, 'The event expired or a regular game is already running in this channel.');
      return 'This Quick Game cannot start in that channel right now.';
    }
    session.channel = channel;
    // Keep the card edits ordered, but never gate the first question on a slow edit.
    void this.editAnnouncement(session, '🎮 Quick Game started', 'The rounds have begun.');
    return this.openRound(session);
  }

  sendKey(session, phase) {
    return { nonce: phase + session.token.replaceAll('-', '').slice(0, 24), enforceNonce: true };
  }

  clearCountdownRefresh(session) {
    if (session.countdownRefresh != null) this.clearTimer(session.countdownRefresh);
    session.countdownRefresh = null;
  }

  refreshCountdown(session, plan) {
    const pending = () => this.sessions.get(session.guildId) === session &&
      session.phase === 'Announced' && session.startsAt > this.now();
    if (!session.announcement?.edit || session.announcementGone || !pending() ||
        session.startsAt - this.now() <= COUNTDOWN_REFRESH_MS) return;
    session.countdownRefresh = this.setTimer(async () => {
      session.countdownRefresh = null;
      if (!pending()) return;
      // The final started/cancelled card always overwrites any in-flight tick.
      await this.queueAnnouncementEdit(session, () =>
        pending() ? this.announcement(plan, session.startsAt) : null);
      // A transient failure should only skip this tick, not freeze the countdown.
      this.refreshCountdown(session, plan);
    }, COUNTDOWN_REFRESH_MS);
  }

  queueAnnouncementEdit(session, buildCard) {
    if (!session.announcement?.edit || session.announcementGone) return Promise.resolve();
    const edit = async () => {
      if (session.announcementGone) return;
      const card = buildCard();
      if (card) await session.announcement.edit({ embeds: [card], allowedMentions: NO_PINGS });
    };
    const queued = (session.announcementEdits ? session.announcementEdits.then(edit) : edit())
      .catch(error => {
        if ([10003, 10008, 50001, 50013].includes(error?.code)) session.announcementGone = true;
      }).finally(() => {
        if (session.announcementEdits === queued) session.announcementEdits = null;
      });
    session.announcementEdits = queued;
    return queued;
  }

  editAnnouncement(session, title, description) {
    return this.queueAnnouncementEdit(session, () => quickCard(title, description));
  }

  async release(guildId, token) {
    if (!token) return;
    try {
      await this.config.release(guildId, token);
    } catch {
      console.warn('[QuickGame] Could not release a launch lock; it will expire.');
    }
  }

  async terminate(session, phase) {
    if (this.sessions.get(session.guildId) !== session) return false;
    this.clearTimer(session.timer);
    this.clearCountdownRefresh(session);
    this.sessions.delete(session.guildId);
    this.last.set(session.guildId, {
      state: phase, channelId: session.channel.id, gameType: session.gameType, practice: session.practice,
      scores: this.scoreboard(session, '\n'),
    });
    this.notifyPanel(session.guildId);
    await this.release(session.guildId, session.token);
    return true;
  }

  async cancelSession(session, diagnostic) {
    const pending = session.phase === 'Announced';
    if (!await this.terminate(session, 'Cancelled')) return;
    await this.disableButtons(session.round);
    const caption = pending || !session.openedAny
      ? 'This Quick Game won’t start. Stay tuned for the next one.'
      : 'This Quick Game ended early. No winner was declared.';
    await this.editAnnouncement(session, 'Quick Game cancelled', caption);
    if (!pending && session.openedAny) {
      await session.channel.send({ embeds: [quickCard('Quick Game cancelled', caption)], allowedMentions: NO_PINGS }).catch(() => {});
    }
    if (diagnostic) await this.reportIssue(session.guild, diagnostic, session.channel.id);
  }

  async cancel(guild) {
    if (this.launching.has(guild.id)) return 'A launch is in progress. Try again in a moment.';
    const session = this.sessions.get(guild.id);
    if (!session) return 'No Quick Game is announced or active.';
    if (session.finishing) return 'This game is already finalizing the result.';
    await this.cancelSession(session);
    return null;
  }

  async openRound(session) {
    if (this.sessions.get(session.guildId) !== session) return 'This Quick Game is no longer running.';
    if (this.now() >= session.leaseEndsAt) {
      await this.cancelSession(session, 'This Quick Game ran out of time.');
      return 'This Quick Game ran out of time.';
    }
    const local = session.rounds[session.index];
    let game = local;
    if (!session.practice && local.id === 'riddle') {
      try { game = this.freshQuestions.take() ?? local; }
      catch { /* Keep the local puzzle. */ }
    }
    try {
      const state = game.reveal ? 'reveal' : 'open';
      const buttons = (game.choices ?? []).map((choice, index) =>
        new ButtonBuilder().setCustomId(BUTTON_PREFIX + index).setLabel(choice).setStyle(ButtonStyle.Secondary));
      const perRow = game.buttonsPerRow ?? 4;
      const components = [];
      for (let i = 0; i < buttons.length; i += perRow) {
        components.push(new ActionRowBuilder().addComponents(buttons.slice(i, i + perRow)));
      }
      const roundCard = phase => nightEmbed(game, phase).setAuthor({
        name: `Quick Game · Round ${session.index + 1}/${session.rounds.length}`,
      }).setFooter({ text: session.practice ? 'Just for fun · One answer per player · No roles' : 'One answer per player · Results at timeout · Speed breaks ties' });
      const msg = await session.channel.send({
        embeds: [roundCard(state)], components: game.reveal ? [] : components, allowedMentions: NO_PINGS,
      });
      const round = { game, msg, ready: false, guesses: new Map() };
      if (this.sessions.get(session.guildId) !== session) {
        await this.disableButtons(round);
        return 'This Quick Game was cancelled.';
      }
      session.openedAny = true;
      session.round = round;
      if (game.reveal) {
        session.timer = this.setTimer(async () => {
          if (this.sessions.get(session.guildId) !== session || session.round !== round) return;
          try {
            await msg.edit({ embeds: [roundCard('open')], components, allowedMentions: NO_PINGS });
          } catch {
            await this.cancelSession(session, 'I couldn’t open the answer buttons.');
            return;
          }
          if (this.sessions.get(session.guildId) !== session || session.round !== round) {
            // A delayed reveal edit may have restored the buttons after cancellation.
            await this.disableButtons(round);
            return;
          }
          this.openAnswers(session, round);
        }, FLASH_MS);
      } else {
        this.openAnswers(session, round);
      }
      this.notifyPanel(session.guildId);
      return null;
    } catch {
      if (this.sessions.get(session.guildId) === session) {
        await this.cancelSession(session, 'I couldn’t post a round. Check my Send Messages and Embed Links permissions.');
      }
      return session.practice ? 'Couldn’t open this round. Try again in a moment.' : 'I couldn’t post a round in the game channel.';
    }
  }

  openAnswers(session, round) {
    round.ready = true;
    round.openedAt = this.now();
    if (session.practice && session.index === 0) {
      this.practiceUntil.set(session.guildId, round.openedAt + PRACTICE_COOLDOWN_MS);
    }
    session.timer = this.setTimer(() => this.finishRound(session, round), ANSWER_TIME_MS);
  }

  async button(interaction) {
    const { guildId } = interaction;
    const session = this.sessions.get(guildId);
    const round = session?.round;
    const ack = () => interaction.deferUpdate().catch(() => {});
    const match = interaction.customId.match(/^takina_night_([0-3])$/);
    if (!match || !session || session.channel.id !== interaction.channelId ||
      !round || !round.game.choices || round.msg.id !== interaction.message?.id) {
      return ack();
    }
    if (!round.ready || !interaction.user?.id || interaction.user.bot) return ack();
    const elapsed = this.now() - round.openedAt;
    if (elapsed >= ANSWER_TIME_MS || this.now() >= session.leaseEndsAt) return ack();
    const userId = interaction.user.id;
    if (round.guesses.has(userId)) return ack();
    // Record before awaiting Discord so overlapping clicks cannot change the first answer.
    round.guesses.set(userId, { choice: Number(match[1]), elapsed: Math.max(0, elapsed), order: round.guesses.size });
    return ack();
  }

  async finishRound(session, round) {
    if (this.sessions.get(session.guildId) !== session || session.round !== round) return;
    if (this.now() >= session.leaseEndsAt) return this.cancelSession(session, 'This Quick Game ran out of time.');
    this.clearTimer(session.timer);
    session.timer = null;
    session.round = null;
    const last = session.index + 1 === session.rounds.length;
    if (last) session.finishing = true;
    let correctCount = 0;
    for (const [id, { choice, elapsed, order }] of round.guesses) {
      if (choice === round.game.correctIndex) {
        session.scores.set(id, (session.scores.get(id) ?? 0) + 1);
        const speed = session.speeds.get(id) ?? { elapsed: 0, entries: 0, first: session.index * 100000 + order };
        speed.elapsed += elapsed;
        speed.entries += order;
        session.speeds.set(id, speed);
        correctCount++;
      }
    }
    await this.disableButtons(round);
    if (this.sessions.get(session.guildId) !== session) return;
    if (this.now() >= session.leaseEndsAt) return this.cancelSession(session, 'This Quick Game ran out of time.');
    const incorrectCount = round.guesses.size - correctCount;
    const source = publicSource(round.game.sourceUrl);
    const embed = quickCard(round.game.title,
      `**${correctCount} correct · ${incorrectCount} incorrect**\nAnswer: **${round.game.solution}**${source}`);
    if (last) {
      const standings = rankedScores(session);
      const winner = standings[0]?.[0];
      const tied = standings.length > 1 && standings[0][1] === standings[1][1];
      let award = winner && !session.practice ? await this.champion.award(session.guild, [winner])
        .catch(() => 'I could not verify the Champion award.')
        : 'No role awarded this session.';
      if (/check the role|could not verify|may not have completed/i.test(award)) {
        void this.reportIssue(session.guild, award, session.channel.id);
        award = 'The Champion role couldn’t be confirmed.';
      }
      if (this.sessions.get(session.guildId) !== session) return;
      const results = quickCard('📊 Quick Game results').addFields(
        { name: 'Final scoreboard', value: this.scoreboard(session, '\n', standings) },
        { name: `Final round: ${round.game.title}`, value: embed.data.description },
      );
      const champion = quickCard(session.practice ? '🏆 Casual Quick Game winner' : '🏆 Quick Game Champion', winner
        ? `Congratulations, <@${winner}>! ${session.practice ? 'You won the casual game.' : 'You’re the Quick Game Champion.'}${tied ? ' Fastest correct answers broke the tie.' : ''}`
        : 'No winner this session.');
      if (session.practice) champion.setFooter({ text: 'Just for fun · No role rewards or pings' });
      else champion.addFields({ name: 'Champion reward', value: award || 'No role awarded this session.' });
      try {
        await session.channel.send({ embeds: [results], allowedMentions: NO_PINGS, ...this.sendKey(session, 'r') });
        if (this.sessions.get(session.guildId) !== session) return;
        await session.channel.send({
          embeds: [champion], ...this.sendKey(session, 'w'),
          ...(winner && !session.practice ? { content: `<@${winner}>`, allowedMentions: { parse: [], users: [winner] } } : { allowedMentions: NO_PINGS }),
        });
      } catch {
        // A channel that cannot accept the results should not receive a winner ping.
        void this.reportIssue(session.guild, 'Takina couldn’t post the final Quick Game cards.', session.channel.id);
      }
    } else {
      await session.channel.send({
        embeds: [embed.setAuthor({ name: `Quick Game · Round ${session.index + 1} results` })
          .addFields({ name: 'Scoreboard', value: this.scoreboard(session, '\n') })
          .setFooter({ text: `Next round in ${NEXT_ROUND_MS / 1000} seconds` })], allowedMentions: NO_PINGS,
      }).catch(() => {
        void this.reportIssue(session.guild, 'Takina couldn’t post a round result.', session.channel.id);
      });
    }
    if (this.sessions.get(session.guildId) !== session) return;
    if (last) {
      await this.terminate(session, 'Completed');
    } else {
      this.notifyPanel(session.guildId);
      session.timer = this.setTimer(() => {
        session.index++;
        return this.openRound(session);
      }, NEXT_ROUND_MS);
    }
  }

  scoreboard(session, separator = ' · ', scores = rankedScores(session)) {
    return scores.length ? scores.slice(0, 20).map(([id, points]) => `<@${id}>: ${points}`).join(separator) + (scores.length > 20 ? `${separator}+${scores.length - 20} more` : '') : 'No points yet.';
  }

  async disableButtons(round) {
    if (round?.game.choices) await round.msg.edit({ components: [] }).catch(() => {});
  }

  clear(guildId) {
    const session = this.sessions.get(guildId);
    clearQuickGamePanels(this.client, guildId);
    clearQuickGamePlayMenu(this.client, guildId);
    this.launching.delete(guildId);
    this.watchers.delete(guildId);
    this.practiceUntil.delete(guildId);
    this.last.delete(guildId);
    if (!session) return;
    this.clearTimer(session.timer);
    this.clearCountdownRefresh(session);
    this.sessions.delete(guildId);
    void this.release(guildId, session.token);
  }
}
