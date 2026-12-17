import mongoose from 'mongoose';
import { ChannelType, PermissionFlagsBits } from 'discord.js';

const schema = new mongoose.Schema({
  guildId: { type: String, required: true, unique: true },
  channelId: String,
  adminChannelId: String,
  pingRoleId: String,
  gameType: String,
  launchToken: String,
  launchExpiresAt: Number,
}, { timestamps: true, collection: 'gamenightschedules' });

// Reuse the existing collection so the configured game channel and ping role carry over.
export const QuickGameConfig = mongoose.model('QuickGameConfig', schema);
const retired = ['enabled', 'weekday', 'time', 'endTime', 'timeZone', 'lastSlot', 'nextDate', 'nextAt', 'nextPhase'];
const settingKeys = ['channelId', 'adminChannelId', 'pingRoleId', 'gameType'];
export const discordTime = ms => `<t:${Math.floor(ms / 1000)}:R>`;

export function canHostNight(guild, channel) {
  return Boolean(channel?.type === ChannelType.GuildText &&
    channel.permissionsFor?.(guild.members.me)?.has([
      PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.EmbedLinks,
    ]));
}

export function canPingNight(guild, role, channel) {
  if (!role || role.id === guild.id || role.managed) return false;
  return Boolean(role.mentionable ||
    channel?.permissionsFor?.(guild.members.me)?.has(PermissionFlagsBits.MentionEveryone));
}

export function createQuickGameConfig({ model = QuickGameConfig, now = Date.now } = {}) {
  return {
    settings: async guildId => (await model.findOne({ guildId }).select(settingKeys.join(' ')).lean()) ?? {},
    save: async (guildId, patch) => {
      const fields = Object.fromEntries(settingKeys.filter(key => Object.hasOwn(patch, key)).map(key => [key, patch[key]]));
      if (!Object.keys(fields).length) return;
      await model.updateOne({ guildId }, { $set: fields }, { upsert: true });
    },
    claim: async (guildId, token, expiresAt) => {
      const result = await model.updateOne({
        guildId, $or: [{ launchExpiresAt: null }, { launchExpiresAt: { $lte: now() } }],
      }, { $set: { launchToken: token, launchExpiresAt: expiresAt } });
      return result.modifiedCount === 1;
    },
    release: async (guildId, token) => {
      await model.updateOne({ guildId, launchToken: token }, { $unset: { launchToken: '', launchExpiresAt: '' } });
    },
    retireScheduling: () => model.collection.updateMany(
      { $or: retired.map(key => ({ [key]: { $exists: true } })) },
      { $unset: Object.fromEntries(retired.map(key => [key, ''])) },
    ),
  };
}
