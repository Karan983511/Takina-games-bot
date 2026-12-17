# 🎮 Takina Games Bot

A Discord bot with two modules:

- **🎲 Games** — automatically drops fun mini-games into active channels every few minutes, with a reward-role loot system.
- **🚀 Booster Manager** — lets server boosters create custom roles (and voice channels), with admin controls for eligibility, boundaries, rotation, and logging.

---

## 🎲 Games

| Game | Type | How to Win |
|------|------|------------|
| 🏳️ Flag Guess | Chat | Type the country name first |
| 🔤 Word Backwards | Chat | Type the word in reverse first |
| 🧮 Math Quiz | Chat | Type the correct answer first |
| 🔢 Number Sequence | Chat | Type the next number in the pattern first |
| ⚡ Button Race | Button | Click the button before anyone else |
| 🎨 Color Picker | Button | Click the button matching the shown color |
| 🧠 Trivia | Button | Click the correct multiple-choice answer |
| 🤔 Would You Rather | Button | Everyone votes A or B — results shown after 20s |

> 🎁 **Reward Roles:** Winners have a **1 in 5 (20%)** chance to unlock a role from the server's reward pool. Unlocked roles can be equipped/unequipped anytime with `.loot`. Admins manage the pool from `/setup` → **Reward Roles**.

---

### Fresh rounds without an API key

Trivia can use [Open Trivia DB](https://opentdb.com/api_config.php) ([CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/); formatted and answer choices shuffled). Would You Rather can use [Dumb APIs](https://dumbapis.com/docs/would-you-rather/), and Word Backwards can use the [Google 10,000 English filtered word list](https://github.com/first20hours/google-10000-english). The bot checks and caches usable entries without sending player data, and the built-in lists still work if a source is slow or unavailable. Math Quiz and Number Sequence keep generating puzzles locally; Color Picker, Button Race, and the flag game are unchanged.
### Regular game message cleanup

Takina remembers regular auto-game posts while it is running. Before the next regular game, if it already remembers two, it attempts to delete the oldest and any tracked Would You Rather results from the original channel. A restart clears the in-memory list without deleting posts or scanning history. Quick Game posts are separate.

The bot saves the exact message ID of each newly posted regular game in MongoDB. Before the first regular game after a restart, it fetches only the last recorded post from its original channel and removes it if it still belongs to Takina and is not pinned. This requires no command or Railway setting. It does not read older channel history, touch posts made before tracking was enabled, or track reward-role announcements or Quick Game. The usual two-post cleanup during play is unchanged.

### Quick Game

Open `.setup` → **Manage Quick Game** and choose the event channel, optional ping role, Champion role and duration. Tap **Set day & time window**, choose the day, then use the hour and minute dropdowns for **Earliest start** and **Latest start**. Tap **Use fixed time** to remove the latest time, or **Time zone** to change your current zone. Tap **Save schedule**. Changes and confirmations update the same private setup message. An earliest and latest time on the same day create a window: Takina picks and saves one random start time each week. With no latest time, the start time is fixed. Enable weekly start only when ready. Takina posts the rules and reward 60 seconds before the start and pings only the selected notification role. Manual starts don’t ping. A missed announcement isn’t sent late. For a bot-only ping, keep the role unmentionable and allow the role-mention permission for Takina in that event channel only. A completed event posts one gold results card in the event channel with the winner, scores, reward and final answer.

In your event text channel, type `.quickgame start` (requires **Manage Server**). Takina immediately posts three scored rounds chosen from ten Quick Game–only games: Emoji Decoder, Odd One Out, Memory Flash, Anagram Dash, Spot the Double, Count It, Alphabet Race, Missing Letter, Riddle Rush, and Phrase Match. Each gives 15 seconds to answer, with a short break in between. Each round has four buttons. Phrase Match keeps the phrase visible while you pick its meaning. In Missing Letter, all four words fit the blank, so use the clue to choose the right one. Everyone can answer every round, and each correct answer earns one point. Use `.quickgame status` to see the score, current Champions and their expiry times, and the next scheduled start, or `.quickgame stop` in the same channel to end early.

Quick Game doesn't edit `/setup` settings or grant regular-game reward roles. To award a temporary Champion role, a moderator with **Manage Roles** can type `.quickgame role ROLE_ID`. Use a non-mentionable cosmetic role below Takina with no server or channel permissions. The highest scorer wins. Ties go to the player with the shortest total time on correct answers, then to the earlier answers for exact ties. There is one winner per event, but several winners can hold the role at once. Each timer starts when the role is earned and defaults to seven days. With **Manage Roles**, use `.quickgame duration 24h` or `.quickgame duration 7d` to choose a duration for future awards; `.quickgame duration default` restores seven days. Changing the setting never cuts an existing award short. A repeat win can extend that person's timer. Timers and announced starts are saved across restarts. If nobody scores, no new award is made. Use `.quickgame role off` to stop future automatic awards; already timed awards still expire. A role awarded manually before setup is not tracked automatically. To end one bot-awarded Champion timer early, open **Manage Quick Game → Manage Champions**, select the holder and confirm. You need Manage Roles and must be able to manage the selected role and member. Other winners are unaffected. Normal auto-games continue in other eligible channels; Takina skips the Quick Game channel until the event ends. One Quick Game can run per server. A bot restart ends the session.

## 🚀 Booster Manager

Eligible members (boosters, or a custom eligibility role) can create their own custom role — and optionally a personal voice channel — with a guided setup wizard. Admins control the whole system from `/bsetup`.

**Member commands** (message-based, `.` prefix):

| Command | Description |
|---------|-------------|
| `.help` | Opens Members help. Use the one button to switch between Members and Admins in the same message. Opening the Admins guide does not grant command permissions. |
| `.role setup` | Create or edit your custom role (name, color, icon) |
| `.role info` | View your role's details and who it's shared with |
| `.role overview` | See all active custom roles and the next rotation time |
| `.role give @user` | Share your role with another member |
| `.role remove @user` | Remove a member from your role |
| `.role manage` | Manage a role shared with you (hide, unhide, or remove yourself) |
| `.role reset` | Reset your role to default name/color/icon (keeps the role) |
| `.role delete` | Permanently delete your custom role |
| `.loot` | View and equip/unequip your unlocked reward roles |

**Admin command:** `/bsetup` — a section-based dashboard covering:
- **Overview** — active/inactive role counts, current config at a glance
- **Features** — toggle custom roles / custom VCs on or off
- **Eligibility Role** — restrict role creation to a specific role instead of "must be boosting"
- **Boundaries** — set the upper/lower role position custom roles are created between
- **Rotation** — featured-role voting and auto-rotation schedule (hourly/daily/weekly/monthly/custom)
- **Logging** — audit log channel for role/VC actions
- **Data Retention** — how long inactive roles are kept before cleanup
- **Link Role** — manually link an existing Discord role to a member as their "custom role"
- **System** — general status info

Custom roles automatically deactivate (and can be restored) if a member stops boosting or loses eligibility, and are cleaned up permanently after the configured retention window.

---

## 🚀 Setup

### 1. Create a Discord Application

1. Go to [discord.com/developers/applications](https://discord.com/developers/applications)
2. Click **New Application** → name it "Takina Games"
3. Go to **Bot** → Click **Add Bot**
4. Under **Privileged Gateway Intents**, enable:
   - **Server Members Intent**
   - **Message Content Intent**
5. Copy your **Bot Token**

### 2. Invite the Bot

Build an invite URL with these permissions:
- Send Messages
- Embed Links
- Read Message History
- Use Application Commands
- Manage Roles *(needed for reward roles and custom booster roles)*
- Manage Channels *(needed for custom booster voice channels)*
- Connect / Move Members *(needed for custom booster voice channels)*

Or use the OAuth2 URL Generator in the Dev Portal with scopes: `bot` + `applications.commands`

### 3. Set Up a MongoDB Database

The bot requires MongoDB — it's no longer optional. All guild config, booster roles/VCs, votes, and audit logs are stored there. A free [MongoDB Atlas](https://www.mongodb.com/atlas) cluster works fine.

### 4. Install & Run

```bash
# Clone / download this project
cd Takina-games-bot

# Install dependencies
npm install

# Copy .env.example and fill in your values
cp .env.example .env
```

Edit `.env`:
```env
DISCORD_TOKEN=your_bot_token_here
CLIENT_ID=your_application_id_here
MONGODB_URI=your_mongodb_connection_string_here

# Optional: set your server ID for instant command registration during development
GUILD_ID=your_server_id_here

# Optional: error | warn | info | debug
LOG_LEVEL=info
```

```bash
# Start the bot
npm start
```

The bot will refuse to start if `DISCORD_TOKEN`, `CLIENT_ID`, or `MONGODB_URI` are missing.

---

## ⚙️ Setup Dashboard (`.setup`)

Members with **Manage Server** can type `.setup` (or `.bsetup`) to post a dashboard everyone in the channel can see. It shows games, the Booster Manager, and a database connection indicator. The buttons open private admin controls; the overview never shows database credentials or member data. `/setup` and `/bsetup` still work normally.

## ⚙️ Games Configuration (`/setup`)

`/setup` opens a button/panel-based dashboard (no subcommands to memorize). You need **Manage Server** permission to use it. From the panel you can:

- Enable/disable auto-games
- Set the game interval (min/max minutes between drops)
- Restrict games to specific channels, or allow any active channel
- Manage the reward role pool
- Toggle individual games on/off

---

## 📁 Project Structure

| Path | What's there |
|------|--------------|
| `index.js` | Compatibility entry point for hosts running `node index.js` |
| `src/app.js` | Main entry point used by `npm start` |
| `src/commands/` | The `/setup` and `/bsetup` dashboards |
| `src/events/` | Discord events, including command and button routing |
| `src/games/` | Mini-games and the game registry |
| `src/handlers/` | Command/event loading and the auto-game scheduler |
| `src/services/configService.js` | Game settings and reward collections stored in MongoDB |
| `src/booster/` | Booster roles, voice channels, rotation, and related MongoDB models |
| `test/` | Offline startup and mini-game checks |

Run `npm test` after installing dependencies. The tests don't connect to Discord or MongoDB.

---

## 🔧 Adding New Games

1. Create `src/games/yourGame.js` — export `buildYourGame()`, `buildYourEmbed()`, etc.
2. Register it in `src/games/index.js` under `TEXT_GAMES` or `BUTTON_GAMES`.
3. Add its label to `GAME_LABELS` in `src/commands/setup.js` and add its default setting in `src/services/configService.js`.
4. Update the game list in `test/smoke.test.js` and run `npm test`.

---

## 📝 Notes

- **MongoDB required** — used for guild config, games data, and everything in the booster module. The bot won't start without `MONGODB_URI`.
- The bot tracks recent channel activity. If no channels have been active in 30 minutes, it picks any text channel at random.
- Games time out after 20–30 seconds if nobody answers.
- The WYR game is the only non-competitive one — everyone can vote and results are shown after 20 seconds.
- Only one game runs at a time per server.
- Custom booster roles/VCs are automatically deactivated (not deleted) when a member stops boosting or loses eligibility, and permanently cleaned up after the configured retention period.
- Booster module commands use a `.` prefix (e.g. `.role setup`, `.loot`) rather than slash commands, except for admin config (`/bsetup`).
