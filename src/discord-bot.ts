import {
  Client,
  GatewayIntentBits,
  REST,
  Routes,
  SlashCommandBuilder,
  EmbedBuilder,
  CommandInteraction,
  TextChannel,
} from "discord.js";
import {
  getLeaderboardPlayers,
  addLeaderboardPlayer,
  updateLeaderboardPlayer,
  deleteLeaderboardPlayer,
  getScheduleGames,
  addScheduleGame,
  deleteScheduleGame,
  getChampions,
  findPlayerByName,
  removePointsFromPlayer,
  getScheduleGameById,
} from "./db";
import { invokeLLM } from "./_core/llm";

const DISCORD_BOT_TOKEN = process.env.DISCORD_BOT_TOKEN;
const DISCORD_CLIENT_ID = process.env.DISCORD_CLIENT_ID;

// Brave Search API credentials
const BRAVE_SEARCH_API_KEY = "BSAF4TluqD0wtXG6y-Dnkqej4nWRTPH";
const BRAVE_SEARCH_API_URL = "https://api.search.brave.com/res/v1/web/search";

if (!DISCORD_BOT_TOKEN) {
  console.warn("[Discord Bot] DISCORD_BOT_TOKEN not set, bot will not start");
}

if (!DISCORD_CLIENT_ID) {
  console.warn("[Discord Bot] DISCORD_CLIENT_ID not set, bot will not start");
}

// Define slash commands
const commands = [
  new SlashCommandBuilder()
    .setName("leaderboard")
    .setDescription("Display the current leaderboard"),

  new SlashCommandBuilder()
    .setName("schedule")
    .setDescription("Display upcoming scheduled games"),

  new SlashCommandBuilder()
    .setName("addplayer")
    .addStringOption((option) =>
      option
        .setName("name")
        .setDescription("Player name")
        .setRequired(true)
    )
    .addIntegerOption((option) =>
      option
        .setName("points")
        .setDescription("Initial points")
        .setRequired(true)
    )
    .setDescription("Add a new player to the leaderboard"),

  new SlashCommandBuilder()
    .setName("addpoints")
    .addStringOption((option) =>
      option
        .setName("name")
        .setDescription("Player name")
        .setRequired(true)
    )
    .addIntegerOption((option) =>
      option
        .setName("points")
        .setDescription("Points to add")
        .setRequired(true)
    )
    .setDescription("Add points to a player"),

  new SlashCommandBuilder()
    .setName("removeplayer")
    .addStringOption((option) =>
      option
        .setName("name")
        .setDescription("Player name")
        .setRequired(true)
    )
    .setDescription("Remove a player from the leaderboard"),

  new SlashCommandBuilder()
    .setName("addgame")
    .addStringOption((option) =>
      option
        .setName("title")
        .setDescription("Game title")
        .setRequired(true)
    )
    .addStringOption((option) =>
      option
        .setName("date")
        .setDescription("Game date (e.g., 6/31/2026)")
        .setRequired(true)
    )
    .addStringOption((option) =>
      option
        .setName("time")
        .setDescription("Game time (e.g., 12:30pm)")
        .setRequired(true)
    )
    .addStringOption((option) =>
      option
        .setName("buy_in")
        .setDescription("Buy-in amount (e.g., $10)")
        .setRequired(true)
    )
    .addStringOption((option) =>
      option
        .setName("game_type")
        .setDescription("Game type (e.g., freeroll, tournament)")
        .setRequired(true)
    )
    .addStringOption((option) =>
      option
        .setName("description")
        .setDescription("Optional description")
        .setRequired(false)
    )
    .setDescription("Add a game to the schedule"),

  new SlashCommandBuilder()
    .setName("ask")
    .addStringOption((option) =>
      option
        .setName("question")
        .setDescription("Ask the Oracle a question")
        .setRequired(true)
    )
    .setDescription("Ask the Oracle a question"),

  new SlashCommandBuilder()
    .setName("help")
    .setDescription("Show available commands"),

  new SlashCommandBuilder()
    .setName("removepoints")
    .addStringOption((option) =>
      option
        .setName("name")
        .setDescription("Player name")
        .setRequired(true)
    )
    .addIntegerOption((option) =>
      option
        .setName("points")
        .setDescription("Points to remove")
        .setRequired(true)
    )
    .setDescription("Remove points from a player"),

  new SlashCommandBuilder()
    .setName("removegame")
    .addIntegerOption((option) =>
      option
        .setName("id")
        .setDescription("Game ID")
        .setRequired(true)
    )
    .setDescription("Remove a game from the schedule"),

  new SlashCommandBuilder()
    .setName("epicchamps")
    .setDescription("Display E.P.I.C. season champions"),

  new SlashCommandBuilder()
    .setName("roast")
    .addUserOption((option) =>
      option
        .setName("user")
        .setDescription("User to roast")
        .setRequired(true)
    )
    .setDescription("Generate a savage roast of a user"),

  new SlashCommandBuilder()
    .setName("convert")
    .addNumberOption((option) =>
      option
        .setName("amount")
        .setDescription("Amount to convert")
        .setRequired(true)
    )
    .addStringOption((option) =>
      option
        .setName("from")
        .setDescription("From currency (e.g., USD, BTC, SOL)")
        .setRequired(true)
    )
    .addStringOption((option) =>
      option
        .setName("to")
        .setDescription("To currency (e.g., USD, EUR, BTC)")
        .setRequired(true)
    )
    .setDescription("Convert between fiat and crypto currencies"),

  new SlashCommandBuilder()
    .setName("price")
    .addStringOption((option) =>
      option
        .setName("coin")
        .setDescription("Coin name or symbol (e.g., sol, bitcoin, eth)")
        .setRequired(true)
    )
    .setDescription("Get current price, 24h change, and market cap for a crypto coin"),
];

const MESSAGE_DEDUP_TIMEOUT_MS = 60000; // 60 seconds
const processedMessages = new Map<string, number>();
let cleanupInterval: NodeJS.Timeout | null = null;

function startCleanupInterval() {
  if (cleanupInterval) {
    return; // Already running
  }

  cleanupInterval = setInterval(() => {
    const now = Date.now();
    const cutoffTime = now - MESSAGE_DEDUP_TIMEOUT_MS;

    let cleanupCount = 0;
    for (const [messageId, timestamp] of processedMessages.entries()) {
      if (timestamp < cutoffTime) {
        processedMessages.delete(messageId);
        cleanupCount++;
      }
    }

    if (cleanupCount > 0) {
      console.log(
        `[Discord Bot] Cleanup: removed ${cleanupCount} processed message IDs`
      );
    }
  }, 60000); // Run every 60 seconds
}

function stopCleanupInterval() {
  if (cleanupInterval) {
    clearInterval(cleanupInterval);
    cleanupInterval = null;
  }
}

export function generateBotInviteUrl(): string {
  const clientId = DISCORD_CLIENT_ID;
  if (!clientId) {
    throw new Error("DISCORD_CLIENT_ID is not set");
  }

  // Permissions: 2048 (Send Messages) + 16384 (Embed Links) = 18432
  const permissions = 18432;
  const scopes = ["bot", "applications.commands"];

  return `https://discord.com/api/oauth2/authorize?client_id=${clientId}&permissions=${permissions}&scope=${scopes.join("%20")}`;
}

// Singleton pattern to ensure bot is initialized only once
let botInitialized = false;
let discordClient: Client | null = null;

export async function startDiscordBot() {
  // Return early if bot is already initialized
  if (botInitialized) {
    console.log("[Discord Bot] Bot already initialized, skipping duplicate initialization");
    return;
  }
  botInitialized = true;
  console.log("[Discord Bot] Initializing Discord bot (singleton pattern)");

  const client = new Client({
    intents: [
      GatewayIntentBits.Guilds,
      GatewayIntentBits.GuildMessages,
      GatewayIntentBits.DirectMessages,
      GatewayIntentBits.MessageContent,
    ],
    failIfNotExists: false,
  });

  // Auto-reconnect on disconnect
  client.on('disconnect', () => {
    console.warn('[Discord Bot] Disconnected from Discord, attempting to reconnect...');
    setTimeout(() => {
      client.login(DISCORD_BOT_TOKEN).catch((error) => {
        console.error('[Discord Bot] Failed to reconnect:', error);
      });
    }, 5000); // Wait 5 seconds before reconnecting
  });

  // Handle connection errors
  client.on('error', (error) => {
    console.error('[Discord Bot] Client error:', error);
  });

  // Handle sharding errors
  client.on('shardError', (error) => {
    console.error('[Discord Bot] Shard error:', error);
  });

  // Start cleanup interval
  startCleanupInterval();

  // Register slash commands
  try {
    const rest = new REST({ version: "10" }).setToken(DISCORD_BOT_TOKEN || "");
    await rest.put(Routes.applicationCommands(DISCORD_CLIENT_ID || ""), {
      body: commands.map((cmd) => cmd.toJSON()),
    });
    console.log("[Discord Bot] Slash commands registered successfully");
  } catch (error) {
    console.error("[Discord Bot] Failed to register commands:", error);
  }

  // Mention handler disabled - Oracle only works via /ask slash command
  // Use /ask [question] to ask the Oracle instead

  // Handle interactions
  client.on("interactionCreate", async (interaction) => {
    if (!interaction.isCommand()) return;
    const commandInteraction = interaction as CommandInteraction;
    try {
      const commandName = commandInteraction.commandName;

      try {
        if (commandName === "leaderboard") {
          await handleLeaderboard(commandInteraction);
        } else if (commandName === "schedule") {
          await handleSchedule(commandInteraction);
        } else if (commandName === "addplayer") {
          await handleAddPlayer(commandInteraction);
        } else if (commandName === "addpoints") {
          await handleAddPoints(commandInteraction);
        } else if (commandName === "removeplayer") {
          await handleRemovePlayer(commandInteraction);
        } else if (commandName === "addgame") {
          await handleAddGame(commandInteraction);
        } else if (commandName === "ask") {
          await handleAsk(commandInteraction);
        } else if (commandName === "help") {
          await handleHelp(commandInteraction);
        } else if (commandName === "removepoints") {
          await handleRemovePoints(commandInteraction);
        } else if (commandName === "removegame") {
          await handleRemoveGame(commandInteraction);
        } else if (commandName === "epicchamps") {
          await handleEpicChamps(commandInteraction);
        } else if (commandName === "roast") {
          await handleRoastCommand(commandInteraction);
        } else if (commandName === "convert") {
          await handleConvertCommand(commandInteraction);
        } else if (commandName === "price") {
          await handlePriceCommand(commandInteraction);
        }
      } catch (commandError) {
        console.error(
          "[Discord Bot] Error handling command:",
          interaction.commandName,
          commandError
        );
        try {
          if (!interaction.replied) {
            await interaction.reply({
              content: "An error occurred while processing your command.",
              ephemeral: true,
            });
          }
        } catch (replyError) {
          console.error("[Discord Bot] Failed to send error reply:", replyError);
        }
      }
    } catch (error) {
      console.error("[Discord Bot] Unhandled error in interactionCreate:", error);
    }
  });

  // Connect to Discord
  client.on("ready", () => {
    console.log(`[Discord Bot] Logged in as ${client.user?.tag}`);
  });

  client.on("error", (error) => {
    console.error("[Discord Bot] Client error:", error);
  });

  client.on("disconnect", () => {
    console.warn("[Discord Bot] Disconnected from Discord");
  });

  client.on("reconnecting", () => {
    console.log("[Discord Bot] Attempting to reconnect...");
  });

  try {
    await client.login(DISCORD_BOT_TOKEN);
    discordClient = client; // Store reference for singleton
    console.log("[Discord Bot] Connected to Discord");
  } catch (error) {
    console.error("[Discord Bot] Failed to connect:", error);
    botInitialized = false; // Reset flag on failure
  }

  return client;
}

/**
 * Send a message to a specific Discord channel by ID.
 * Used by the Telegram scraper to forward messages.
 */
export async function sendToDiscordChannel(channelId: string, content: string): Promise<void> {
  if (!discordClient) {
    console.warn("[Discord Bot] Cannot send message — client not connected");
    return;
  }
  try {
    const channel = await discordClient.channels.fetch(channelId);
    if (!channel || !(channel instanceof TextChannel)) {
      console.warn(`[Discord Bot] Channel ${channelId} not found or not a text channel`);
      return;
    }
    await channel.send(content);
  } catch (err) {
    console.error("[Discord Bot] Failed to send to channel:", err);
  }
}

/**
 * Send a Discord embed to a channel, with an optional plain-text prefix (for role pings).
 * Used by the Telegram scraper to forward casino messages with rich formatting.
 */
export async function sendEmbedToDiscordChannel(
  channelId: string,
  embed: import("discord.js").EmbedBuilder,
  rolePingContent?: string
): Promise<void> {
  if (!discordClient) {
    console.warn("[Discord Bot] Cannot send embed — client not connected");
    return;
  }
  try {
    const channel = await discordClient.channels.fetch(channelId);
    if (!channel || !(channel instanceof TextChannel)) {
      console.warn(`[Discord Bot] Channel ${channelId} not found or not a text channel`);
      return;
    }
    await channel.send({
      content: rolePingContent || undefined,
      embeds: [embed],
    });
  } catch (err) {
    console.error("[Discord Bot] Failed to send embed to channel:", err);
  }
}

/**
 * Look up a Discord role ID by name within a guild.
 * Used by the Telegram scraper for casino role pings.
 */
export async function getDiscordRoleId(roleName: string, guildId: string): Promise<string | null> {
  if (!discordClient) {
    return null;
  }
  try {
    const guild = await discordClient.guilds.fetch(guildId);
    if (!guild) return null;
    await guild.roles.fetch(); // ensure cache is populated
    const role = guild.roles.cache.find(
      (r) => r.name.toLowerCase() === roleName.toLowerCase()
    );
    return role ? role.id : null;
  } catch (err) {
    console.error("[Discord Bot] Failed to fetch role:", err);
    return null;
  }
}

/**
 * Return the Discord client instance (may be null if not yet connected).
 */
export function getDiscordClient(): Client | null {
  return discordClient;
}

async function handleLeaderboard(interaction: CommandInteraction) {
  try {
    await interaction.deferReply();

    try {
      const players = await getLeaderboardPlayers();

      if (players.length === 0) {
        await interaction.editReply({
          content: "The leaderboard is empty.",
        });
        return;
      }

      // Sort players by points in descending order (highest first)
      const sortedPlayers = [...players].sort((a, b) => b.points - a.points);

      const leaderboardText = sortedPlayers
        .map((player, index) => `${index + 1}. ${player.name} - ${player.points} points`)
        .join("\n");

      const embed = new EmbedBuilder()
        .setColor(0xfbbf24) // Gold color
        .setTitle("🏆 E.P.I.C. Leaderboard")
        .setDescription(leaderboardText)
        .setFooter({ text: "Elite Poker Inner Circle" })
        .setTimestamp();

      await interaction.editReply({ embeds: [embed] });
    } catch (error) {
      console.error("[Discord Bot] Error handling leaderboard:", error);
      await interaction.editReply("Failed to fetch leaderboard.");
    }
  } catch (error) {
    console.error("[Discord Bot] Unhandled error in handleLeaderboard:", error);
  }
}

async function handleSchedule(interaction: CommandInteraction) {
  try {
    await interaction.deferReply();

    try {
      const games = await getScheduleGames();

      if (games.length === 0) {
        await interaction.editReply({
          content: "No games scheduled.",
        });
        return;
      }

      const scheduleText = games
        .map((game) => `📅 **${game.title}** — ${game.date} at ${game.time}\n   Type: ${game.gameType} | Buy-in: ${game.buyIn}${game.description ? ` | ${game.description}` : ""}\n   ID: ${game.id}`)
        .join("\n\n");

      const embed = new EmbedBuilder()
        .setColor(0xa78bfa) // Purple color
        .setTitle("📋 Game Schedule")
        .setDescription(scheduleText)
        .setFooter({ text: "E.P.I.C. Games" })
        .setTimestamp();

      await interaction.editReply({ embeds: [embed] });
    } catch (error) {
      console.error("[Discord Bot] Error handling schedule:", error);
      await interaction.editReply("Failed to fetch schedule.");
    }
  } catch (error) {
    console.error("[Discord Bot] Unhandled error in handleSchedule:", error);
  }
}

async function handleAddPlayer(interaction: CommandInteraction) {
  try {
    await interaction.deferReply({ ephemeral: true });

    try {
      const opts = interaction.options as any;
      const name = opts.getString("name") || "";
      const points = opts.getInteger("points") || 0;

      await addLeaderboardPlayer({ name, points });
      await interaction.editReply(`✅ Added ${name} to the leaderboard with ${points} points.`);
    } catch (error) {
      console.error("[Discord Bot] Error adding player:", error);
      await interaction.editReply(`Failed to add player: ${error instanceof Error ? error.message : "Unknown error"}`);
    }
  } catch (error) {
    console.error("[Discord Bot] Unhandled error in handleAddPlayer:", error);
  }
}

async function handleAddPoints(interaction: CommandInteraction) {
  try {
    await interaction.deferReply({ ephemeral: true });

    try {
      const opts = interaction.options as any;
      const name = opts.getString("name") || "";
      const points = opts.getInteger("points") || 0;

      const player = await findPlayerByName(name);
      if (!player) {
        await interaction.editReply(`Player ${name} not found.`);
        return;
      }

      await updateLeaderboardPlayer(player.id, { points: player.points + points });
      await interaction.editReply(`✅ Added ${points} points to ${name}.`);
    } catch (error) {
      console.error("[Discord Bot] Error adding points:", error);
      await interaction.editReply(`Failed to add points: ${error instanceof Error ? error.message : "Unknown error"}`);
    }
  } catch (error) {
    console.error("[Discord Bot] Unhandled error in handleAddPoints:", error);
  }
}

async function handleRemovePlayer(interaction: CommandInteraction) {
  try {
    await interaction.deferReply({ ephemeral: true });

    try {
      const opts = interaction.options as any;
      const name = opts.getString("name") || "";

      const player = await findPlayerByName(name);
      if (!player) {
        await interaction.editReply(`Player ${name} not found.`);
        return;
      }

      await deleteLeaderboardPlayer(player.id);
      await interaction.editReply(`✅ Removed ${name} from the leaderboard.`);
    } catch (error) {
      console.error("[Discord Bot] Error removing player:", error);
      await interaction.editReply(`Failed to remove player: ${error instanceof Error ? error.message : "Unknown error"}`);
    }
  } catch (error) {
    console.error("[Discord Bot] Unhandled error in handleRemovePlayer:", error);
  }
}

async function handleAddGame(interaction: CommandInteraction) {
  try {
    await interaction.deferReply({ ephemeral: true });

    try {
      const opts = interaction.options as any;
      const title = opts.getString("title") || "";
      const date = opts.getString("date") || "";
      const time = opts.getString("time") || "";
      const buyIn = opts.getString("buy_in") || "";
      const gameType = opts.getString("game_type") || "";
      const description = opts.getString("description") || undefined;

      await addScheduleGame({ title, date, time, buyIn, gameType, description });
      await interaction.editReply(`✅ Added game: **${title}** on ${date} at ${time} (${gameType}, Buy-in: ${buyIn})`);
    } catch (error) {
      console.error("[Discord Bot] Error adding game:", error);
      await interaction.editReply(`Failed to add game: ${error instanceof Error ? error.message : "Unknown error"}`);
    }
  } catch (error) {
    console.error("[Discord Bot] Unhandled error in handleAddGame:", error);
  }
}

async function handleAsk(interaction: CommandInteraction) {
  try {
    await interaction.deferReply();

    try {
      const opts = interaction.options as any;
      const question = opts.getString("question") || "";
      const username = interaction.user.username;

      const answer = await askOracle(question);

      // Get current time in readable format
      const now = new Date();
      const timeString = now.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' });

      const embed = new EmbedBuilder()
        .setColor(0x7c3aed) // Purple color
        .addFields(
          {
            name: `@${username} asked:`,
            value: `"${question}"`,
            inline: false,
          },
          {
            name: "\u200B", // Invisible separator
            value: "\u200B",
            inline: false,
          },
          {
            name: "🔮 The Oracle Speaks",
            value: answer,
            inline: false,
          }
        )
        .setFooter({ text: `Wisdom from The Oracle of E.P.I.C. | 📅 Today at ⌚ ${timeString}` })
        .setTimestamp();

      await interaction.editReply({ embeds: [embed] });
    } catch (error) {
      console.error("[Discord Bot] Error handling /ask:", error);
      await interaction.editReply(
        "🔮 The Oracle is currently communing with the spirits... try again later."
      );
    }
  } catch (error) {
    console.error("[Discord Bot] Unhandled error in handleAsk:", error);
  }
}

async function askOracle(question: string): Promise<string> {
  const systemPrompt = `You are The Oracle of E.P.I.C., a funny, sarcastic friend who happens to be an oracle. Answer in 1-3 SHORT sentences max. Be witty and sarcastic. No PC filtering. Only mention poker if the question is about poker. No bullet points, no headers, no formatting. Just a quick, punchy reply. Use the search results provided to give accurate, real-time answers based on current data.`;

  try {
    console.log("[Discord Bot] Calling LLM with question:", question);

    // ALWAYS search Brave first for any question
    let webSearchContext = "";

    try {
      const searchResponse = await fetch(`${BRAVE_SEARCH_API_URL}?q=${encodeURIComponent(question)}`, {
        headers: {
          "X-Subscription-Token": BRAVE_SEARCH_API_KEY,
          "Accept": "application/json",
        },
      });

      if (searchResponse.ok) {
        const searchData = (await searchResponse.json()) as {
          web?: Array<{ title?: string; description?: string; url?: string }>;
        };
        if (searchData.web && searchData.web.length > 0) {
          const topResults = searchData.web.slice(0, 3);
          webSearchContext = topResults
            .map((result) => `${result.title}: ${result.description}`)
            .join("\n");
          console.log("[Discord Bot] Search results:", webSearchContext);
        }
      }
    } catch (searchError) {
      console.warn("[Discord Bot] Search failed, continuing without context:", searchError);
    }

    const messages = [
      { role: "system" as const, content: systemPrompt },
      {
        role: "user" as const,
        content: webSearchContext
          ? `Question: ${question}\n\nSearch context:\n${webSearchContext}`
          : question,
      },
    ];

    const response = await invokeLLM({
      messages,
    });

    const answer = response.choices?.[0]?.message?.content;

    if (!answer) {
      throw new Error("No response from LLM");
    }

    console.log("[Discord Bot] Oracle response:", answer);
    return answer;
  } catch (error) {
    console.error("[Discord Bot] Failed to call LLM:", error);
    return "🔮 The Oracle is currently communing with the spirits... try again later.";
  }
}

// Global exception handlers to prevent bot crashes
process.on("uncaughtException", (error) => {
  console.error("[Discord Bot] Uncaught Exception:", error);
  // Don't exit - let the bot continue running
});

process.on("unhandledRejection", (reason, promise) => {
  console.error("[Discord Bot] Unhandled Rejection at:", promise, "reason:", reason);
  // Don't exit - let the bot continue running
});

async function handleHelp(interaction: CommandInteraction) {
  try {
    await interaction.deferReply();

    try {
      const helpText = `**E.P.I.C. Discord Bot Commands**

**Leaderboard:**
\`/leaderboard\` - Display the current leaderboard sorted by points
\`/addplayer name:[name] points:[points]\` - Add a new player
\`/addpoints name:[name] points:[points]\` - Add points to a player
\`/removepoints name:[name] points:[points]\` - Remove points from a player
\`/removeplayer name:[name]\` - Remove a player from the leaderboard

**Schedule:**
\`/schedule\` - Display upcoming scheduled games
\`/addgame title:[title] date:[date] time:[time] buy_in:[amount] game_type:[type] description:[desc]\` - Add a game
\`/removegame id:[id]\` - Remove a game from the schedule

**Champions:**
\`/epicchamps\` - Display the E.P.I.C. season champions

**Oracle:**
\`/ask question:[question]\` - Ask the Oracle a question

**Fun:**
\`/roast user:[@user]\` - Generate a savage roast
\`/convert amount:[num] from:[currency] to:[currency]\` - Convert currencies (fiat & crypto)
\`/price coin:[name/symbol]\` - Get crypto price, 24h change, market cap & chart

**Other:**
\`/help\` - Show this help message`;

      const embed = new EmbedBuilder()
        .setColor(0xfbbf24) // Gold color
        .setTitle("📖 E.P.I.C. Bot Commands")
        .setDescription(helpText)
        .setFooter({ text: "Elite Poker Inner Circle" })
        .setTimestamp();

      await interaction.editReply({ embeds: [embed] });
    } catch (error) {
      console.error("[Discord Bot] Error handling help:", error);
      await interaction.editReply("Failed to display help.");
    }
  } catch (error) {
    console.error("[Discord Bot] Unhandled error in handleHelp:", error);
  }
}

async function handleRemovePoints(interaction: CommandInteraction) {
  try {
    await interaction.deferReply({ ephemeral: true });

    try {
      const opts = interaction.options as any;
      const name = opts.getString("name") || "";
      const points = opts.getInteger("points") || 0;

      await removePointsFromPlayer(name, points);
      await interaction.editReply(`✅ Removed ${points} points from ${name}.`);
    } catch (error) {
      console.error("[Discord Bot] Error removing points:", error);
      await interaction.editReply(`Failed to remove points: ${error instanceof Error ? error.message : "Unknown error"}`);
    }
  } catch (error) {
    console.error("[Discord Bot] Unhandled error in handleRemovePoints:", error);
  }
}

async function handleRemoveGame(interaction: CommandInteraction) {
  try {
    await interaction.deferReply({ ephemeral: true });

    try {
      const opts = interaction.options as any;
      const gameId = opts.getInteger("id") || 0;

      const game = await getScheduleGameById(gameId);
      if (!game) {
        await interaction.editReply(`Game with ID ${gameId} not found.`);
        return;
      }

      await deleteScheduleGame(gameId);
      await interaction.editReply(`✅ Removed game: ${game.date} at ${game.time} - ${game.gameType}`);
    } catch (error) {
      console.error("[Discord Bot] Error removing game:", error);
      await interaction.editReply(`Failed to remove game: ${error instanceof Error ? error.message : "Unknown error"}`);
    }
  } catch (error) {
    console.error("[Discord Bot] Unhandled error in handleRemoveGame:", error);
  }
}

async function handleEpicChamps(interaction: CommandInteraction) {
  try {
    await interaction.deferReply();

    try {
      const champsList = await getChampions();

      // Hardcoded fallback champions if DB is empty or missing entries
      const defaultChampions = [
        { season: 1, championName: "@$nead" },
        { season: 2, championName: "@MessyCat" },
      ];

      // Merge: use DB data if available, fill gaps with defaults
      const allSeasons = new Map<number, string>();
      for (const def of defaultChampions) {
        allSeasons.set(def.season, def.championName);
      }
      for (const champ of champsList) {
        allSeasons.set(champ.season, champ.championName);
      }

      // Sort by season number
      const sortedChamps = Array.from(allSeasons.entries()).sort((a, b) => a[0] - b[0]);

      const champsText = sortedChamps
        .map(([season, name]) => `**Season ${season}:** ${name}`)
        .join("\n");

      const embed = new EmbedBuilder()
        .setColor(0xfbbf24) // Gold color
        .setTitle("👑 E.P.I.C. Season Champions")
        .setDescription(champsText)
        .setFooter({ text: "Elite Poker Inner Circle" })
        .setTimestamp();

      await interaction.editReply({ embeds: [embed] });
    } catch (error) {
      console.error("[Discord Bot] Error handling epicchamps:", error);
      await interaction.editReply("Failed to fetch champions.");
    }
  } catch (error) {
    console.error("[Discord Bot] Unhandled error in handleEpicChamps:", error);
  }
}

async function generateRoast(targetName: string): Promise<string> {
  const systemPrompt = `You are a savage roast master. Generate a short, brutal, hilarious roast of the person named "${targetName}". Be creative, ruthless, and funny. No holding back. Keep it to 1-3 sentences max. Don't be generic — make it personal and creative. Be savage and uncensored.`;

  try {
    console.log("[Discord Bot] Generating roast for:", targetName);

    const response = await invokeLLM({
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: `Roast ${targetName}` },
      ],
    });

    let roast = response.choices?.[0]?.message?.content;
    if (Array.isArray(roast)) {
      roast = roast.map((c: any) => c.text || "").join("");
    }
    if (!roast) {
      throw new Error("No roast generated");
    }

    console.log("[Discord Bot] Generated roast:", roast);
    return roast;
  } catch (error) {
    console.error("[Discord Bot] Failed to generate roast:", error);
    return "The Oracle's roast powers are temporarily offline...";
  }
}

async function handleRoastCommand(interaction: CommandInteraction) {
  try {
    await interaction.deferReply();

    try {
      const opts = interaction.options as any;
      const user = opts.getUser("user");
      if (!user) {
        await interaction.editReply("Please specify a user to roast.");
        return;
      }

      const roast = await generateRoast(user.displayName);

      const embed = new EmbedBuilder()
        .setColor(0xff6b6b) // Red color for roast
        .setTitle("🔥 Roasted by The Oracle")
        .setDescription(`${user} ${roast}`)
        .setFooter({ text: "Wisdom from The Oracle of E.P.I.C." })
        .setTimestamp();

      await interaction.editReply({ embeds: [embed] });
    } catch (error) {
      console.error("[Discord Bot] Error handling roast command:", error);
      await interaction.editReply("Failed to generate roast.");
    }
  } catch (error) {
    console.error("[Discord Bot] Unhandled error in handleRoastCommand:", error);
  }
}

async function handleConvertCommand(interaction: CommandInteraction) {
  try {
    await interaction.deferReply();

    try {
      const opts = interaction.options as any;
      const amount = opts.getNumber("amount") || 0;
      const from = (opts.getString("from") || "").toUpperCase();
      const to = (opts.getString("to") || "").toUpperCase();

      // List of cryptocurrencies supported by CoinGecko
      const cryptos = ["BTC", "ETH", "SOL", "XRP", "ADA", "DOGE", "MATIC", "LINK", "DOT", "AVAX", "BNB", "USDT", "USDC"];
      const isCryptoFrom = cryptos.includes(from);
      const isCryptoTo = cryptos.includes(to);

      let rate: number | null = null;

      if (isCryptoFrom || isCryptoTo) {
        // Use CoinGecko for crypto
        try {
          const coinIds: { [key: string]: string } = {
            BTC: "bitcoin",
            ETH: "ethereum",
            SOL: "solana",
            XRP: "ripple",
            ADA: "cardano",
            DOGE: "dogecoin",
            MATIC: "matic-network",
            LINK: "chainlink",
            DOT: "polkadot",
            AVAX: "avalanche-2",
            BNB: "binancecoin",
            USDT: "tether",
            USDC: "usd-coin",
          };

          // For crypto-to-fiat: get price of crypto in fiat
          // For fiat-to-crypto: get price of crypto in fiat, then invert
          if (isCryptoFrom && !isCryptoTo) {
            const coinId = coinIds[from] || from.toLowerCase();
            const vsCurrency = to.toLowerCase();
            const response = await fetch(
              `https://api.coingecko.com/api/v3/simple/price?ids=${coinId}&vs_currencies=${vsCurrency}`
            );
            if (response.ok) {
              const data = (await response.json()) as { [key: string]: { [key: string]: number } };
              const price = data[coinId]?.[vsCurrency];
              if (price) rate = price;
            }
          } else if (!isCryptoFrom && isCryptoTo) {
            const coinId = coinIds[to] || to.toLowerCase();
            const vsCurrency = from.toLowerCase();
            const response = await fetch(
              `https://api.coingecko.com/api/v3/simple/price?ids=${coinId}&vs_currencies=${vsCurrency}`
            );
            if (response.ok) {
              const data = (await response.json()) as { [key: string]: { [key: string]: number } };
              const price = data[coinId]?.[vsCurrency];
              if (price) rate = 1 / price;
            }
          } else {
            // Both crypto: convert via USD
            const fromCoinId = coinIds[from] || from.toLowerCase();
            const toCoinId = coinIds[to] || to.toLowerCase();
            const response = await fetch(
              `https://api.coingecko.com/api/v3/simple/price?ids=${fromCoinId},${toCoinId}&vs_currencies=usd`
            );
            if (response.ok) {
              const data = (await response.json()) as { [key: string]: { usd: number } };
              const fromUsd = data[fromCoinId]?.usd;
              const toUsd = data[toCoinId]?.usd;
              if (fromUsd && toUsd) rate = fromUsd / toUsd;
            }
          }
        } catch (error) {
          console.warn("[Discord Bot] CoinGecko lookup failed:", error);
        }
      } else {
        // Use open.er-api.com for fiat (free, no key required)
        try {
          const response = await fetch(`https://open.er-api.com/v6/latest/${from}`);

          if (response.ok) {
            const data = (await response.json()) as {
              result?: string;
              rates?: { [key: string]: number };
            };
            if (data.result === "success") {
              const exchangeRate = data.rates?.[to];
              if (exchangeRate) {
                rate = exchangeRate;
              }
            }
          }
        } catch (error) {
          console.warn("[Discord Bot] Exchange rate lookup failed:", error);
        }
      }

      if (rate === null) {
        await interaction.editReply(`❌ Could not find exchange rate for ${from} → ${to}. Please check the currency codes.`);
        return;
      }

      const result = (amount * rate).toFixed(2);

      const embed = new EmbedBuilder()
        .setColor(0xfbbf24) // Gold color
        .setTitle("💱 Currency Conversion")
        .setDescription(`${amount} ${from} = **${result} ${to}**`)
        .setFooter({ text: "E.P.I.C. Converter" })
        .setTimestamp();

      await interaction.editReply({ embeds: [embed] });
    } catch (error) {
      console.error("[Discord Bot] Error handling convert command:", error);
      await interaction.editReply("Failed to convert currency.");
    }
  } catch (error) {
    console.error("[Discord Bot] Unhandled error in handleConvertCommand:", error);
  }
}

// Map common symbols/names to CoinGecko IDs
const COINGECKO_ID_MAP: Record<string, string> = {
  btc: "bitcoin",
  bitcoin: "bitcoin",
  eth: "ethereum",
  ethereum: "ethereum",
  sol: "solana",
  solana: "solana",
  xrp: "ripple",
  ripple: "ripple",
  ada: "cardano",
  cardano: "cardano",
  doge: "dogecoin",
  dogecoin: "dogecoin",
  matic: "matic-network",
  polygon: "matic-network",
  link: "chainlink",
  chainlink: "chainlink",
  dot: "polkadot",
  polkadot: "polkadot",
  avax: "avalanche-2",
  avalanche: "avalanche-2",
  bnb: "binancecoin",
  binance: "binancecoin",
  usdt: "tether",
  tether: "tether",
  usdc: "usd-coin",
  shib: "shiba-inu",
  "shiba-inu": "shiba-inu",
  ltc: "litecoin",
  litecoin: "litecoin",
  uni: "uniswap",
  uniswap: "uniswap",
  atom: "cosmos",
  cosmos: "cosmos",
  near: "near",
  apt: "aptos",
  aptos: "aptos",
  arb: "arbitrum",
  arbitrum: "arbitrum",
  op: "optimism",
  optimism: "optimism",
  sui: "sui",
  ton: "the-open-network",
  pepe: "pepe",
  floki: "floki",
  wif: "dogwifcoin",
};

async function handlePriceCommand(interaction: CommandInteraction) {
  try {
    await interaction.deferReply();
  } catch (deferErr) {
    console.error("[Discord Bot] /price deferReply failed:", deferErr);
    return;
  }

  try {
    const opts = interaction.options as any;
    const rawCoin = opts.getString("coin");
    console.log("[Discord Bot] /price called with coin:", rawCoin);
    const coinInput = (rawCoin || "").toLowerCase().trim();
    if (!coinInput) {
      await interaction.editReply("Please provide a coin name or symbol.");
      return;
    }

      // Resolve CoinGecko ID
      const coinId = COINGECKO_ID_MAP[coinInput] || coinInput;

      // Fetch coin market data from CoinGecko free API
      const url = `https://api.coingecko.com/api/v3/coins/markets?vs_currency=usd&ids=${encodeURIComponent(coinId)}&order=market_cap_desc&per_page=1&page=1&sparkline=true&price_change_percentage=24h`;

      let data: Array<{
        id: string;
        symbol: string;
        name: string;
        current_price: number;
        price_change_percentage_24h: number;
        market_cap: number;
        image: string;
        sparkline_in_7d?: { price: number[] };
      }> = [];

      console.log("[Discord Bot] /price fetching:", url);
      const response = await fetch(url, {
        headers: { Accept: "application/json" },
      });
      console.log("[Discord Bot] /price CoinGecko response status:", response.status);

      if (response.ok) {
        data = await response.json() as typeof data;
        console.log("[Discord Bot] /price data found:", data.length, "results");
      } else {
        const errText = await response.text();
        console.error("[Discord Bot] /price CoinGecko error:", response.status, errText.slice(0, 200));
      }

      // If not found by ID, try searching by name/symbol
      if (!data || data.length === 0) {
        const searchResponse = await fetch(
          `https://api.coingecko.com/api/v3/search?query=${encodeURIComponent(coinInput)}`,
          { headers: { Accept: "application/json" } }
        );
        if (searchResponse.ok) {
          const searchData = await searchResponse.json() as {
            coins?: Array<{ id: string; name: string; symbol: string }>;
          };
          const firstResult = searchData.coins?.[0];
          if (firstResult) {
            // Retry with found ID
            const retryUrl = `https://api.coingecko.com/api/v3/coins/markets?vs_currency=usd&ids=${encodeURIComponent(firstResult.id)}&order=market_cap_desc&per_page=1&page=1&sparkline=true&price_change_percentage=24h`;
            const retryResponse = await fetch(retryUrl, {
              headers: { Accept: "application/json" },
            });
            if (retryResponse.ok) {
              data = await retryResponse.json() as typeof data;
            }
          }
        }
      }

      if (!data || data.length === 0) {
        await interaction.editReply(
          `❌ Could not find coin **${coinInput}**. Try using the full name (e.g., \`bitcoin\`, \`solana\`) or a common symbol (e.g., \`btc\`, \`sol\`).`
        );
        return;
      }

      const coin = data[0];
      const price = coin.current_price;
      const change24h = coin.price_change_percentage_24h;
      const marketCap = coin.market_cap;

      // Format price: show more decimals for low-value coins
      const formattedPrice =
        price >= 1
          ? `$${price.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
          : `$${price.toFixed(6)}`;

      // Format market cap
      const formattedMarketCap =
        marketCap >= 1_000_000_000
          ? `$${(marketCap / 1_000_000_000).toFixed(2)}B`
          : marketCap >= 1_000_000
          ? `$${(marketCap / 1_000_000).toFixed(2)}M`
          : `$${marketCap.toLocaleString("en-US")}`;

      // 24h change with emoji
      const changeEmoji = change24h >= 0 ? "🟢" : "🔴";
      const changeSign = change24h >= 0 ? "+" : "";
      const formattedChange = `${changeEmoji} ${changeSign}${change24h.toFixed(2)}%`;

      // Embed color: green for positive, red for negative
      const embedColor = change24h >= 0 ? 0x22c55e : 0xef4444;

      // Chart image: use CoinGecko's own chart endpoint via a public chart service
      // quickchart.io can render sparkline data as an image
      const sparklinePrices = coin.sparkline_in_7d?.price;
      let chartUrl: string | undefined;

      if (sparklinePrices && sparklinePrices.length > 0) {
        // Downsample to 50 points max
        const step = Math.max(1, Math.floor(sparklinePrices.length / 50));
        const sampled = sparklinePrices.filter((_, i) => i % step === 0);
        const chartData = {
          type: "line",
          data: {
            labels: sampled.map(() => ""),
            datasets: [
              {
                data: sampled,
                borderColor: change24h >= 0 ? "#22c55e" : "#ef4444",
                backgroundColor: change24h >= 0 ? "rgba(34,197,94,0.1)" : "rgba(239,68,68,0.1)",
                fill: true,
                pointRadius: 0,
                borderWidth: 2,
              },
            ],
          },
          options: {
            legend: { display: false },
            scales: {
              xAxes: [{ display: false }],
              yAxes: [{ display: false }],
            },
          },
        };
        // Use quickchart.io POST endpoint to get a short URL (avoids Discord's 2048-char embed image URL limit)
        try {
          const qcResponse = await fetch("https://quickchart.io/chart/create", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ chart: chartData, width: 400, height: 150, backgroundColor: "transparent" }),
          });
          if (qcResponse.ok) {
            const qcJson = await qcResponse.json() as { success: boolean; url: string };
            if (qcJson.success && qcJson.url) {
              chartUrl = qcJson.url;
              console.log(`[Discord Bot] /price chart short URL: ${chartUrl}`);
            } else {
              console.warn("[Discord Bot] /price quickchart.io returned unexpected body:", qcJson);
            }
          } else {
            console.warn(`[Discord Bot] /price quickchart.io POST failed: ${qcResponse.status}`);
          }
        } catch (chartErr) {
          console.warn("[Discord Bot] /price chart generation failed, skipping image:", (chartErr as Error)?.message);
        }
      }

      const embed = new EmbedBuilder()
        .setColor(embedColor)
        .setTitle(`${coin.name} (${coin.symbol.toUpperCase()})`)
        .setThumbnail(coin.image)
        .addFields(
          { name: "💵 Price", value: formattedPrice, inline: true },
          { name: "📈 24h Change", value: formattedChange, inline: true },
          { name: "🏦 Market Cap", value: formattedMarketCap, inline: true }
        )
        .setFooter({ text: "Data from CoinGecko • 7-day chart" })
        .setTimestamp();

      if (chartUrl) {
        embed.setImage(chartUrl);
      }

      await interaction.editReply({ embeds: [embed] });
  } catch (error) {
    console.error("[Discord Bot] Error handling price command:", (error as Error)?.message || error);
    try {
      await interaction.editReply(`Failed to fetch price data: ${(error as Error)?.message || 'Unknown error'}`);
    } catch (_) {}
  }
}
