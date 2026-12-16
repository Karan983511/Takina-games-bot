# Run and test Takina

## Set up a private test copy on Railway

1. Use a **separate Railway project**, a **separate Discord bot**, and an empty **test database**. Invite that bot only to the private test server (for example, Index). Do not use the live bot's token or copy the live database.
2. In [Discord Developer Portal](https://discord.com/developers/applications), open the test application (or create one if needed). Enable **Server Members Intent** and **Message Content Intent** on its Bot page. Install it to the test server with the `bot` and `applications.commands` scopes. It needs to view test channels, send messages, embed links, read message history, and attach files for previews. For the role tests, give it **Manage Roles** and put its bot role above the roles it should manage. Don't give it Administrator.
3. Create a new, empty Railway service. In **Settings → Source**, connect this repository and choose the test branch from the **branch dropdown**. Leave **Root Directory** empty or `/`. It is a folder field, not a branch field. Keep the service private; this Discord bot does not serve a website.
4. Add the variables below in that test service's **Variables** tab. Deploy with `npm start` if a custom start command is needed. In **Deployments**, confirm the commit is from the test branch before testing Discord commands.

[Railway branch guide](https://docs.railway.com/deployments/github-autodeploys) · [Discord intents guide](https://support-dev.discord.com/hc/en-us/articles/6207308062871-What-are-Privileged-Intents)

| Variable | Put this in Railway | Required? |
|---|---|---|
| `DISCORD_TOKEN` | Token for the **test bot**. Keep it secret. | Yes |
| `CLIENT_ID` | The test bot's **Application ID** in Discord Developer Portal → General Information. | Yes |
| `MONGODB_URI` | Connection string for the **empty test database**. Keep it secret. | Yes |
| `GUILD_ID` | The **private test server's ID** (Discord calls a server a guild). It tells Takina where to register slash commands. It does **not** stop Takina from acting in other servers, so only invite the test bot to this server. | For testing |
| `LOG_LEVEL` | Keep `info` unless troubleshooting. This controls the Booster Manager logger. | No |

Don't paste either secret into Discord, GitHub, or chat. A bot token and Discord account password are different things.

### Using MongoDB Atlas

In your own Atlas account, create a separate project and an [Atlas Free cluster](https://www.mongodb.com/docs/atlas/tutorial/deploy-free-tier-cluster/). Create a database user with read/write access to the test database only. From **Connect → Drivers**, copy the connection string, give it the database name `takina_test`, replace the password placeholder (URL-encode special characters), and set it as `MONGODB_URI` in Railway. In Atlas, allow the Railway service's outbound IP(s); allowlisting your laptop alone will not let Railway connect. If you don't have a fixed Railway outbound IP, use an isolated MongoDB service inside the separate Railway test project instead of opening Atlas to the whole internet. Check Railway usage before provisioning extra services.

[Atlas connection guide](https://www.mongodb.com/docs/atlas/driver-connection/) · [Railway outbound IPs](https://docs.railway.com/networking/static-outbound-ips)

## What the bot does

- **Startup:** `npm start` starts `src/app.js`. It checks the variables, connects to MongoDB, starts the booster services, loads the commands and event handlers, and signs in to Discord. The ready event registers slash commands and starts game timers. Running `npm run check:setup` only checks the variable format; it doesn't log in anywhere.
- **Games:** `/setup` controls which games run, their timing, eligible channels, and the reward-role pool. The scheduler prefers recently active text channels unless you set an explicit channel list. Each game in `src/games/` builds its own question and checks responses. Winners have a chance to unlock a reward role; `.loot` shows and equips unlocked roles. MongoDB keeps settings and collections; an in-progress game is held in memory and isn't resumed after restart.
- **Booster roles:** `/bsetup` controls who qualifies, where roles go in the server's role list, role sharing, rotation, logging, and retention. `.role setup` opens the member wizard for name, color, and icon. Server member events handle changes in eligibility, and background jobs handle rotation and expired records. Some old voice-channel/vote handlers remain in the code, but the current `/bsetup` does not expose those features as a normal setup flow.
- **Permissions:** Discord role order still applies. For test roles, put the upper and lower boundary below Takina's bot role. Use a non-admin test member with a temporary eligibility role to confirm that the member flow works.

## Private-server checks before merging

- Confirm Railway logs show MongoDB connected, the correct bot logged in, and slash commands registered to the test server. If the app reports missing variables, fix them before redeploying.
- Open `/setup` and `/bsetup` as a test admin. Set a dedicated game channel so the bot only posts there and limit the enabled games to one text game and one button game at first. Try a correct answer, a wrong answer, and a timeout. Confirm `.loot` opens; a reward isn't guaranteed on any one win.
- In `/bsetup`, choose an eligibility role and test boundaries. As the eligible test member, create and edit a role, check `.role info`, and test role sharing with a consenting test member. Check that an ineligible non-admin cannot create a role. Test any removal, rotation, or retention changes with disposable test roles only.
- Change a test setting, restart the service, and check that it persisted. If `.role setup` or image previews fail with a `canvas` error, save the relevant build/runtime log with secrets removed. This workflow still uses the existing native Canvas dependency.
- Stop the test service when done. Don't merge or deploy the live bot until the private checks pass.
