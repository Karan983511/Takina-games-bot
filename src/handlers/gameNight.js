import { randomUUID } from 'node:crypto';
import { ActionRowBuilder, ButtonBuilder, ButtonStyle, PermissionFlagsBits } from 'discord.js';
import { quickCard } from '../games/quickGameCards.js';
import { nightEmbed, nightGameChoices, createQuickGamePicker, QUICK_GAME_ANSWER_SECONDS } from '../games/nightGames.js';
import { canHostNight, canPingNight, createQuickGameConfig, discordTime } from '../services/quickGameConfig.js';
import { createChampionService, championSummary } from '../services/gameNightChampion.js';
import { createQuickGameFreshQuestions } from '../services/quickGameFreshQuestions.js';
import { openQuickGamePanel } from './gameNightPanel.js';

const COMMAND = /^\.quickgame(?:\s+(.+))?$/i;
const ANSWER_TIME_MS = QUICK_GAME_ANSWER_SECONDS * 1000;
const NEXT_ROUND_MS = 12_000;
const FLASH_MS = 5_000;
const COUNTDOWN_MS = 60_000;
const PRACTICE_COOLDOWN_MS = 2 * 60_000;
const REJECTION_COOLDOWN_MS = 15_000;
// Five rounds plus the countdown fit within this lease, with room for I/O.
// It prevents overlap during deployment; orphaned games are never resumed.
const LEASE_MS = 5 * 60_000;
const BUTTON_PREFIX = 'takina_night_';
const NO_PINGS = { parse: [] };
const gameTitle = type => nightGameChoices.find(game => game.id === type)?.title ?? 'Random mix';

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
    this.launching = new Set();
    this.watchers = new Map();
    this.rejectionAt = new Map();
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
    return phase === 'Announced'
      ? { state: phase, channelId: channel.id, startsAt, gameType }
      : { state: phase, channelId: channel.id, gameType, round: index + 1, total: rounds.length, practice,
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
    const action = match[1]?.trim().toLowerCase();
    const say = text => message.channel.send({ embeds: [quickCard('🎮 Quick Game', text)], allowedMentions: NO_PINGS });
    try {
      if (!action) await openQuickGamePanel(message, this.client);
      else if (action === 'status') {
        await message.channel.send({ embeds: [await this.status(message.guild)], allowedMentions: NO_PINGS });
      } else if (action === 'start') {
        const error = await this.launch(message.guild, false, { practice: true, originChannelId: message.channel.id });
        if (error) await say(error);
      } else if (action === 'reward') {
        if (!message.member?.permissions?.has(PermissionFlagsBits.ManageGuild)) {
          await say('You need Manage Server to start a Champion event. Use `.quickgame start` for a no-reward game.');
        } else {
          const error = await this.startNow(message.guild);
          if (error) await say(error);
          else await say('Champion event started in the configured game channel.');
        }
      } else {
        await say('Use `.quickgame start` in the game channel for a casual game, or `.quickgame status` to see the game. Admins can use `.quickgame reward` for a Champion event.');
      }
    } catch {
      await message.channel.send({ embeds: [quickCard('Quick Game unavailable',
        'I couldn’t open Quick Game. Check my channel permissions and try again.')], allowedMentions: NO_PINGS }).catch(() => {});
    }
    return true;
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
        ? 'Play casual Quick Game in <#' + cfg.channelId + '> with `.quickgame start`.'
        : 'An admin needs to configure a game channel before members can start Quick Game.' };
    }
    const channel = await this.getChannel(guild, cfg.channelId);
    if (!canHostNight(guild, channel)) return { error:
      'Choose a valid game channel where Takina can view, send messages, and embed links.' };
    const role = ping && cfg.pingRoleId ? await this.getRole(guild, cfg.pingRoleId) : null;
    if (ping && cfg.pingRoleId && !canPingNight(guild, role, channel)) {
      return { error: 'Takina cannot ping the selected role here. Pick another announcement role or clear it.' };
    }
    const reward = practice ? {} : await this.champion.settings(guild.id);
    return { channel, role, reward, gameType: practice ? 'random' : cfg.gameType || 'random' };
  }

  announcement(plan, startsAt, preview = false) {
    const { gameType, reward } = plan;
    const card = quickCard(preview ? '🔎 Quick Game announcement preview' : '🎮 Quick Game is starting',
      `Get ready in <#${plan.channel.id}>. Pick one answer per round; speed breaks ties.`)
      .addFields(
        { name: 'Game', value: gameTitle(gameType), inline: true },
        { name: 'Reward', value: reward?.roleId ? `<@&${reward.roleId}>${reward.durationText ? ` for ${reward.durationText}` : ''}` : 'No role reward', inline: true },
        { name: 'Starts', value: discordTime(startsAt), inline: true },
      );
    card.setFooter({ text: preview ? 'Only a preview • No announcement or ping sent' : 'A bot restart cancels this countdown.' });
    return card;
  }

  async preview(guild) {
    const plan = await this.plan(guild, true);
    return plan.error ? quickCard('Quick Game setup needed', plan.error) : this.announcement(plan, this.now() + COUNTDOWN_MS, true);
  }

  announce(guild) { return this.launch(guild, true); }

  startNow(guild) { return this.launch(guild, false); }

  async launch(guild, countdown, { practice = false, originChannelId } = {}) {
    const guildId = guild.id;
    if (this.launching.has(guildId)) return 'Quick Game is processing another action. Try again in a moment.';
    this.launching.add(guildId);
    let session;
    try {
      const running = this.sessions.get(guildId);
      if (running) {
        if (!practice && !countdown && running.phase === 'Announced') return await this.activate(running);
        return 'A Quick Game is already announced or active in this server.';
      }
      const plan = await this.plan(guild, countdown, { practice, originChannelId });
      if (plan.error) return plan.error;
      const { channel, role, gameType } = plan;
      if (practice && (this.practiceUntil.get(guildId) ?? 0) > this.now()) {
        return `Another casual game can start ${discordTime(this.practiceUntil.get(guildId))}.`;
      }
      const rounds = this.chooseRounds(Math.random, gameType, guildId);
      if (!rounds?.length) return 'No rounds are available for that game type.';
      const token = randomUUID();
      const leaseEndsAt = this.now() + LEASE_MS;
      if (!await this.config.claim(guildId, token, leaseEndsAt)) {
        return 'Another Quick Game was just launched, or this bot recently restarted during one. Try again in a few minutes.';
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
      if (practice) this.practiceUntil.set(guildId, this.now() + PRACTICE_COOLDOWN_MS);
      else if (rounds.some(round => round.id === 'riddle')) this.warmFreshQuestions();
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
      this.notifyPanel(guildId);
      return null;
    } catch {
      if (session && this.sessions.get(guildId) === session) await this.terminate(session, 'Cancelled');
      return 'I couldn’t start Quick Game. Check the configuration and my channel permissions.';
    } finally {
      this.launching.delete(guildId);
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
    await this.editAnnouncement(session, '🎮 Quick Game started', 'The rounds have begun.');
    if (this.sessions.get(session.guildId) !== session) return 'That Quick Game was cancelled.';
    return this.openRound(session);
  }

  sendKey(session, phase) {
    return { nonce: phase + session.token.replaceAll('-', '').slice(0, 24), enforceNonce: true };
  }

  async editAnnouncement(session, title, description) {
    if (!session.announcement?.edit) return;
    // Leave the original notification as history, but do not mention its role again.
    session.announcementEdits = (session.announcementEdits ?? Promise.resolve())
      .then(() => session.announcement.edit({ embeds: [quickCard(title, description)], allowedMentions: NO_PINGS }))
      .catch(() => {});
    await session.announcementEdits;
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
    this.sessions.delete(session.guildId);
    this.last.set(session.guildId, {
      state: phase, channelId: session.channel.id, gameType: session.gameType, practice: session.practice,
      scores: this.scoreboard(session, '\n'),
    });
    this.notifyPanel(session.guildId);
    await this.release(session.guildId, session.token);
    return true;
  }

  async cancelSession(session, reason) {
    const pending = session.phase === 'Announced';
    if (!await this.terminate(session, 'Cancelled')) return;
    await this.disableButtons(session.round);
    await this.editAnnouncement(session, 'Quick Game cancelled', reason);
    if (!pending) {
      await session.channel.send({ embeds: [quickCard('Quick Game cancelled', reason)], allowedMentions: NO_PINGS }).catch(() => {});
    }
  }

  async cancel(guild) {
    if (this.launching.has(guild.id)) return 'A launch is in progress. Try again in a moment.';
    const session = this.sessions.get(guild.id);
    if (!session) return 'No Quick Game is announced or active.';
    if (session.finishing) return 'This game is already finalizing the result.';
    await this.cancelSession(session, 'An administrator cancelled this game.');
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
      const round = { game, msg, ready: !game.reveal, openedAt: this.now(), guesses: new Map() };
      if (this.sessions.get(session.guildId) !== session) {
        await this.disableButtons(round);
        return;
      }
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
          if (this.sessions.get(session.guildId) !== session || session.round !== round) return;
          round.ready = true;
          round.openedAt = this.now();
          session.timer = this.setTimer(() => this.finishRound(session, round), ANSWER_TIME_MS);
        }, FLASH_MS);
      } else {
        session.timer = this.setTimer(() => this.finishRound(session, round), ANSWER_TIME_MS);
      }
      this.notifyPanel(session.guildId);
      return null;
    } catch {
      if (this.sessions.get(session.guildId) === session) {
        await this.cancelSession(session, 'I couldn’t post a round. Check my Send Messages and Embed Links permissions.');
      }
      return 'I couldn’t post a round in the game channel.';
    }
  }

  async button(interaction) {
    const { guildId } = interaction;
    const session = this.sessions.get(guildId);
    const round = session?.round;
    const ack = () => interaction.deferUpdate().catch(() => {});
    const reject = content => {
      const now = this.now();
      if (!guildId || (this.rejectionAt.get(guildId) ?? -Infinity) + REJECTION_COOLDOWN_MS > now) return ack();
      this.rejectionAt.set(guildId, now);
      return interaction.reply({
        embeds: [quickCard('🎮 Quick Game', content)], allowedMentions: NO_PINGS,
      }).catch(() => {});
    };
    const match = interaction.customId.match(/^takina_night_([0-3])$/);
    if (!match || !session || session.channel.id !== interaction.channelId ||
      !round || !round.game.choices || round.msg.id !== interaction.message?.id) {
      return reject('That Quick Game round has ended.');
    }
    if (!round.ready) return reject('Wait until the answers open.');
    const elapsed = this.now() - round.openedAt;
    if (elapsed >= ANSWER_TIME_MS || this.now() >= session.leaseEndsAt) return reject('That Quick Game round has ended.');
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
    const top = [...session.scores.values()].reduce((max, points) => Math.max(max, points), 0);
    const leaders = [...session.scores].filter(([, score]) => score === top).map(([id]) => id);
    const winners = leaders.sort((a, b) => {
      const left = session.speeds.get(a);
      const right = session.speeds.get(b);
      return left.elapsed - right.elapsed || left.entries - right.entries || left.first - right.first;
    }).slice(0, 1);
    if (last) {
      const winner = winners[0];
      const award = winner && !session.practice ? await this.champion.award(session.guild, winners)
        .catch(() => 'The score is final, but I could not verify the Champion award.')
        : 'No role awarded this session.';
      if (this.sessions.get(session.guildId) !== session) return;
      const results = quickCard('📊 Quick Game results').addFields(
        { name: 'Final scoreboard', value: this.scoreboard(session, '\n') },
        { name: `Final round: ${round.game.title}`, value: embed.data.description },
      );
      const champion = quickCard(session.practice ? '🏆 Casual Quick Game winner' : '🏆 Quick Game Champion', winner
        ? `Congratulations, <@${winner}>! ${session.practice ? 'You won the casual game.' : 'You’re the Quick Game Champion.'}${leaders.length > 1 ? ' Fastest correct answers broke the tie.' : ''}`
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
      }
    } else {
      await session.channel.send({
        embeds: [embed.setAuthor({ name: `Quick Game · Round ${session.index + 1} results` })
          .addFields({ name: 'Scoreboard', value: this.scoreboard(session, '\n') })
          .setFooter({ text: `Next round in ${NEXT_ROUND_MS / 1000} seconds` })], allowedMentions: NO_PINGS,
      }).catch(() => {});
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

  scoreboard(session, separator = ' · ') {
    const scores = [...session.scores].sort((a, b) => b[1] - a[1]);
    return scores.length ? scores.slice(0, 20).map(([id, points]) => `<@${id}>: ${points}`).join(separator) + (scores.length > 20 ? `${separator}+${scores.length - 20} more` : '') : 'No points yet.';
  }

  async disableButtons(round) {
    if (round?.game.choices) await round.msg.edit({ components: [] }).catch(() => {});
  }

  clear(guildId) {
    const session = this.sessions.get(guildId);
    this.watchers.delete(guildId);
    this.rejectionAt.delete(guildId);
    this.practiceUntil.delete(guildId);
    this.last.delete(guildId);
    if (!session) return;
    this.clearTimer(session.timer);
    this.sessions.delete(guildId);
    void this.release(guildId, session.token);
  }
}
