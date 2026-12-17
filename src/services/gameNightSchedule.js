import mongoose from 'mongoose';
import { ChannelType, PermissionFlagsBits } from 'discord.js';
import { quickCard } from '../games/quickGameCards.js';
import { QUICK_GAME_ANSWER_SECONDS } from '../games/nightGames.js';

const schema = new mongoose.Schema({
  guildId: { type: String, required: true, unique: true },
  enabled: { type: Boolean, default: false },
  channelId: String,
  pingRoleId: String,
  weekday: String,
  time: String,
  endTime: String,
  timeZone: String,
  lastSlot: String,
  nextDate: String,
  nextAt: Number,
  nextPhase: String,
}, { timestamps: true });
export const GameNightSchedule = mongoose.model('GameNightSchedule', schema);

const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const names = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MINUTE = 60_000;
const DAY = 86_400_000;
const GRACE = 15_000;
const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/;
const minuteOf = value => {
  const [h, m] = value.split(':').map(Number);
  return h * 60 + m;
};
const timeParts = (fmt, date) => Object.fromEntries(fmt.formatToParts(date).map(({ type, value }) => [type, value]));
const localEpoch = p => Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour), Number(p.minute));
export const discordTime = ms => `<t:${Math.floor(ms / 1000)}:R>`;

export function parseWeekly(weekday, time, timeZone, endTime = '') {
  const day = weekday.trim().toLowerCase();
  const index = days.findIndex((abbr, i) => [abbr.toLowerCase(), names[i].toLowerCase()].includes(day));
  time = time.trim();
  timeZone = timeZone.trim();
  endTime = endTime.trim();
  if (index < 0 || !CLOCK.test(time) || !timeZone ||
      (endTime && (!CLOCK.test(endTime) || minuteOf(endTime) <= minuteOf(time)))) return null;
  try {
    timeZone = new Intl.DateTimeFormat('en', { timeZone }).resolvedOptions().timeZone;
  } catch { return null; }
  return { weekday: days[index], time, timeZone, endTime: endTime || null };
}

export function chooseWeeklyStart(config, now, random = Math.random) {
  if (!config.enabled || !config.channelId) return null;
  now = +now;
  const keys = parseWeekly(config.weekday ?? '', config.time ?? '', config.timeZone ?? '', config.endTime ?? '');
  if (!keys) return null;
  const fmt = new Intl.DateTimeFormat('en-GB', {
    timeZone: keys.timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  });
  const p = timeParts(fmt, now);
  const today = Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day));
  const firstDay = (days.indexOf(keys.weekday) - new Date(today).getUTCDay() + 7) % 7;
  const firstMinute = minuteOf(keys.time);
  const lastMinute = keys.endTime ? minuteOf(keys.endTime) : firstMinute;
  for (let i = firstDay; i <= firstDay + 14; i += 7) {
    const date = today + i * DAY;
    const nextDate = new Date(date).toISOString().slice(0, 10);
    if (nextDate <= (config.lastSlot ?? '')) continue;
    // Sample both sides of the date to handle a local daylight-saving transition.
    const offsets = new Set([-DAY, 0, DAY].map(delta => localEpoch(timeParts(fmt, date + delta)) - date - delta));
    const options = [];
    for (let minute = firstMinute; minute <= lastMinute; minute++) {
      const local = date + minute * MINUTE;
      const actual = [...offsets].map(offset => local - offset)
        .filter(ts => ts >= now + MINUTE && localEpoch(timeParts(fmt, ts)) === local)
        .sort((a, b) => a - b)[0];
      if (actual !== undefined) options.push(actual);
    }
    if (options.length) return { nextDate, nextAt: options[Math.min(options.length - 1, Math.floor(random() * options.length))], nextPhase: 'planned' };
  }
  return null;
}

export function canHostNight(guild, channel) {
  return Boolean(channel?.type === ChannelType.GuildText && channel.permissionsFor(guild.members.me)?.has([
    PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.EmbedLinks,
  ]));
}

export function canPingNight(guild, role, channel) {
  if (!role || role.id === guild.id || role.managed) return false;
  // Discord also permits an unmentionable role if the bot can mention roles in this channel.
  return role.mentionable || Boolean(channel?.permissionsFor(guild.members.me)?.has(PermissionFlagsBits.MentionEveryone));
}

const clearPlan = { nextDate: null, nextAt: null, nextPhase: null };
const noMentions = { parse: [] };
export function createNightSchedule({
  model = GameNightSchedule, now = () => new Date(), random = Math.random,
  setIntervalFn = setInterval, setTimeoutFn = setTimeout,
} = {}) {
  let timer;
  let checking = false;
  const pendingChannels = new Map();
  const scheduledChecks = new Map();
  const settings = async guildId => (await model.findOne({ guildId }).lean()) ?? {};
  async function save(guildId, patch) {
    const result = await model.updateOne({ guildId }, { $set: { ...patch, ...clearPlan } }, { upsert: true });
    pendingChannels.delete(guildId);
    return result;
  }
  const planFilter = (guildId, config) => ({
    guildId, enabled: true, channelId: config.channelId, weekday: config.weekday,
    time: config.time, endTime: config.endTime ?? null, timeZone: config.timeZone,
    pingRoleId: config.pingRoleId ?? null, nextAt: config.nextAt ?? null,
    nextPhase: config.nextPhase ?? null, lastSlot: config.lastSlot ?? null,
  });
  const change = async (guildId, cfg, values) =>
    (await model.updateOne(planFilter(guildId, cfg), { $set: values })).modifiedCount === 1;

  async function ensurePlan(guildId, cfg, clock) {
    if (!cfg.enabled || !cfg.channelId) return cfg;
    if (cfg.nextAt && clock <= cfg.nextAt + GRACE) return cfg;
    if (cfg.nextAt) {
      const expired = { ...clearPlan, lastSlot: cfg.nextDate };
      if (!await change(guildId, cfg, expired)) return settings(guildId);
      cfg = { ...cfg, ...expired };
    }
    const next = chooseWeeklyStart(cfg, clock, random);
    if (!next) return cfg;
    return await change(guildId, cfg, next) ? { ...cfg, ...next } : settings(guildId);
  }

  async function nextFor(guildId) {
    const cfg = await ensurePlan(guildId, await settings(guildId), +now());
    return cfg.enabled && cfg.nextAt ? { startsAt: cfg.nextAt, channelId: cfg.channelId, announced: cfg.nextPhase === 'sent' } : null;
  }

  async function handleGuild(client, gameNight, guild) {
    let clock = +now();
    const cfg = await ensurePlan(guild.id, await settings(guild.id), clock);
    if (!cfg.enabled || !cfg.nextAt) {
      pendingChannels.delete(guild.id);
      return;
    }
    const channel = guild.channels.cache.get(cfg.channelId);
    const hostable = canHostNight(guild, channel);
    const busy = gameNight.hasSession(guild.id) || (hostable && client.scheduler.isChannelBusy(guild.id, channel.id));
    if (cfg.nextPhase === 'sent') {
      pendingChannels.set(guild.id, cfg.channelId);
      if (clock < cfg.nextAt) {
        wakeFor(client, gameNight, guild.id, cfg.nextAt);
        return;
      }
      pendingChannels.delete(guild.id);
      if (!await change(guild.id, cfg, clearPlan)) return;
      if (hostable && !busy) {
        const error = await gameNight.startNight(guild, channel, { ...cfg, pingRoleId: null });
        if (error) await channel.send({ embeds: [quickCard('Quick Game postponed', 'Check `.quickgame status` for the next start.')], allowedMentions: noMentions });
      } else if (hostable) {
        await channel.send({ embeds: [quickCard('Quick Game postponed', 'A game is already running here. Check `.quickgame status` for the next start.')], allowedMentions: noMentions });
      }
      return;
    }
    if (cfg.nextPhase !== 'planned') return; // A claimed but unconfirmed ping is never sent twice.
    pendingChannels.delete(guild.id);
    if (clock < cfg.nextAt - MINUTE || clock >= cfg.nextAt || !hostable || busy) return;
    const reward = await gameNight.champion.settings(guild.id);
    const rewardRole = reward.roleId ? guild.roles.cache.get(reward.roleId) : null;
    const ping = guild.roles.cache.get(cfg.pingRoleId);
    const mention = canPingNight(guild, ping, channel) && ping.id !== rewardRole?.id ? ping.id : null;
    clock = +now();
    if (clock >= cfg.nextAt) return;
    const announcedStart = Math.ceil((clock + MINUTE) / 1000) * 1000;
    const claim = { nextPhase: 'sending', nextAt: announcedStart, lastSlot: cfg.nextDate };
    if (!await change(guild.id, cfg, claim)) return;
    pendingChannels.set(guild.id, cfg.channelId);
    try {
      const rewardText = rewardRole ? `Champion reward: <@&${rewardRole.id}> · ${reward.durationText ?? '7d'}.` :
        'No Champion role is configured for this event.';
      const msg = await channel.send({
        ...(mention ? { content: `<@&${mention}>` } : {}),
        embeds: [quickCard('⏳ Quick Game starts in 60 seconds', `Get ready in <#${channel.id}>.`).addFields(
          { name: 'Starts', value: discordTime(announcedStart) },
          { name: 'How to play', value: `Three rounds, four choices each, ${QUICK_GAME_ANSWER_SECONDS} seconds to answer. One point per correct answer; fastest correct answers break ties.` },
          { name: '🏆 Reward', value: rewardText },
        )],
        allowedMentions: mention ? { parse: [], roles: [mention] } : noMentions,
      });
      const startsAt = Math.max(announcedStart, (msg?.createdTimestamp ?? +now()) + MINUTE);
      if (await change(guild.id, { ...cfg, ...claim }, { nextPhase: 'sent', nextAt: startsAt })) {
        wakeFor(client, gameNight, guild.id, startsAt);
      } else pendingChannels.delete(guild.id);
    } catch (error) {
      pendingChannels.delete(guild.id);
      await change(guild.id, { ...cfg, ...claim }, clearPlan);
      throw error;
    }
  }

  async function tick(client, gameNight) {
    if (checking || client.isReady?.() === false) return;
    checking = true;
    try {
      for (const guild of client.guilds.cache.values()) {
        if (guild.available === false) continue;
        try {
          await handleGuild(client, gameNight, guild);
        } catch (error) {
          console.warn('[GameNight] Weekly start check failed.', error.code ?? error.name);
        }
      }
    } finally { checking = false; }
  }
  function wakeFor(client, gameNight, guildId, timestamp) {
    if (scheduledChecks.get(guildId) === timestamp) return;
    scheduledChecks.set(guildId, timestamp);
    const wake = setTimeoutFn(() => {
      if (scheduledChecks.get(guildId) !== timestamp) return;
      scheduledChecks.delete(guildId);
      void tick(client, gameNight);
    }, Math.max(0, timestamp - +now()));
    wake?.unref?.();
  }
  function start(client, gameNight) {
    if (timer) return;
    timer = setIntervalFn(() => void tick(client, gameNight), 5000);
    timer?.unref?.();
    void tick(client, gameNight);
  }
  return { settings, save, tick, start, nextFor, isPendingInChannel: (id, channel) => pendingChannels.get(id) === channel };
}
