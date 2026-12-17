import mongoose from 'mongoose';

// Separate from settings, rewards, Quick Game, and any historical cleanup data.
const schema = new mongoose.Schema({
  _id: String, // one document per guild
  channelId: { type: String, required: true },
  messageId: { type: String, required: true },
  postedAt: { type: Number, required: true },
}, { bufferCommands: false, versionKey: false });
const LastRegularGamePost = mongoose.model('LastRegularGamePost', schema);

const database = {
  find(guildId) {
    if (mongoose.connection.readyState !== 1) return null;
    return LastRegularGamePost.findById(guildId).maxTimeMS(2000).lean().exec();
  },
  async save(guildId, ref) {
    if (mongoose.connection.readyState !== 1) return false;
    try {
      // Do not let a slower write replace a newer post during a deploy overlap.
      await LastRegularGamePost.updateOne(
        { _id: guildId, postedAt: { $lte: ref.postedAt } },
        { $set: ref },
        { upsert: true, maxTimeMS: 2000 },
      );
      return true;
    } catch (error) {
      if (error.code !== 11000) throw error;
      return false;
    }
  },
};

export function createRegularGamePostMemory({
  store = database, startedAt = Date.now(), log = console.info, warn = console.warn,
} = {}) {
  const firstPost = new Map();
  const saved = new Set();

  async function removePrevious(guild, botId) {
    try {
      if (!botId) return;
      const ref = await store.find(guild.id);
      if (!ref?.messageId || !ref.channelId || !Number.isFinite(ref.postedAt) || ref.postedAt >= startedAt) return;

      // Only fetch the exact ID we saved from channel.send, never channel history.
      const channel = guild.channels.cache.get(ref.channelId);
      if (!channel?.messages?.fetch) return;
      const message = await channel.messages.fetch({ message: ref.messageId, force: true, cache: false });
      if (message?.id !== ref.messageId || message.author?.id !== botId ||
          message.webhookId || message.pinned || message.createdTimestamp !== ref.postedAt) return;
      await message.delete();
      log('[RegularGamePost] Removed the last recorded pre-restart game post.');
    } catch (error) {
      // Missing/inaccessible posts must not block future games or widen the lookup.
      if (Number(error.code) !== 10008) warn('[RegularGamePost] Previous post could not be checked or removed.', error.code ?? error.name);
    }
  }

  return {
    beforePost(guild, botId) {
      if (!firstPost.has(guild.id)) {
        firstPost.set(guild.id, removePrevious(guild, botId).finally(() => firstPost.set(guild.id, null)));
      }
      return firstPost.get(guild.id);
    },
    async remember(guildId, channelId, message) {
      if (!message?.id || !Number.isFinite(message.createdTimestamp)) return;
      try {
        const stored = await store.save(guildId, { channelId, messageId: message.id, postedAt: message.createdTimestamp });
        if (stored && !saved.has(guildId)) {
          saved.add(guildId);
          log('[RegularGamePost] Saved the latest regular game post for restart cleanup.');
        }
      } catch (error) {
        warn('[RegularGamePost] Could not save the latest game post.', error.code ?? error.name);
      }
    },
  };
}
