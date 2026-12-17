import mongoose from 'mongoose';
import { PermissionFlagsBits } from 'discord.js';

const leaseSchema = new mongoose.Schema({
  roleId: { type: String, required: true }, userId: { type: String, required: true },
  expiresAt: { type: Date, required: true },
}, { _id: false });

const schema = new mongoose.Schema({
  guildId: { type: String, required: true, unique: true },
  roleId: { type: String, default: null },
  durationMs: { type: Number, default: null },
  timedAwards: { type: [leaseSchema], default: undefined },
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

const units = { m: 60_000, h: 3_600_000, d: 86_400_000 };
const formatDuration = (ms) => {
  if (!ms) return 'until the next Game Night has a winner';
  const unit = ['d', 'h', 'm'].find(key => ms % units[key] === 0) ?? 'm';
  return `${ms / units[unit]}${unit}`;
};
const usage = 'Use `.quickgame duration 24h`, `.quickgame duration 7d`, or `.quickgame duration next`. Allowed range: 1m to 30d.';

export function createChampionService({ model = ChampionConfig, now = Date.now, setIntervalFn = setInterval } = {}) {
  const running = new Map();
  let interval;
  let sweeping = false;
  const serial = (guildId, work) => {
    const next = (running.get(guildId) ?? Promise.resolve()).catch(() => {}).then(work);
    running.set(guildId, next);
    return next.finally(() => { if (running.get(guildId) === next) running.delete(guildId); });
  };
  const find = guildId => model.findOne({ guildId }).lean();
  const getMember = (guild, id) => guild.members.fetch({ user: id, force: true }).catch(err => {
    if (err?.code === 10007) return null;
    throw err;
  });

  async function setDuration(guild, actor, input) {
    if (!actor?.permissions?.has(PermissionFlagsBits.ManageRoles)) return 'You need Manage Roles to set the Champion duration.';
    if (!input) return `Champion role lasts ${formatDuration((await find(guild.id))?.durationMs)}. ${usage}`;
    const value = input.toLowerCase();
    const match = /^(\d{1,5})([mhd])$/.exec(value);
    const durationMs = value === 'next' ? null : match ? Number(match[1]) * units[match[2]] : 0;
    if (durationMs !== null && (durationMs < units.m || durationMs > 30 * units.d)) return usage;
    await model.updateOne({ guildId: guild.id }, { $set: { durationMs } }, { upsert: true });
    return `Future Champion awards last ${formatDuration(durationMs)}. Existing timed awards keep their end times.`;
  }

  async function expire(guild) {
    const current = await find(guild.id);
    const times = current?.timedAwards ?? [];
    for (const lease of times) {
      if (+new Date(lease.expiresAt) > now()) continue;
      try {
        const role = guild.roles.cache.get(lease.roleId);
        if (role) {
          // Don't touch a role that no longer matches the cosmetic-only rules.
          if (!usableRole(guild, role)) continue;
          const member = await getMember(guild, lease.userId);
          if (member?.roles.cache.has(role.id)) await member.roles.remove(role, 'Game Night Champion award expired');
        }
        await model.updateOne({ guildId: guild.id }, { $pull: {
          timedAwards: { roleId: lease.roleId, userId: lease.userId, expiresAt: lease.expiresAt },
        } });
      } catch (error) {
        console.warn('[GameNight] Could not expire a Champion role; will retry.', error.code ?? error.name);
      }
    }
  }

  function start(client) {
    if (interval) return;
    const sweep = async () => {
      if (sweeping || client.isReady?.() === false) return;
      sweeping = true;
      try {
        for (const guild of client.guilds.cache.values()) {
          if (guild.available === false) continue;
          await serial(guild.id, () => expire(guild)).catch(() => console.warn('[GameNight] Champion expiry check failed; will retry.'));
        }
      } finally { sweeping = false; }
    };
    interval = setIntervalFn(() => void sweep(), 30_000);
    interval?.unref?.();
    void sweep();
  }

  async function configure(guild, actor, input) {
    if (!actor?.permissions?.has(PermissionFlagsBits.ManageRoles)) {
      return 'You need Manage Roles to choose the Game Night reward.';
    }
    if (input.toLowerCase() === 'off') {
      await model.updateOne({ guildId: guild.id }, { $set: { roleId: null, championIds: [], championId: null } });
      return 'New Champion awards are off. Existing timed awards still expire as scheduled.';
    }
    const id = input.match(/^(?:<@&(\d{17,20})>|(\d{17,20}))$/)?.slice(1).find(Boolean);
    if (!id) return 'Use `.quickgame role ROLE_ID` with the ID of a cosmetic role, or `.quickgame role off`.';
    const role = guild.roles.cache.get(id);
    if (!usableRole(guild, role)) {
      return 'Choose a non-mentionable cosmetic role with no server or channel permissions, below Takina’s role. Takina needs Manage Roles.';
    }
    if (actor.id !== guild.ownerId && (actor.roles?.highest?.comparePositionTo(role) ?? 0) <= 0) {
      return 'Choose a role below your highest role.';
    }
    const current = await find(guild.id);
    if (current?.roleId !== id) {
      await model.updateOne({ guildId: guild.id }, { $set: { roleId: id, championId: null, championIds: [] } }, { upsert: true });
    }
    return `Game Night reward set to <@&${id}>. The next Game Night winner gets it automatically.`;
  }

  async function award(guild, winnerIds, { exclusive = false } = {}) {
    const current = await find(guild.id);
    if (!current?.roleId || !winnerIds.length) return '';
    const role = guild.roles.cache.get(current.roleId);
    if (!usableRole(guild, role)) return 'Champion role wasn’t awarded: check the role, Takina’s permissions, and its position.';

    const previousIds = new Set(current.championIds ?? (current.championId ? [current.championId] : []));
    const eligible = new Map();
    const added = [];
    const removed = [];
    const leases = new Map((current.timedAwards ?? []).map(entry => [`${entry.roleId}:${entry.userId}`, entry]));
    const duration = current.durationMs;
    const fetchMember = id => getMember(guild, id);

    try {
      for (const id of new Set(winnerIds)) {
        const member = await fetchMember(id);
        if (member) eligible.set(id, member);
      }
      if (!eligible.size) return 'Champion role wasn’t awarded: no winners are still in the server.';
      if (exclusive) {
        // A dedicated reward role is required. Don't revoke roles an admin assigned manually.
        const members = await guild.members.fetch();
        for (const member of members.values()) {
          if (member.roles.cache.has(role.id) && !eligible.has(member.id) && !previousIds.has(member.id) && !leases.has(`${role.id}:${member.id}`)) {
            return 'Champion role wasn’t transferred: a member holds it outside Game Night. Remove the manual assignment or choose a dedicated role.';
          }
        }
      }

      const removeDisplaced = async () => {
        const displaced = new Set(previousIds);
      if (exclusive) {
        for (const lease of leases.values()) if (lease.roleId === role.id) displaced.add(lease.userId);
      }
      for (const id of displaced) {
        if (eligible.has(id)) continue;
        const previous = await fetchMember(id);
        if (previous?.roles.cache.has(role.id)) {
          await previous.roles.remove(role, 'Game Night champions changed');
          removed.push(previous);
        }
        if (exclusive) leases.delete(`${role.id}:${id}`);
      }
      };
      if (exclusive) await removeDisplaced();
      // Track only roles the bot awarded or already tracked, not manual assignments.
      const tracked = [];
      for (const [id, member] of eligible) {
        const key = `${role.id}:${id}`;
        const hasRole = member.roles.cache.has(role.id);
        // Never start a timer for a member whose role was manually assigned.
        if (hasRole && !previousIds.has(id) && !leases.has(key)) continue;
        if (!hasRole) {
          await member.roles.add(role, 'Game Night champion');
          added.push(member);
        }
        if (duration) {
          leases.set(key, { roleId: role.id, userId: id, expiresAt: new Date(now() + duration) });
        } else if (!leases.has(key)) {
          tracked.push(id);
        }

      }
      if (!exclusive) await removeDisplaced();

      const update = await model.updateOne(
        {
          guildId: guild.id, roleId: role.id, championId: current.championId ?? null,
          championIds: current.championIds ?? { $exists: false },
        },
        { $set: { championIds: tracked, championId: tracked[0] ?? null, timedAwards: [...leases.values()] } },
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

  return {
    configure: (guild, actor, input) => serial(guild.id, () => configure(guild, actor, input)),
    setDuration: (guild, actor, input) => serial(guild.id, () => setDuration(guild, actor, input)),
    award: (guild, ids, options) => serial(guild.id, () => award(guild, ids, options)),
    settings: async guildId => {
      const config = await find(guildId);
      return { roleId: config?.roleId, durationText: formatDuration(config?.durationMs) };
    },
    expire: guild => serial(guild.id, () => expire(guild)),
    start,
  };
}
