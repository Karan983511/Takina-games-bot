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

1. In any server channel or thread where Takina can post embeds, use `.setup` → **Manage Quick Game**. The full panel opens in that chat. Anyone can see it, and only members with **Manage Server** can use it. Each channel has its own panel for the same server-wide game.
2. In **Game settings**, choose the game channel, a game type (or **Random mix** for five distinct games picked from the ten-game pool), and an optional announcement role. The optional admin channel receives diagnostic notices. Opening a panel elsewhere leaves your settings unchanged.
3. **Preview announcement** shows a preview in the current chat without pinging anyone. **Announce** posts in the configured game channel and starts a one-time 60-second countdown. The same embed updates every five seconds without another ping. **Start now** starts immediately without pinging. **Skip countdown** starts an announced game early. **Cancel game** ends a pending or active game without awarding a Champion.

For a bot-only alert, leave the announcement role unmentionable and give Takina **Mention @everyone, @here, and All Roles** only in the game channel. Takina only allows the configured role in its announcement. If Takina cannot verify the configured Champion role, check **Reward settings** before starting a Champion event.

**Casual games:** Anyone can type `.qg` in a server channel where Takina can post and embed messages, then press **Start game** to play right there. No setup is needed. It starts a random five-round set for fun, without announcements, pings or Champion rewards. Casual starts are limited to one per two minutes, and only one Quick Game can run or count down in the server at a time.

**Control panel:** Members with **Manage Server** can open `.quickgame` in any server channel where Takina can post embeds. This does not move the Champion game channel.

**Champion shortcut:** Members with **Manage Server** can run `.quickgame reward` from any server channel. The event still runs in the configured game channel, with the configured Champion reward. Takina posts a 60-second countdown, pings only the configured role, and starts the first round automatically.

Each round has four answer choices and a 15-second answer window. Each player can submit one answer and earns one point for a correct answer. The public results show the answer and correct/incorrect totals once the round closes; clicks do not create individual replies. Takina breaks ties by fastest correct answers. See **Idle**, **Announced**, **Active**, **Completed**, or **Cancelled** on the admin panel; anyone can use `.quickgame status`. The results appear first, followed by a winner card. Only Champion events ping the winner. Admin confirmations and error details stay out of the game posts.

In **Reward**, choose a cosmetic role below Takina with no server or channel permissions, and set its duration (seven days by default). Reward changes require **Manage Roles**. Each winner keeps the role until their own award expires; winning again can extend it. Changing reward settings never shortens existing awards. **Manage Champions** can remove one bot-awarded role after confirmation. No points means no award.

**Optional fresh puzzles:** Create a key in [Google AI Studio](https://aistudio.google.com/apikey), then add `GEMINI_API_KEY` in Railway → the live Takina service → **Variables**. Do not put the key in Discord, GitHub, or chat. The optional `GEMINI_QUICK_GAME_MODEL` sets the Gemini model. With a key, some Riddle Rush rounds use a short “On This Day” clue based on dated Wikimedia facts; the answer stays tied to the source and the link appears only after the round. Puzzle generation receives no Discord data. With no key, a cold cache, or API failure, all ten local games work normally. This is date-themed trivia, not a live news feed.

Existing game channel, ping role, and Champion settings carry over. The old time-window fields are removed at startup. If you roll back to the previous release, you must configure its weekly schedule again. The bot never replays a countdown, active game, or award after restart. Open a fresh panel with `.setup` → **Manage Quick Game** after a restart. An interrupted launch can briefly keep a server locked against duplicate starts. Regular games keep running in other eligible channels.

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

Members with **Manage Server** can type `.setup` (or `.bsetup`) to post a dashboard everyone in the channel can see. It shows games, the Booster Manager, and a database connection indicator. Games and Boosters open private controls. Quick Game controls are visible to everyone who can read the channel, but only authorized admins can use them. The overview never shows database credentials or member data. `/setup` and `/bsetup` still work normally.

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
