import { ActionRowBuilder, ButtonBuilder, ButtonStyle, ChannelType, MessageFlags } from 'discord.js';
import { isAdmin } from '../booster/utils/validators.js';
import { quickCard } from '../games/quickGameCards.js';
import { nightEmbed, pickNightRounds, QUICK_GAME_ANSWER_SECONDS } from '../games/nightGames.js';
import { createNightSchedule, discordTime } from '../services/gameNightSchedule.js';
import { createChampionService, championSummary } from '../services/gameNightChampion.js';

const COMMAND = /^\.quickgame(?:\s+(start|status|stop|role|duration)(?:\s+(.+))?)?$/i;
const ANSWER_TIME_MS = QUICK_GAME_ANSWER_SECONDS * 1000;
const NEXT_ROUND_MS = 12_000;
const FLASH_MS = 5_000;
const BUTTON_PREFIX = 'takina_night_';
const NO_PINGS = { parse: [] };

export function isGameNightButton(customId) {
  return typeof customId === 'string' && customId.startsWith(BUTTON_PREFIX);
}

export class GameNight {
  constructor(client, { setTimer = setTimeout, clearTimer = clearTimeout, chooseRounds = pickNightRounds, champion = createChampionService(), weekly = createNightSchedule(), now = Date.now } = {}) {
    this.client = client;
    this.setTimer = setTimer;
    this.clearTimer = clearTimer;
    this.sessions = new Map();
    this.chooseRounds = chooseRounds;
    this.champion = champion;
    this.weekly = weekly;
    this.now = now;
  }

  startChampionExpiry() {
    this.champion.start(this.client);
    this.weekly.start(this.client, this);
  }

  hasSession(guildId) {
    return this.sessions.has(guildId);
  }

  isChannelActive(guildId, channelId) {
    return this.sessions.get(guildId)?.channel.id === channelId || this.weekly.isPendingInChannel?.(guildId, channelId) === true;
  }

  async command(message) {
    const match = message.content.trim().match(COMMAND);
    if (!match || (match[2] && !['role', 'duration'].includes(match[1]?.toLowerCase()))) return false;
    const show = (embed) => message.channel.send({ embeds: [embed], allowedMentions: NO_PINGS }).catch(() => {});
    const say = (content, title = '🎮 Quick Game') => show(quickCard(title, content));
    const action = match[1]?.toLowerCase();
    const guildId = message.guild.id;
    const current = this.sessions.get(guildId);

    if (action === 'status') {
      const scheduled = await this.weekly.nextFor?.(guildId).catch(() => null);
      const next = scheduled ? `${discordTime(scheduled.startsAt)} · <#${scheduled.channelId}>` :
        'No automatic Quick Game is scheduled.';
      const live = !current ? 'No Quick Game is running.' :
        current.channel.id !== message.channel.id ? 'A Quick Game session is already running in another channel.' :
        `**Round ${current.index + 1}/${current.rounds.length}**\n${this.scoreboard(current, '\n')}`;
      const awards = await this.champion.activeAwards?.(message.guild).catch(() => null);
      const holders = awards === null ? 'Couldn’t load the awards right now.' : championSummary(awards ?? []);
      const status = quickCard('🎮 Quick Game status', live);
      status.addFields({ name: '📅 Next scheduled start', value: next }, { name: '🏆 Current Champions', value: holders });
      await show(status);
    } else if (action === 'role' || action === 'duration') {
      if (current) await say('End the current Quick Game before changing its reward role.');
      else {
        try {
          const method = action === 'role' ? 'configure' : 'setDuration';
          await say(await this.champion[method](message.guild, message.member, match[2]?.trim() ?? ''));
        }
        catch { await say('Could not save the Quick Game reward settings.'); }
      }
    } else if (!action) {
      await say('`.quickgame start` — Start three scored rounds here.\n`.quickgame status` — See scores, Champions, and the next start.\n`.quickgame stop` — End this session.\n\nStart and stop require Manage Server.', '📖 How to play Quick Game');
    } else if (!isAdmin(message.member)) {
      await say('You need Manage Server to start or stop Quick Game.');
    } else if (action === 'stop') {
      if (!current) await say('No Quick Game is running.');
      else if (current.channel.id !== message.channel.id) await say('Run `.quickgame stop` in the channel where it started.');
      else if (current.finishing) await say('This event is already posting its final result.');
      else {
        this.clear(guildId);
        await this.disableButtons(current.round);
        await say(`Quick Game stopped.\n${this.scoreboard(current)}`);
      }
    } else {
      const scheduled = await this.weekly.nextFor?.(guildId).catch(() => null);
      if (scheduled?.announced) {
        await say(`A Quick Game has already been announced and starts ${discordTime(scheduled.startsAt)}.`);
        return true;
      }
      const config = await this.weekly.settings(guildId).catch(() => ({}));
      const error = await this.startNight(message.guild, message.channel, { ...config, pingRoleId: null });
      if (error) await say(error);
    }
    return true;
  }

  async startNight(guild, channel, config = {}) {
    const guildId = guild.id;
    if (this.hasSession(guildId)) return 'A Quick Game session is already running. Use `.quickgame status` there.';
    if (channel.type !== ChannelType.GuildText) return 'Start Quick Game in a server text channel.';
    if (this.client.scheduler.isChannelBusy(guildId, channel.id)) {
      return 'A regular Takina game is still running here. Wait for it to finish, or use a different channel.';
    }
    const session = {
      guildId, guild, channel, rounds: this.chooseRounds(), index: 0, scores: new Map(), speeds: new Map(),
      config, round: null, timer: null,
    };
    this.sessions.set(guildId, session);
    await this.openRound(session);
    return null;
  }

  async openRound(session) {
    if (this.sessions.get(session.guildId) !== session) return;
    const game = session.rounds[session.index];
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
      }).setFooter({ text: '1 point per correct answer · Speed breaks ties' });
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
            await this.finishRound(session, round);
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
    } catch {
      if (this.sessions.get(session.guildId) === session) {
        this.clear(session.guildId);
        await session.channel.send({
          embeds: [quickCard('Quick Game stopped', 'I couldn’t post a round. Check my Send Messages and Embed Links permissions.')],
          allowedMentions: NO_PINGS,
        }).catch(() => {});
      }
    }
  }

  async button(interaction) {
    const session = this.sessions.get(interaction.guildId);
    const round = session?.round;
    const reply = (content) => interaction.reply({ embeds: [quickCard('🎮 Quick Game', content)], flags: MessageFlags.Ephemeral, allowedMentions: NO_PINGS }).catch(() => {});
    const match = interaction.customId.match(/^takina_night_([0-3])$/);
    if (!match || !session || session.channel.id !== interaction.channelId ||
      !round || !round.game.choices || round.msg.id !== interaction.message?.id) {
      return reply('That Quick Game round has ended.');
    }
    if (!round.ready) return reply('Wait until the answers open.');
    const elapsed = this.now() - round.openedAt;
    if (elapsed >= ANSWER_TIME_MS) return reply('That Quick Game round has ended.');
    const userId = interaction.user.id;
    if (round.guesses.has(userId)) return reply('You already answered this round.');
    round.guesses.set(userId, {
      choice: Number(match[1]), elapsed: Math.max(0, elapsed),
      order: round.guesses.size,
    });
    return reply('Answer locked in. Results appear when the timer ends.');
  }

  async finishRound(session, round) {
    if (this.sessions.get(session.guildId) !== session || session.round !== round) return;
    this.clearTimer(session.timer);
    session.timer = null;
    session.round = null;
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
    const embed = nightEmbed(round.game, 'done', correctCount);
    const last = session.index + 1 === session.rounds.length;
    const top = [...session.scores.values()].reduce((max, points) => Math.max(max, points), 0);
    const leaders = [...session.scores].filter(([, score]) => score === top).map(([id]) => id);
    const winners = leaders.sort((a, b) => {
      const left = session.speeds.get(a);
      const right = session.speeds.get(b);
      return left.elapsed - right.elapsed || left.entries - right.entries || left.first - right.first;
    }).slice(0, 1);
    if (last) {
      session.finishing = true;
      const winner = winners[0];
      const award = winner ? await this.champion.award(session.guild, winners)
        .catch(() => 'The score is final, but I could not verify the Champion award.')
        : 'No role awarded this session.';
      if (this.sessions.get(session.guildId) !== session) return;
      const results = quickCard('📊 Quick Game results').addFields(
        { name: 'Final scoreboard', value: this.scoreboard(session, '\n') },
        { name: `Final round: ${round.game.title}`, value: embed.data.description },
      );
      const champion = quickCard('🏆 Quick Game Champion', winner
        ? `Congratulations, <@${winner}>! You’re the Quick Game Champion.${leaders.length > 1 ? ' Fastest correct answers broke the tie.' : ''}`
        : 'No winner this session.')
        .addFields({ name: 'Champion reward', value: award || 'No role awarded this session.' });
      try {
        await session.channel.send({ embeds: [results], allowedMentions: NO_PINGS });
        if (this.sessions.get(session.guildId) !== session) return;
        await session.channel.send({
          embeds: [champion],
          ...(winner ? { content: `<@${winner}>`, allowedMentions: { parse: [], users: [winner] } } : { allowedMentions: NO_PINGS }),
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
    if (last) this.clear(session.guildId);
    else {
      session.index++;
      session.timer = this.setTimer(() => this.openRound(session), NEXT_ROUND_MS);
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
    if (!session) return;
    this.clearTimer(session.timer);
    this.sessions.delete(guildId);
  }
}
