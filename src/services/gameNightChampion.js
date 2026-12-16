import mongoose from 'mongoose';
import { PermissionFlagsBits } from 'discord.js';

const schema = new mongoose.Schema({
  guildId: { type: String, required: true, unique: true },
  roleId: { type: String, required: true },
  championId: { type: String, default: null }, // Legacy single-winner setting.
  championIds: { type: [String], default: undefined },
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
      await model.updateOne({ guildId: guild.id }, { $set: { roleId: id, championId: null, championIds: [] } }, { upsert: true });
    }
    return `Game Night reward set to <@&${id}>. Everyone tied for first gets it automatically.`;
  }

  async function award(guild, winnerIds) {
    const current = await model.findOne({ guildId: guild.id }).lean();
    if (!current || !winnerIds.length) return '';
    const role = guild.roles.cache.get(current.roleId);
    if (!usableRole(guild, role)) return 'Champion role wasn’t awarded: check the role, Takina’s permissions, and its position.';

    const previousIds = new Set(current.championIds ?? (current.championId ? [current.championId] : []));
    const eligible = new Map();
    const added = [];
    const removed = [];
    const fetchMember = (id) => guild.members.fetch({ user: id, force: true }).catch(err => {
      if (err?.code === 10007) return null; // Member left the server.
      throw err;
    });

    try {
      for (const id of new Set(winnerIds)) {
        const member = await fetchMember(id);
        if (member) eligible.set(id, member);
      }
      if (!eligible.size) return 'Champion role wasn’t awarded: no winners are still in the server.';

      // Track only roles the bot awarded or already tracked, not manual assignments.
      const tracked = [];
      for (const [id, member] of eligible) {
        if (!member.roles.cache.has(role.id)) {
          await member.roles.add(role, 'Game Night champion');
          added.push(member);
          tracked.push(id);
        } else if (previousIds.has(id)) tracked.push(id);
      }
      for (const id of previousIds) {
        if (eligible.has(id)) continue;
        const previous = await fetchMember(id);
        if (!previous?.roles.cache.has(role.id)) continue;
        await previous.roles.remove(role, 'Game Night champions changed');
        removed.push(previous);
      }

      const update = await model.updateOne(
        {
          guildId: guild.id, roleId: role.id, championId: current.championId ?? null,
          championIds: current.championIds ?? { $exists: false },
        },
        { $set: { championIds: tracked, championId: tracked[0] ?? null } },
      );
      if (update.matchedCount !== 1) throw new Error('Champion configuration changed');
      return `Champion role: <@&${role.id}>.${eligible.size < new Set(winnerIds).size ? ' Winners who left the server could not receive it.' : ''}`;
    } catch {
      for (const member of removed.reverse()) {
        await member.roles.add(role, 'Restore previous Game Night Champion').catch(() => {});
      }
      for (const member of added.reverse()) {
        await member.roles.remove(role, 'Undo incomplete Game Night award').catch(() => {});
      }
      return 'The score is final, but the Champion role transfer may not have completed. Check the role before assigning it manually.';
    }
  }

  return { configure, award };
}
