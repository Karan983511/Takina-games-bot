import mongoose from 'mongoose';
import { ChannelType, PermissionFlagsBits } from 'discord.js';

const schema = new mongoose.Schema({
  guildId: { type: String, required: true, unique: true },
  enabled: { type: Boolean, default: false },
  channelId: String,
  pingRoleId: String,
  weekday: String,
  time: String,
  timeZone: String,
  lastSlot: String,
}, { timestamps: true });
export const GameNightSchedule = mongoose.model('GameNightSchedule', schema);

const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const names = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
export function parseWeekly(weekday, time, timeZone) {
  const day = weekday.trim().toLowerCase();
  const index = days.findIndex((abbr, i) => [abbr.toLowerCase(), names[i].toLowerCase()].includes(day));
  time = time.trim();
  timeZone = timeZone.trim();
  if (index < 0 || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time) || !timeZone) return null;
  try {
    timeZone = new Intl.DateTimeFormat('en', { timeZone }).resolvedOptions().timeZone;
  } catch { return null; }
  return { weekday: days[index], time, timeZone };
}

export function weeklySlot(settings, now) {
  if (!settings.enabled || !settings.weekday || !settings.time || !settings.timeZone) return null;
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
    timeZone: settings.timeZone, year: 'numeric', month: '2-digit', day: '2-digit', weekday: 'short',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(now).map(({ type, value }) => [type, value]));
  if (parts.weekday !== settings.weekday) return null;
  const [hour, minute] = settings.time.split(':').map(Number);
  const difference = Number(parts.hour) * 60 + Number(parts.minute) - hour * 60 - minute;
  // Never wake the server long after a missed event. Persist the local date for deduplication.
  return difference >= 0 && difference < 10 ? `${parts.year}-${parts.month}-${parts.day}` : null;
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

export function createNightSchedule({ model = GameNightSchedule, now = () => new Date(), setIntervalFn = setInterval } = {}) {
  let timer;
  let checking = false;
  const settings = async guildId => (await model.findOne({ guildId }).lean()) ?? {};
  const save = (guildId, patch) => model.updateOne({ guildId }, { $set: patch }, { upsert: true });
  async function tick(client, gameNight) {
    if (checking || client.isReady?.() === false) return;
    checking = true;
    try {
      for (const guild of client.guilds.cache.values()) {
        if (guild.available === false) continue;
        try {
          const config = await settings(guild.id);
          const slot = weeklySlot(config, now());
          if (!slot || config.lastSlot === slot || gameNight.hasSession(guild.id)) continue;
          const channel = guild.channels.cache.get(config.channelId);
          if (!canHostNight(guild, channel) || client.scheduler.isChannelBusy(guild.id, channel.id)) continue;
          const claim = await model.updateOne({
            guildId: guild.id, lastSlot: { $ne: slot }, enabled: true, channelId: config.channelId,
            weekday: config.weekday, time: config.time, timeZone: config.timeZone,
            pingRoleId: config.pingRoleId ?? null,
          }, { $set: { lastSlot: slot } });
          if (claim.modifiedCount !== 1) continue;
          const pingRole = guild.roles.cache.get(config.pingRoleId);
          await gameNight.startNight(guild, channel, {
            ...config, pingRoleId: canPingNight(guild, pingRole, channel) ? pingRole.id : null,
          });
        } catch (error) {
          console.warn('[GameNight] Weekly start check failed.', error.code ?? error.name);
        }
      }
    } finally { checking = false; }
  }
  function start(client, gameNight) {
    if (timer) return;
    timer = setIntervalFn(() => void tick(client, gameNight), 20_000);
    timer?.unref?.();
    void tick(client, gameNight);
  }
  return { settings, save, tick, start };
}
