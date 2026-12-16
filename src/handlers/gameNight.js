import { ActionRowBuilder, ButtonBuilder, ChannelType, MessageFlags } from 'discord.js';
import { isAdmin } from '../booster/utils/validators.js';
import { ALL_GAMES } from '../games/index.js';

const COMMAND = /^\.gamenight(?:\s+(start|status|stop))?$/i;
const ROUND_KEYS = ['math', 'wordBackwards', 'trivia'];
const ANSWER_TIME = 45;
const NEXT_ROUND_MS = 12_000;
const BUTTON_PREFIX = 'takina_night_';
const NO_PINGS = { parse: [] };

export function isGameNightButton(customId) {
  return typeof customId === 'string' && customId.startsWith(BUTTON_PREFIX);
}

export class GameNight {
  constructor(client, { setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
    this.client = client;
    this.setTimer = setTimer;
    this.clearTimer = clearTimer;
    this.sessions = new Map();
  }

  hasSession(guildId) {
    return this.sessions.has(guildId);
  }

  isChannelActive(guildId, channelId) {
    return this.sessions.get(guildId)?.channel.id === channelId;
  }

  async command(message) {
    const match = message.content.trim().match(COMMAND);
    if (!match) return false;
    const say = (content) => message.channel.send({ content, allowedMentions: NO_PINGS }).catch(() => {});
    const action = match[1]?.toLowerCase();
    const guildId = message.guild.id;
    const current = this.sessions.get(guildId);

    if (action === 'status') {
      await say(!current ? 'No Game Night is running.' :
        current.channel.id !== message.channel.id ? 'A Game Night is already running in another channel.' :
        `Game Night · Round ${current.index + 1}/${ROUND_KEYS.length}\n${this.scoreboard(current)}`);
    } else if (!action) {
      await say('Game Night: `.gamenight start` starts three scored rounds here. Use `.gamenight status` for the score or `.gamenight stop` to end early. Start and stop require Manage Server.');
    } else if (!isAdmin(message.member)) {
      await say('You need Manage Server to start or stop Game Night.');
    } else if (action === 'stop') {
      if (!current) await say('No Game Night is running.');
      else if (current.channel.id !== message.channel.id) await say('Run `.gamenight stop` in the channel where it started.');
      else {
        this.clear(guildId);
        await this.disableButtons(current.round);
        await say(`Game Night stopped.\n${this.scoreboard(current)}`);
      }
    } else if (current) {
      await say('A Game Night is already running. Use `.gamenight status` there.');
    } else if (message.channel.type !== ChannelType.GuildText) {
      await say('Start Game Night in a server text channel.');
    } else if (this.client.scheduler.isChannelBusy(guildId, message.channel.id)) {
      await say('A regular Takina game is still running here. Wait for it to finish, or use a different channel.');
    } else {
      const session = { guildId, channel: message.channel, index: 0, scores: new Map(), round: null, timer: null };
      this.sessions.set(guildId, session);
      void this.client.scheduler.questionFeeds?.refill('trivia');
      await this.openRound(session);
    }
    return true;
  }

  async openRound(session) {
    if (this.sessions.get(session.guildId) !== session) return;
    const key = ROUND_KEYS[session.index];
    const def = ALL_GAMES[key];
    try {
      const online = this.client.scheduler.questionFeeds?.take(key);
      const game = { ...def.build(online), timeoutSeconds: ANSWER_TIME };
      const embeds = [def.embed(game)];
      const components = key === 'trivia' ? def.rows(game).map(row =>
        new ActionRowBuilder().addComponents(row.components.map((button, index) =>
          new ButtonBuilder(button.toJSON()).setCustomId(BUTTON_PREFIX + index)
        ))
      ) : [];
      const copy = session.index === 0 ? '**Game Night is on!** One point per correct win.\n' : '';
      const msg = await session.channel.send({
        content: copy + `**Round ${session.index + 1}/${ROUND_KEYS.length}**`,
        embeds, components, allowedMentions: NO_PINGS,
      });
      if (this.sessions.get(session.guildId) !== session) {
        await this.disableButtons({ key, msg });
        return;
      }
      const round = { key, def, game, msg, guesses: new Map() };
      session.round = round;
      session.timer = this.setTimer(() => this.finishRound(session, round), ANSWER_TIME * 1000);
    } catch {
      if (this.sessions.get(session.guildId) === session) {
        this.clear(session.guildId);
        await session.channel.send({
          content: 'Game Night stopped because I couldn’t post a round. Check my Send Messages and Embed Links permissions.',
          allowedMentions: NO_PINGS,
        }).catch(() => {});
      }
    }
  }

  async answer(message) {
    const session = this.sessions.get(message.guild.id);
    const round = session?.round;
    if (!session || session.channel.id !== message.channel.id || !round || round.key === 'trivia') return false;
    if (round.def.validateGuess && !round.def.validateGuess(round.game, message)) return false;
    if (round.key === 'wordBackwards') {
      const guess = message.content.trim();
      if (!/^[a-z]+$/i.test(guess) || guess.length !== round.game.word.length) return false;
    }

    const userId = message.author.id;
    const count = round.guesses.get(userId) ?? 0;
    if (count >= round.def.maxAttempts) return true;
    round.guesses.set(userId, count + 1);
    if (round.def.check(round.game, message)) await this.finishRound(session, round, userId);
    return true;
  }

  async button(interaction) {
    const session = this.sessions.get(interaction.guildId);
    const round = session?.round;
    const reply = (content) => interaction.reply({ content, flags: MessageFlags.Ephemeral }).catch(() => {});
    const match = interaction.customId.match(/^takina_night_([0-3])$/);
    if (!match || !session || session.channel.id !== interaction.channelId ||
      !round || round.key !== 'trivia' || round.msg.id !== interaction.message?.id) {
      return reply('That Game Night round has ended.');
    }
    const userId = interaction.user.id;
    if (round.guesses.has(userId)) return reply('You already answered this round.');
    round.guesses.set(userId, 1);
    if (Number(match[1]) !== round.game.correctIndex) return reply('Not quite. You can try the next round.');
    // Claim the win before awaiting Discord, so simultaneous correct clicks cannot both score.
    const finished = this.finishRound(session, round, userId);
    await interaction.deferUpdate().catch(() => {});
    await finished;
  }

  async finishRound(session, round, winnerId) {
    if (this.sessions.get(session.guildId) !== session || session.round !== round) return;
    this.clearTimer(session.timer);
    session.timer = null;
    session.round = null;
    if (winnerId) session.scores.set(winnerId, (session.scores.get(winnerId) ?? 0) + 1);
    await this.disableButtons(round);
    if (this.sessions.get(session.guildId) !== session) return;
    const embed = winnerId ? round.def.win(`<@${winnerId}>`, round.game) : round.def.timeout(round.game);
    const last = session.index + 1 === ROUND_KEYS.length;
    const top = Math.max(0, ...session.scores.values());
    const leaders = [...session.scores].filter(([, score]) => score === top).map(([id]) => `<@${id}>`);
    const result = !leaders.length ? 'No winner tonight.' : leaders.length === 1 ? `Champion: ${leaders[0]}` : `Tied for first: ${leaders.join(', ')}`;
    await session.channel.send({
      content: last ? `**Game Night finished**\n${result}\n${this.scoreboard(session)}` :
        `Next round in ${NEXT_ROUND_MS / 1000} seconds.\n${this.scoreboard(session)}`,
      embeds: [embed], allowedMentions: NO_PINGS,
    }).catch(() => {});
    if (this.sessions.get(session.guildId) !== session) return;
    if (last) this.clear(session.guildId);
    else {
      session.index++;
      session.timer = this.setTimer(() => this.openRound(session), NEXT_ROUND_MS);
    }
  }

  scoreboard(session) {
    const scores = [...session.scores].sort((a, b) => b[1] - a[1]);
    return scores.length ? scores.map(([id, points]) => `<@${id}>: ${points}`).join(' · ') : 'No points yet.';
  }

  async disableButtons(round) {
    if (round?.key === 'trivia') await round.msg.edit({ components: [] }).catch(() => {});
  }

  clear(guildId) {
    const session = this.sessions.get(guildId);
    if (!session) return;
    this.clearTimer(session.timer);
    this.sessions.delete(guildId);
  }
}
