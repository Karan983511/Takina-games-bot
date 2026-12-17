import { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder } from 'discord.js';

const ADMIN_BUTTON = 'takina_help_admins';
const MEMBERS_BUTTON = 'takina_help_members';

export function helpButtonPage(customId) {
  if (customId === ADMIN_BUTTON) return 'admins';
  if (customId === MEMBERS_BUTTON) return 'members';
  return null;
}

export function helpPage(page = 'members') {
  const admin = page === 'admins';
  const embed = new EmbedBuilder()
    .setColor(0xF47FFF)
    .setTitle(admin ? '📖 Takina Help · Admins' : '📖 Takina Help · Members');
  if (admin) {
    embed.setDescription('This page lists admin commands. The commands still check your server permissions.')
      .addFields(
        {
          name: '⚙️ Manage Server',
          value: [
            '`.setup` or `.bsetup` — Open the setup dashboard',
            '`/setup` — Configure regular games, channels, timing, and rewards',
            '`/bsetup` — Configure booster roles, eligibility, rotation, and logs',
            '`.quickgame start` — Start three Quick Game rounds picked from ten games',
            '`.quickgame stop` — End the event early',
          ].join('\n'),
        },
        {
          name: '🏆 Manage Roles',
          value: [
            '`.quickgame role ROLE_ID` — Choose the Champion role',
            '`.quickgame role off` — Turn off future Champion awards',
            '`.quickgame duration 24h` or `.quickgame duration 7d` — Set how long awards last',
            '`.quickgame duration default` — Set future awards back to 7 days',
          ].join('\n'),
        },
      );
  } else {
    embed.setDescription('Play games, check your loot, and manage your custom booster role.')
      .addFields(
        {
          name: '🎮 Quick Game and Loot',
          value: [
            '`.quickgame status` — Check the score and next automatic start',
            'Everyone can answer each round. Each correct answer earns a point.',
            '`.loot` — View and equip or unequip your unlocked reward roles',
          ].join('\n'),
        },
        {
          name: '🎨 Custom Role Commands',
          value: [
            '`.role setup` — Create or edit your custom booster role',
            '`.role info` — View your role’s name, color, icon, and sharing',
            '`.role overview` — See active custom roles and the next rotation',
            '`.role give @user` — Share your role with another member',
            '`.role remove @user` — Stop sharing your role with a member',
            '`.role manage` — Hide, unhide, or leave a role shared with you',
            '`.role reset` — Restore your role’s default settings',
            '`.role delete` — Permanently delete your custom role',
          ].join('\n'),
        },
      )
      .setFooter({ text: 'Custom roles are available to eligible members only.' });
  }

  const toggle = new ButtonBuilder()
    .setCustomId(admin ? MEMBERS_BUTTON : ADMIN_BUTTON)
    .setLabel(admin ? 'Member help' : 'Admin help')
    .setStyle(ButtonStyle.Secondary);
  return {
    embeds: [embed],
    components: [new ActionRowBuilder().addComponents(toggle)],
    allowedMentions: { parse: [] },
  };
}
