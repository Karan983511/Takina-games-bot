import { EmbedBuilder } from 'discord.js';

export const QUICK_GAME_GOLD = 0xF5B942;
export function quickCard(title, description) {
  const card = new EmbedBuilder().setTitle(title).setColor(QUICK_GAME_GOLD);
  return description ? card.setDescription(description) : card;
}
