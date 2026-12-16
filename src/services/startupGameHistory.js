import { setTimeout as wait } from 'node:timers/promises';
import { ChannelType, PermissionFlagsBits } from 'discord.js';

const STARTED_AT = Date.now();
const EPOCH = 1420070400000n;
const READ = [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ReadMessageHistory];
const titles = new Set([
  '🎨 Color Picker!', '🎨 Correct Color!', '🏳️ Flag Guess!', '🎉 Correct!', '🧠 Trivia Time!', '🧠 Correct!',
  '🤔 Would You Rather?', '📊 Would You Rather — Results', '⚡ Button Race!', '⚡ GO GO GO!', '⚡ Winner!',
  '⏰ Nobody Clicked!', '🔤 Word Backwards!', '🧮 Math Quiz!', '🧮 Correct!', '🔢 Number Sequence!',
  '✅ Pattern Solved!', "⏰ Time's Up!",
]);
const footers = new Set([
  'Takina Games', 'Takina Games · Questions from Dumb APIs', 'Takina Games · Google 10,000 English word list',
]);
const timeout = /^(Nobody got it!|Nobody solved it!|Nobody picked the right color!)/;
const unknownMessage = e => Number(e?.code) === 10008;
const isAccessible = (channel, bot) => channel?.type === ChannelType.GuildText
  && channel.permissionsFor(bot)?.has(READ) && typeof channel.messages?.fetch === 'function';

export function isOldRegularGame(message, botId, cutoff) {
  if (!botId || message.author?.id !== botId || message.webhookId || message.pinned ||
      !Number.isFinite(message.createdTimestamp) || message.createdTimestamp >= cutoff ||
      message.content?.trim() || message.attachments?.size || message.embeds?.length !== 1) return false;
  const embed = message.embeds[0];
  const title = embed.title?.replace(/\s+/g, ' ').trim();
  if (!footers.has(embed.footer?.text) || !titles.has(title)) return false;
  return title !== "⏰ Time's Up!" || timeout.test(embed.description ?? '');
}

export async function sweepStartupGameHistory(client, {
  mode = process.env.GAME_HISTORY_STARTUP ?? 'preview', guildId = process.env.GUILD_ID,
  cutoff = STARTED_AT, pause = () => wait(750, undefined, { ref: false }),
  pageSize = 100, log = console.info, warn = console.warn,
} = {}) {
  const totals = { channels: 0, skippedChannels: 0, matches: 0, removed: 0, skippedPosts: 0 };
  if (!['preview', 'delete'].includes(mode) || !guildId) return totals;
  // Scan only the server Takina's owner configured for this deployment.
  const guild = client.guilds.cache.get(guildId);
  const bot = guild?.members.me;
  if (!guild || guild.available === false || !bot || bot.id !== client.user?.id) return totals;
  const beforeBoot = (BigInt(cutoff) - EPOCH) << 22n;
  if (beforeBoot <= 0n) return totals;

  log(`[GameHistory] Startup ${mode} scan started.`);
  for (const channel of guild.channels.cache.values()) {
    if (channel.type !== ChannelType.GuildText) continue;
    if (!isAccessible(channel, bot)) {
      totals.skippedChannels++;
      continue;
    }
    totals.channels++;
    let cursor = beforeBoot;
    try {
      while (client.isReady?.() !== false && isAccessible(channel, bot)) {
        const page = await channel.messages.fetch({ before: String(cursor), limit: pageSize, cache: false });
        let oldest = cursor;
        for (const message of page.values()) {
          const id = BigInt(message.id);
          if (id < oldest) oldest = id;
          if (!isOldRegularGame(message, bot.id, cutoff)) continue;
          totals.matches++;
          if (mode !== 'delete') continue;
          try {
            if (!isAccessible(channel, bot)) { totals.skippedPosts++; continue; }
            const fresh = await channel.messages.fetch({ message: message.id, force: true, cache: false });
            if (!isOldRegularGame(fresh, bot.id, cutoff)) { totals.skippedPosts++; continue; }
            await fresh.delete();
            totals.removed++;
          } catch (error) {
            totals.skippedPosts++;
            if (!unknownMessage(error)) warn('[GameHistory] Could not remove a matched game post.', error.code ?? error.name);
          }
        }
        if (page.size < pageSize || oldest >= cursor) break;
        cursor = oldest;
        await pause();
      }
    } catch (error) {
      totals.skippedChannels++;
      warn('[GameHistory] Could not finish scanning a channel.', error.code ?? error.name);
    }
    await pause();
  }
  log(`[GameHistory] Startup ${mode}: ${totals.matches} matches, ${totals.removed} removed, ${totals.skippedPosts} posts skipped across ${totals.channels} text channels; ${totals.skippedChannels} channels unavailable or incomplete.`);
  return totals;
}
