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
            '`.setup` or `.bsetup` — Open the dashboard. Choose **Manage Quick Game** to run events from any channel.',
            '`/setup` — Configure regular games, channels, timing, and rewards',
            '`/bsetup` — Configure booster roles, eligibility, rotation, and logs',
            '`.quickgame` — Open Quick Game controls in any server channel (Manage Server)',
            '`.quickgame reward` — Announce a Champion event from anywhere; starts in 60 seconds',
          ].join('\n'),
        },
        {
          name: '🏆 Manage Roles',
          value: 'Use the Quick Game panel to choose a Champion role, set its duration, or manage active awards.',
        },
      );
  } else {
    embed.setDescription('Play games, check your loot, and manage your custom booster role.')
      .addFields(
        {
          name: '🎮 Quick Game and Loot',
          value: [
            '`.qg` — Open the casual play menu in this channel (no role reward)',
            '`.quickgame status` — Check game status, scores, and Champions',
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
