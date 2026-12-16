import mongoose from 'mongoose';

const schema = new mongoose.Schema({
  guildId: { type: String, required: true },
  channelId: { type: String, required: true },
  messageId: { type: String, required: true, unique: true },
  postedAt: { type: Date, required: true },
  replyIds: { type: [String], default: [] },
});
schema.index({ guildId: 1, postedAt: -1, messageId: -1 });
schema.index({ guildId: 1, messageId: 1 });

const RegularGameMessage = mongoose.model('RegularGameMessage', schema);
const missing = error => [10003, 10008].includes(Number(error?.code));

export function createRegularGameMessages({ model = RegularGameMessage, report = console.warn } = {}) {
  async function removeTracked(guild, game, botId) {
    try {
      const channel = guild.channels.cache.get(game.channelId) ??
        await guild.channels.fetch(game.channelId).catch(err => {
          if (missing(err)) return null;
          throw err;
        });
      if (channel && !channel.messages?.fetch) return;
      if (channel) {
        for (const id of [game.messageId, ...(game.replyIds ?? [])]) {
          try {
            const message = await channel.messages.fetch(id);
            if (message?.author?.id === botId) await message.delete();
          } catch (error) {
            if (!missing(error)) throw error;
          }
        }
      }
      await model.deleteOne({ guildId: guild.id, messageId: game.messageId });
    } catch (error) {
      report('[GameCleanup] Could not remove a tracked game post; will retry.', error.code ?? error.name);
    }
  }

  async function trim(guild, botId) {
    if (!botId) return;
    const old = await model.find({ guildId: guild.id }).sort({ postedAt: -1, messageId: -1 }).skip(2).limit(12).lean();
    for (const game of old) await removeTracked(guild, game, botId);
  }

  async function clearBeforeStartup(guild, botId, cutoff) {
    if (!botId) return;
    try {
      let cursor;
      for (;;) {
        const filter = { guildId: guild.id, postedAt: { $lt: cutoff } };
        if (cursor) filter.messageId = { $gt: cursor };
        const batch = await model.find(filter).sort({ messageId: 1 }).limit(20).lean();
        for (const game of batch) await removeTracked(guild, game, botId);
        if (batch.length < 20) return;
        cursor = batch.at(-1).messageId;
      }
    } catch (error) {
      report('[GameCleanup] Startup cleanup could not read saved game posts.', error.code ?? error.name);
    }
  }

  async function posted(guild, channel, message, botId) {
    if (!botId || message.author?.id !== botId) return;
    try {
      await model.updateOne({ messageId: message.id }, {
        $setOnInsert: {
          guildId: guild.id, channelId: channel.id, postedAt: new Date(message.createdTimestamp ?? Date.now()),
        },
      }, { upsert: true });
      // Only trim after a new Discord post succeeds and its reference is saved.
      await trim(guild, botId);
    } catch (error) {
      report('[GameCleanup] Could not record or prune game posts.', error.code ?? error.name);
    }
  }

  async function recordReply(guildId, messageId, reply, botId) {
    if (!botId || reply.author?.id !== botId) return;
    try {
      await model.updateOne({ guildId, messageId }, { $addToSet: { replyIds: reply.id } });
    } catch (error) {
      report('[GameCleanup] Could not record a game results post.', error.code ?? error.name);
    }
  }
  return { posted, recordReply, clearBeforeStartup };
}
