import { ActionRowBuilder, ButtonBuilder, ButtonStyle } from 'discord.js';
import { canPlayQuickGameHere } from '../services/quickGameConfig.js';
import { quickCard } from '../games/quickGameCards.js';
import { QUICK_GAME_ANSWER_SECONDS, QUICK_GAME_RANDOM_ROUNDS } from '../games/nightGames.js';

const START = 'takina_qg_play_start';
const NO_PINGS = { parse: [] };
const menusByClient = new WeakMap();

function menusFor(client) {
  let menus = menusByClient.get(client);
  if (!menus) menusByClient.set(client, menus = new Map());
  return menus;
}

export function clearQuickGamePlayMenu(client, guildId) {
  menusByClient.get(client)?.delete(guildId);
}

function inProgress(game, guildId) {
  return ['Announced', 'Active'].includes(game.state(guildId).state);
}

function playMenu(note, { closed = false, busy = false } = {}) {
  const description = note ?? (busy
    ? 'A Quick Game is already underway. Wait until it finishes, then try again.'
    : 'Start a casual match in this channel. Everyone can play.');
  const card = quickCard('🎮 Quick Game • Casual', description).addFields(
    { name: 'Rounds', value: `${QUICK_GAME_RANDOM_ROUNDS} random games`, inline: true },
    { name: 'Time to answer', value: `${QUICK_GAME_ANSWER_SECONDS} seconds each`, inline: true },
    { name: 'Rewards', value: 'No roles or pings', inline: true },
  );
  return {
    embeds: [card],
    components: closed ? [] : [new ActionRowBuilder().addComponents(new ButtonBuilder()
      .setCustomId(START).setLabel('Start Game').setStyle(ButtonStyle.Success))],
    allowedMentions: NO_PINGS,
  };
}

function removeMenu(menus, guildId, menu) {
  if (menus.get(guildId) === menu) menus.delete(guildId);
}

export async function openQuickGamePlayMenu(message, client) {
  if (!message.guild || !client.gameNight || message.author?.bot) return;
  const game = client.gameNight;
  const { id: guildId } = message.guild;
  const { id: channelId } = message.channel;
  if (!canPlayQuickGameHere(message.guild, message.channel)) {
    return message.react?.('⚠️').catch(() => {});
  }
  const byGuild = menusFor(client);
  if (!byGuild.has(guildId)) byGuild.set(guildId, new Map());
  const menus = byGuild.get(guildId);
  try {
    let current = menus.get(channelId);
    if (current?.opening || current?.working) return;
    const busy = inProgress(game, guildId);
    if (current?.message && current.channelId === message.channel.id) {
      if (current.closed && busy) return;
      if (!current.closed) {
        // Reuse the same public message rather than giving each member another start button.
        current.working = true;
        try { return await current.message.edit(playMenu(null, { busy })); }
        catch (err) {
          if (err?.code !== 10008) return;
          removeMenu(menus, channelId, current);
        } finally { current.working = false; }
      }
    }
    current = { channelId: message.channel.id, opening: true, working: false, closed: false };
    menus.set(channelId, current);
    try { current.message = await message.channel.send(playMenu(null, { busy })); }
    catch { removeMenu(menus, channelId, current); }
    finally { current.opening = false; }
    return current.message;
  } catch {
    // Don't add failure messages if the channel or config is unavailable.
  }
}

export function isQuickGamePlayButton(customId) {
  return customId === START;
}

export async function handleQuickGamePlayButton(interaction, client) {
  if (!interaction.isButton?.() || !isQuickGamePlayButton(interaction.customId)) return;
  const ack = () => interaction.deferUpdate().then(() => true, () => false);
  const guild = interaction.guild;
  const game = client.gameNight;
  const menus = guild && menusFor(client).get(guild.id);
  const current = menus?.get(interaction.channelId);
  if (!current?.message || !game || !client.user?.id || !interaction.user?.id || interaction.user.bot ||
      interaction.message?.author?.id !== client.user.id || current.message.id !== interaction.message.id ||
      current.channelId !== interaction.channelId || current.opening || current.working || current.closed) {
    return ack(); // Invalid, stale, and duplicate clicks never start a session or send chat noise.
  }

  current.working = true;
  try {
    if (!await ack()) return;
    if (menusFor(client).get(guild.id) !== menus || menus.get(interaction.channelId) !== current) return;
    if (inProgress(game, guild.id)) return await interaction.editReply(playMenu(null, { busy: true }));

    const reason = await game.startCasual(guild, interaction.channelId);
    if (reason) return await interaction.editReply(playMenu(reason));
    current.closed = true;
    return await interaction.editReply(playMenu('Game started. Type `.qg` here after it finishes to play another.', { closed: true }));
  } catch {
    // No new channel messages or private replies; a transient failure stays on the same menu.
    if (!current.closed && interaction.deferred) {
      await interaction.editReply(playMenu('Couldn’t start Quick Game. Please try again.')).catch(() => {});
    }
  } finally {
    current.working = false;
  }
}
