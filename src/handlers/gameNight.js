import { ActionRowBuilder, ButtonBuilder, ButtonStyle, ChannelType, MessageFlags } from 'discord.js';
import { isAdmin } from '../booster/utils/validators.js';
import { checkNightAnswer, nightEmbed, pickNightRounds } from '../games/nightGames.js';
import { createChampionService } from '../services/gameNightChampion.js';

const COMMAND = /^\.gamenight(?:\s+(start|status|stop|role)(?:\s+(.+))?)?$/i;
const ANSWER_TIME = 45;
const NEXT_ROUND_MS = 12_000;
const FLASH_MS = 5_000;
const BUTTON_PREFIX = 'takina_night_';
const NO_PINGS = { parse: [] };

export function isGameNightButton(customId) {
  return typeof customId === 'string' && customId.startsWith(BUTTON_PREFIX);
}

export class GameNight {
  constructor(client, { setTimer = setTimeout, clearTimer = clearTimeout, chooseRounds = pickNightRounds, champion = createChampionService() } = {}) {
    this.client = client;
    this.setTimer = setTimer;
    this.clearTimer = clearTimer;
    this.sessions = new Map();
    this.chooseRounds = chooseRounds;
    this.champion = champion;
  }

  hasSession(guildId) {
    return this.sessions.has(guildId);
  }

  isChannelActive(guildId, channelId) {
    return this.sessions.get(guildId)?.channel.id === channelId;
  }

  async command(message) {
    const match = message.content.trim().match(COMMAND);
    if (!match || (match[2] && match[1]?.toLowerCase() !== 'role')) return false;
    const say = (content) => message.channel.send({ content, allowedMentions: NO_PINGS }).catch(() => {});
    const action = match[1]?.toLowerCase();
    const guildId = message.guild.id;
    const current = this.sessions.get(guildId);

    if (action === 'status') {
      await say(!current ? 'No Game Night is running.' :
        current.channel.id !== message.channel.id ? 'A Game Night is already running in another channel.' :
        `Game Night · Round ${current.index + 1}/${current.rounds.length}\n${this.scoreboard(current)}`);
    } else if (action === 'role') {
      if (current) await say('End the current Game Night before changing its reward role.');
      else {
        try { await say(await this.champion.configure(message.guild, message.member, match[2]?.trim() ?? '')); }
        catch { await say('Could not save the Game Night reward settings.'); }
      }
    } else if (!action) {
      await say('Game Night: `.gamenight start` starts three scored rounds here. Use `.gamenight status` for the score or `.gamenight stop` to end early. Start and stop require Manage Server.');
    } else if (!isAdmin(message.member)) {
      await say('You need Manage Server to start or stop Game Night.');
    } else if (action === 'stop') {
      if (!current) await say('No Game Night is running.');
      else if (current.channel.id !== message.channel.id) await say('Run `.gamenight stop` in the channel where it started.');
      else if (current.finishing) await say('This event is already posting its final result.');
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
      const session = { guildId, guild: message.guild, channel: message.channel, rounds: this.chooseRounds(), index: 0, scores: new Map(), round: null, timer: null };
      this.sessions.set(guildId, session);
      await this.openRound(session);
    }
    return true;
  }

  async openRound(session) {
    if (this.sessions.get(session.guildId) !== session) return;
    const game = session.rounds[session.index];
    try {
      const state = game.reveal ? 'reveal' : 'open';
      const components = game.choices ? [new ActionRowBuilder().addComponents(game.choices.map((choice, index) =>
        new ButtonBuilder().setCustomId(BUTTON_PREFIX + index).setLabel(choice).setStyle(ButtonStyle.Secondary)
      ))] : [];
      const copy = session.index === 0 ? '**Game Night is on!** One point per correct win.\n' : '';
      const msg = await session.channel.send({
        content: copy + `**Round ${session.index + 1}/${session.rounds.length}**`,
        embeds: [nightEmbed(game, state)], components, allowedMentions: NO_PINGS,
      });
      const round = { game, msg, ready: !game.reveal, guesses: new Map() };
      if (this.sessions.get(session.guildId) !== session) {
        await this.disableButtons(round);
        return;
      }
      session.round = round;
      if (game.reveal) {
        session.timer = this.setTimer(async () => {
          if (this.sessions.get(session.guildId) !== session || session.round !== round) return;
          try {
            await msg.edit({ embeds: [nightEmbed(game)], allowedMentions: NO_PINGS });
          } catch {
            await this.finishRound(session, round);
            return;
          }
          if (this.sessions.get(session.guildId) !== session || session.round !== round) return;
          round.ready = true;
          session.timer = this.setTimer(() => this.finishRound(session, round), ANSWER_TIME * 1000);
        }, FLASH_MS);
      } else {
        session.timer = this.setTimer(() => this.finishRound(session, round), ANSWER_TIME * 1000);
      }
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
    if (!session || session.channel.id !== message.channel.id || !round || round.game.choices) return false;
    if (!round.ready) return false;
    const userId = message.author.id;
    const count = round.guesses.get(userId) ?? 0;
    if (count >= 4) return true;
    round.guesses.set(userId, count + 1);
    if (checkNightAnswer(round.game, message.content)) await this.finishRound(session, round, userId);
    return true;
  }

  async button(interaction) {
    const session = this.sessions.get(interaction.guildId);
    const round = session?.round;
    const reply = (content) => interaction.reply({ content, flags: MessageFlags.Ephemeral }).catch(() => {});
    const match = interaction.customId.match(/^takina_night_([0-3])$/);
    if (!match || !session || session.channel.id !== interaction.channelId ||
      !round || !round.game.choices || round.msg.id !== interaction.message?.id) {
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
    const embed = nightEmbed(round.game, 'done', winnerId ? `<@${winnerId}>` : null);
    const last = session.index + 1 === session.rounds.length;
    const top = Math.max(0, ...session.scores.values());
    const leaders = [...session.scores].filter(([, score]) => score === top).map(([id]) => id);
    const result = !leaders.length ? 'No winner tonight.' : leaders.length === 1 ? `Champion: <@${leaders[0]}>` : `Tied for first: ${leaders.map(id => `<@${id}>`).join(', ')}`;
    let award = '';
    if (last && leaders.length === 1) {
      session.finishing = true;
      award = await this.champion.award(session.guild, leaders[0])
        .catch(() => 'The score is final, but I could not verify the Champion role transfer.');
      if (this.sessions.get(session.guildId) !== session) return;
    }
    await session.channel.send({
      content: last ? `**Game Night finished**\n${result}\n${this.scoreboard(session)}${award ? `\n${award}` : ''}` :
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
    if (round?.game.choices) await round.msg.edit({ components: [] }).catch(() => {});
  }

  clear(guildId) {
    const session = this.sessions.get(guildId);
    if (!session) return;
    this.clearTimer(session.timer);
    this.sessions.delete(guildId);
  }
}
