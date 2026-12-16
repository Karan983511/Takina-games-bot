import mongoose from 'mongoose';
import { PermissionFlagsBits } from 'discord.js';

const schema = new mongoose.Schema({
  guildId: { type: String, required: true, unique: true },
  roleId: { type: String, required: true },
  championId: { type: String, default: null },
}, { timestamps: true });

export const ChampionConfig = mongoose.model('GameNightChampion', schema);

function usableRole(guild, role) {
  return Boolean(role && role.id !== guild.id && !role.managed && !role.mentionable &&
    role.editable && role.permissions?.bitfield === 0n &&
    guild.members.me?.permissions.has(PermissionFlagsBits.ManageRoles) &&
    ![...guild.channels.cache.values()].some(channel => (channel.permissionOverwrites?.cache.get(role.id)?.allow.bitfield ?? 0n) !== 0n));
}

export function createChampionService({ model = ChampionConfig } = {}) {
  async function configure(guild, actor, input) {
    if (!actor?.permissions?.has(PermissionFlagsBits.ManageRoles)) {
      return 'You need Manage Roles to choose the Game Night reward.';
    }
    if (input.toLowerCase() === 'off') {
      await model.deleteOne({ guildId: guild.id });
      return 'Automatic Champion awards are off. No member roles were changed.';
    }
    const id = input.match(/^(?:<@&(\d{17,20})>|(\d{17,20}))$/)?.slice(1).find(Boolean);
    if (!id) return 'Use `.gamenight role ROLE_ID` with the ID of a cosmetic role, or `.gamenight role off`.';
    const role = guild.roles.cache.get(id);
    if (!usableRole(guild, role)) {
      return 'Choose a non-mentionable cosmetic role with no server or channel permissions, below Takina’s role. Takina needs Manage Roles.';
    }
    if (actor.id !== guild.ownerId && (actor.roles?.highest?.comparePositionTo(role) ?? 0) <= 0) {
      return 'Choose a role below your highest role.';
    }
    const current = await model.findOne({ guildId: guild.id }).lean();
    if (current?.roleId !== id) {
      await model.updateOne({ guildId: guild.id }, { $set: { roleId: id, championId: null } }, { upsert: true });
    }
    return `Game Night reward set to <@&${id}>. The next sole winner gets it automatically. A tied night does not change the role.`;
  }

  async function award(guild, newId) {
    const current = await model.findOne({ guildId: guild.id }).lean();
    if (!current) return '';
    const role = guild.roles.cache.get(current.roleId);
    if (!usableRole(guild, role)) return 'Champion role wasn’t awarded: check the role, Takina’s permissions, and its position.';

    const winner = await guild.members.fetch(newId).catch(() => null);
    if (!winner) return 'Champion role wasn’t awarded: the winner is no longer in the server.';
    let previous = null;
    if (current.championId && current.championId !== newId) {
      previous = await guild.members.fetch(current.championId).catch((err) => {
        if (err?.code === 10007) return null; // Discord: unknown member (left the server).
        throw err;
      });
    }

    // Keep a record of what this event changed so a partial failure can be undone.
    let added = false;
    let removed = false;
    try {
      if (!winner.roles.cache.has(role.id)) {
        await winner.roles.add(role, 'Game Night winner');
        added = true;
      }
      if (previous?.roles.cache.has(role.id)) {
        await previous.roles.remove(role, 'Game Night Champion changed');
        removed = true;
      }
      const update = await model.updateOne(
        { guildId: guild.id, roleId: role.id, championId: current.championId },
        { $set: { championId: newId } },
      );
      if (update.matchedCount !== 1) throw new Error('Champion configuration changed');
      return `Champion role: <@&${role.id}>.`;
    } catch {
      if (removed) await previous.roles.add(role, 'Restore previous Game Night Champion').catch(() => {});
      if (added) await winner.roles.remove(role, 'Undo incomplete Game Night award').catch(() => {});
      return 'The score is final, but the Champion role transfer may not have completed. Check the role before assigning it manually.';
    }
  }

  return { configure, award };
}
