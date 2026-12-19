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

export function canAwardChampion(guild, role) {
  return Boolean(role && role.id !== guild.id && !role.managed && !role.mentionable &&
    role.editable && role.permissions?.bitfield === 0n &&
    guild.members.me?.permissions?.has(PermissionFlagsBits.ManageRoles) &&
    ![...guild.channels.cache.values()].some(channel => (channel.permissionOverwrites?.cache.get(role.id)?.allow.bitfield ?? 0n) !== 0n));
}

const units = { m: 60_000, h: 3_600_000, d: 86_400_000 };
const DEFAULT_DURATION = 7 * units.d;
const formatDuration = (ms) => {
  ms = ms || DEFAULT_DURATION;
  const unit = ['d', 'h', 'm'].find(key => ms % units[key] === 0) ?? 'm';
  return `${ms / units[unit]}${unit}`;
};
const usage = 'Allowed range: 1 minute to 30 days. The default is 7 days.';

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

  const priorChampions = cfg => cfg.championIds ?? (cfg.championId ? [cfg.championId] : []);
  const matches = (guildId, cfg) => ({
    guildId, roleId: cfg.roleId, championId: cfg.championId ?? null,
    championIds: cfg.championIds ?? { $exists: false },
    ...(cfg.updatedAt ? { updatedAt: cfg.updatedAt } : {}),
  });

  // Convert only previously bot-tracked, untimed holders. Older records have no start time.
  async function migrateLegacy(guildId, cfg = null) {
    cfg ??= await find(guildId);
    if (!cfg?.roleId || !priorChampions(cfg).length) return cfg;
    const leases = new Map((cfg.timedAwards ?? []).map(entry => [`${entry.roleId}:${entry.userId}`, entry]));
    for (const userId of priorChampions(cfg)) {
      const key = `${cfg.roleId}:${userId}`;
      if (!leases.has(key)) leases.set(key, {
        roleId: cfg.roleId, userId, expiresAt: new Date(now() + (cfg.durationMs || DEFAULT_DURATION)),
      });
    }
    await model.updateOne(matches(guildId, cfg), {
      $set: { championId: null, championIds: [], timedAwards: [...leases.values()] },
    });
    return find(guildId);
  }

  async function setDuration(guild, actor, input) {
    if (!actor?.permissions?.has(PermissionFlagsBits.ManageRoles)) return 'You need Manage Roles to set the Champion duration.';
    if (!input) return `Champion role lasts ${formatDuration((await find(guild.id))?.durationMs)}. ${usage}`;
    const value = input.toLowerCase();
    const match = /^(\d{1,5})([mhd])$/.exec(value);
    const durationMs = value === 'default' ? DEFAULT_DURATION : match ? Number(match[1]) * units[match[2]] : 0;
    if (durationMs < units.m || durationMs > 30 * units.d) return usage;
    await migrateLegacy(guild.id);
    await model.updateOne({ guildId: guild.id }, { $set: { durationMs } }, { upsert: true });
    return `Future Champion awards last ${formatDuration(durationMs)}. Existing timed awards keep their end times.`;
  }

  async function expire(guild) {
    const current = await migrateLegacy(guild.id);
    const times = current?.timedAwards ?? [];
    for (const lease of times) {
      if (+new Date(lease.expiresAt) > now()) continue;
      try {
        // A cache miss alone is not proof the role was deleted. On a fetch failure
        // leave this lease for the next sweep, just as for a failed member lookup.
        const role = guild.roles.cache.get(lease.roleId) ?? await guild.roles.fetch(lease.roleId);
        if (role) {
          // Don't touch a role that no longer matches the cosmetic-only rules.
          if (!canAwardChampion(guild, role)) continue;
          const member = await getMember(guild, lease.userId);
          if (member?.roles.cache.has(role.id)) await member.roles.remove(role, 'Quick Game Champion award expired');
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
      return 'You need Manage Roles to choose the Quick Game reward.';
    }
    if (input.toLowerCase() === 'off') {
      await migrateLegacy(guild.id);
      await model.updateOne({ guildId: guild.id }, { $set: { roleId: null, championIds: [], championId: null } });
      return 'New Champion awards are off. Existing timed awards still expire as scheduled.';
    }
    const id = input.match(/^(?:<@&(\d{17,20})>|(\d{17,20}))$/)?.slice(1).find(Boolean);
    if (!id) return 'Choose a cosmetic role in the Quick Game panel, or turn future awards off.';
    const role = guild.roles.cache.get(id);
    if (!canAwardChampion(guild, role)) {
      return 'Choose a non-mentionable cosmetic role with no server or channel permissions, below Takina’s role. Takina needs Manage Roles.';
    }
    if (actor.id !== guild.ownerId && (actor.roles?.highest?.comparePositionTo(role) ?? 0) <= 0) {
      return 'Choose a role below your highest role.';
    }
    const current = await migrateLegacy(guild.id);
    if (current?.roleId !== id) {
      await model.updateOne({ guildId: guild.id }, { $set: { roleId: id, championId: null, championIds: [] } }, { upsert: true });
    }
    return `Quick Game reward set to <@&${id}>. The next Quick Game winner gets it automatically.`;
  }

  async function activeAwards(guild) {
    const cfg = await find(guild.id);
    return (cfg?.timedAwards ?? []).filter(lease => {
      if (!(+new Date(lease.expiresAt) > now()) || !guild.roles.cache.has(lease.roleId)) return false;
      const member = guild.members.cache?.get(lease.userId);
      return !member || member.roles.cache.has(lease.roleId);
    }).map(lease => ({
      roleId: lease.roleId, userId: lease.userId, expiresAt: +new Date(lease.expiresAt),
    })).sort((a, b) => a.expiresAt - b.expiresAt || a.userId.localeCompare(b.userId));
  }

  async function removeAward(guild, actor, target) {
    if (!actor?.permissions?.has(PermissionFlagsBits.ManageRoles)) return 'You need Manage Roles to remove a Champion award.';
    const cfg = await find(guild.id);
    const lease = cfg?.timedAwards?.find(entry => entry.roleId === target.roleId && entry.userId === target.userId &&
      +new Date(entry.expiresAt) === target.expiresAt && target.expiresAt > now());
    if (!lease) return 'That award changed or expired. Open Manage Champions and select it again.';
    const role = guild.roles.cache.get(lease.roleId);
    if (!canAwardChampion(guild, role)) return 'That role can’t be removed safely. Check that it’s still cosmetic and below Takina.';
    const member = await getMember(guild, lease.userId);
    if (actor.id !== guild.ownerId && ((actor.roles?.highest?.comparePositionTo(role) ?? 0) <= 0 ||
        (member && (member.id === guild.ownerId || (member.id !== actor.id &&
          (actor.roles?.highest?.comparePositionTo(member.roles.highest) ?? 0) <= 0))))) {
      return 'You can only remove a Champion role and member below your highest role.';
    }
    if (member?.roles.cache.has(role.id)) await member.roles.remove(role, 'Quick Game Champion award removed by an admin');
    const exact = { roleId: lease.roleId, userId: lease.userId, expiresAt: lease.expiresAt };
    try {
      const result = await model.updateOne({ guildId: guild.id, timedAwards: { $elemMatch: exact } },
        { $pull: { timedAwards: exact } });
      if (result.matchedCount !== 1) return 'The Champion record changed. Refresh the list before taking another action.';
    } catch (error) {
      console.warn('[GameNight] Could not clear a removed Champion award record.', error.code ?? error.name);
      return 'The role is no longer on the member, but I couldn’t clear its saved award record.';
    }
    return member ? 'Champion award removed.' : 'That member left the server. Their tracked award was cleared.';
  }

  async function award(guild, winnerIds) {
    const current = await migrateLegacy(guild.id);
    if (!current?.roleId || !winnerIds.length) return '';
    const role = guild.roles.cache.get(current.roleId);
    if (!canAwardChampion(guild, role)) return 'Champion role wasn’t awarded: check the role, Takina’s permissions, and its position.';

    const added = [];
    const leases = new Map((current.timedAwards ?? []).map(entry => [`${entry.roleId}:${entry.userId}`, entry]));
    const duration = current.durationMs || DEFAULT_DURATION;
    let awarded = 0;
    let retainedEnd;
    let manual = 0;
    try {
      for (const id of new Set(winnerIds)) {
        const member = await getMember(guild, id);
        if (!member) continue;
        const key = `${role.id}:${id}`;
        const hasRole = member.roles.cache.has(role.id);
        // Existing manual assignments remain manual, and other winners keep their own timers.
        if (hasRole && !leases.has(key)) {
          manual++;
          continue;
        }
        const awardedAt = now();
        if (!hasRole) {
          await member.roles.add(role, 'Quick Game champion');
          added.push(member);
        }
        const previousEnd = +(leases.get(key)?.expiresAt ?? 0);
        if (previousEnd > awardedAt + duration) retainedEnd = previousEnd;
        leases.set(key, { roleId: role.id, userId: id, expiresAt: new Date(Math.max(previousEnd, awardedAt + duration)) });
        awarded++;
      }
      if (!awarded) return manual ? 'The winner already has the Champion role from a manual assignment; its settings were not changed.' :
        'Champion role wasn’t awarded: no winners are still in the server.';
      const update = await model.updateOne(matches(guild.id, current), { $set: { timedAwards: [...leases.values()] } });
      if (update.matchedCount !== 1) throw new Error('Champion configuration changed');
      if (retainedEnd && awarded === 1) {
        return `Champion role: <@&${role.id}> · expires <t:${Math.floor(retainedEnd / 1000)}:R>.`;
      }
      return `Champion role: <@&${role.id}> for ${formatDuration(duration)}.`;
    } catch {
      for (const member of added.reverse()) {
        await member.roles.remove(role, 'Undo incomplete Quick Game award').catch(() => {});
      }
      return 'The score is final, but the Champion award may not have completed. Check the role before assigning it manually.';
    }
  }

  return {
    configure: (guild, actor, input) => serial(guild.id, () => configure(guild, actor, input)),
    setDuration: (guild, actor, input) => serial(guild.id, () => setDuration(guild, actor, input)),
    activeAwards,
    removeAward: (guild, actor, target) => serial(guild.id, () => removeAward(guild, actor, target)),
    award: (guild, ids) => serial(guild.id, () => award(guild, ids)),
    settings: async guildId => {
      const config = await find(guildId);
      return { roleId: config?.roleId, durationText: formatDuration(config?.durationMs) };
    },
    expire: guild => serial(guild.id, () => expire(guild)),
    start,
  };
}

export function championSummary(awards, max = 5) {
  if (!awards.length) return 'None';
  const lines = awards.slice(0, max).map(award => `<@${award.userId}> · <@&${award.roleId}> · expires <t:${Math.floor(award.expiresAt / 1000)}:R>`);
  if (awards.length > max) lines.push(`And ${awards.length - max} more.`);
  return lines.join('\n');
}
