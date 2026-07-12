import { createRequire } from "module";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { EmbedBuilder } from "discord.js";
import { setSiteSetting, getSiteSettings } from "./db";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Use createRequire to load the CommonJS telegram package from an ES module context.
// This avoids the ERR_UNSUPPORTED_DIR_IMPORT error that occurs when Node.js tries to
// resolve `telegram/sessions` or `telegram/events` as ES module directory imports.
const require = createRequire(import.meta.url);
const { TelegramClient } = require("telegram") as { TelegramClient: any };
const { StringSession } = require("telegram/sessions") as { StringSession: any };
const { NewMessage } = require("telegram/events") as { NewMessage: any };

// ─── Config ──────────────────────────────────────────────────────────────────
const API_ID = 26595671;
const API_HASH = "d4a601a7a618a7faa3ee49e4ffc466cd";
const PHONE_NUMBER = "+16369425454";
const TELEGRAM_CHANNEL = "faircodes"; // t.me/faircodes
const SESSION_FILE = path.join(process.cwd(), ".telegram-session");
const DB_SESSION_KEY = "telegram_session";

// Discord config
const DISCORD_CHANNEL_ID = "1484181945356255232";

// Casino → Discord role name mapping
// Role IDs will be resolved at runtime from the guild
// These MUST match the exact Discord role names (case-insensitive lookup is done at resolution time)
const CASINO_ROLES: Record<string, string> = {
  "stake.com": "stake",
  "stake.us": "stake.us",
  "shuffle.com": "shuffle",
  "shuffle.us": "shuffle.us",
  "thrill.com": "thrill",
  "winna.com": "winna",
  "rainbet.com": "rainbet",
  "roobet.com": "roobet",
};

// Embed theme color (purple/gold theme)
const EMBED_COLOR = 0x9370db; // Medium purple

// ─── State ───────────────────────────────────────────────────────────────────
let telegramClient: any = null;
let isConnected = false;
let pendingAuthResolve: ((code: string) => void) | null = null;
let discordForwardFn: ((messageText: string, rolePing: string | null) => Promise<void>) | null = null;
// Store these at module level so fetchAndForwardLatestMessage can use them
let _getDiscordRoleId: ((roleName: string, guildId: string) => Promise<string | null>) | null = null;
let _guildId: string | null = null;
let pollingInterval: ReturnType<typeof setInterval> | null = null;
const POLL_INTERVAL_MS = 30_000; // 30 seconds
let lastPollTime: Date | null = null;
let lastPollStatus: string = "never polled";
// Stored callbacks so restartTelegramClient can re-register handlers after re-auth
let _sendEmbedToDiscordChannel: ((channelId: string, embed: EmbedBuilder, rolePingContent?: string) => Promise<void>) | null = null;

// ─── Session helpers ─────────────────────────────────────────────────────────
/**
 * Load Telegram session from database (preferred) or fallback to disk file.
 */
async function loadSession(): Promise<string> {
  try {
    // Try database first
    const settings = await getSiteSettings();
    if (settings[DB_SESSION_KEY]) {
      console.log("[Telegram] Loaded session from database");
      return settings[DB_SESSION_KEY];
    }
  } catch (err) {
    console.warn("[Telegram] Failed to load session from database:", err);
  }

  // Fallback to disk file
  try {
    if (fs.existsSync(SESSION_FILE)) {
      const session = fs.readFileSync(SESSION_FILE, "utf-8").trim();
      if (session) {
        console.log("[Telegram] Loaded session from disk file");
        return session;
      }
    }
  } catch {
    // ignore
  }

  return "";
}

/**
 * Save Telegram session to database (primary) and disk file (backup).
 */
async function saveSession(sessionString: string) {
  // Save to database
  try {
    await setSiteSetting(DB_SESSION_KEY, sessionString);
    console.log("[Telegram] Session saved to database");
  } catch (err) {
    console.error("[Telegram] Failed to save session to database:", err);
  }

  // Also save to disk as backup
  try {
    fs.writeFileSync(SESSION_FILE, sessionString, "utf-8");
    console.log("[Telegram] Session saved to disk file");
  } catch (err) {
    console.error("[Telegram] Failed to save session to disk:", err);
  }
}

// ─── Deduplication ──────────────────────────────────────────────────────────
const DB_LAST_MSG_KEY = "telegram_last_forwarded_message_id";
let lastForwardedMessageId: string | null = null;

async function loadLastForwardedId(): Promise<void> {
  try {
    const settings = await getSiteSettings();
    if (settings[DB_LAST_MSG_KEY]) {
      lastForwardedMessageId = settings[DB_LAST_MSG_KEY];
      console.log(`[Telegram] Loaded last forwarded message ID: ${lastForwardedMessageId}`);
    }
  } catch (err) {
    console.warn("[Telegram] Failed to load last forwarded message ID:", err);
  }
}

async function markMessageForwarded(messageId: string): Promise<void> {
  lastForwardedMessageId = messageId;
  try {
    await setSiteSetting(DB_LAST_MSG_KEY, messageId);
  } catch (err) {
    console.warn("[Telegram] Failed to save last forwarded message ID:", err);
  }
}

// ─── Casino detection ─────────────────────────────────────────────────────────
export function detectCasino(text: string): string | null {
  const lower = text.toLowerCase();
  // Order matters — check more specific (.us) patterns BEFORE generic (.com) patterns
  // to correctly distinguish stake.us from stake.com, shuffle.us from shuffle.com
  if (lower.includes("stake.us")) return "stake.us";
  if (lower.includes("stake.com") || lower.includes("stake ")) return "stake.com";
  if (lower.includes("shuffle.us")) return "shuffle.us";
  if (lower.includes("shuffle.com") || lower.includes("shuffle ")) return "shuffle.com";
  if (lower.includes("thrill.com") || lower.includes("thrill ")) return "thrill.com";
  if (lower.includes("winna.com") || lower.includes("winna ")) return "winna.com";
  if (lower.includes("rainbet.com") || lower.includes("rainbet ")) return "rainbet.com";
  if (lower.includes("roobet.com") || lower.includes("roobet ")) return "roobet.com";
  return null;
}

// ─── Message cleaning ─────────────────────────────────────────────────────────
/**
 * Strip out promo text and clean up the message for display.
 * Removes lines like "Claim more codes, sign up for Shuffle.com today" etc.
 */
export function cleanMessageText(text: string): string {
  // Remove common promo/signup lines — both whole-line and inline patterns
  const promoPatterns = [
    // FairCodes / FairGambling branding removal (all variants)
    /fair\s*gambling\.com/gi,
    /fair\s*gambling/gi,
    /faircodes?\.com/gi,
    /faircodes?/gi,
    /fair\s*codes?/gi,
    /explore\s+full\s+fairness\.?\s+earn\s+kickback\.?/gi,
    // Generic signup / claim-more patterns
    /Claim more codes,?\s*sign up for.*?(today|now|here)[!.]?/gi,
    /Sign up for.*?(today|now|here)[!.]?/gi,
    /Join.*?(today|now|here)[!.]?/gi,
    /Get started.*?(today|now|here)[!.]?/gi,
    // Casino-specific promo lines (case-insensitive)
    /Don'?t BLINK\.?.*?Thrill\.com[!.]?/gi,
    /Claim the code now at \S+[!.]?/gi,
    /Don'?t miss out.*?[!.]?/gi,
    /Limited time.*?[!.]?/gi,
    /Hurry[,!].*?[!.]?/gi,
    // Trailing "at Casino.com" promotional tags
    /\bClaim.*?at \S+\.(?:com|us)[!.]?/gi,
    // Any line that is purely a call-to-action with no code/value info
  ];

  let cleaned = text;
  for (const pattern of promoPatterns) {
    cleaned = cleaned.replace(pattern, "").trim();
  }

  // Remove extra blank lines
  cleaned = cleaned
    .split("\n")
    .filter((line) => line.trim())
    .join("\n");

  return cleaned;
}

/**
 * Extract the promo code from the message text.
 * Handles mixed-case codes like "stakecomy117prcge0zge9" and uppercase like "TGJK85JS".
 */
export function extractCode(text: string): string | null {
  // Match explicit "Code: XXXX" or "CODE: XXXX" labels (allow lowercase in code value)
  const labeledPattern = /\bCODE[:\s]+([A-Za-z0-9_-]{4,40})(?:\s|$)/i;
  const labeledMatch = text.match(labeledPattern);
  if (labeledMatch) return labeledMatch[1];

  // Match backtick-wrapped codes: `XXXX`
  const backtickPattern = /`([A-Za-z0-9_-]{4,40})`/;
  const backtickMatch = text.match(backtickPattern);
  if (backtickMatch) return backtickMatch[1];

  return null;
}

/**
 * Remove the code line from message text (since it will be shown above the embed).
 */
export function removeCodeLine(text: string): string {
  return text
    .split("\n")
    .filter((line) => !/^\s*\*?\s*CODE[:\s]+[A-Za-z0-9_-]{4,40}\s*\*?\s*$/i.test(line.trim()))
    .join("\n")
    .replace(/\n{2,}/g, "\n")
    .trim();
}

/**
 * Extract the redemption link from Telegram message entities (TextUrl type).
 * The "Redeem ↗" text in faircodes messages is a hyperlink entity — the actual URL
 * is in the entity's .url property, not visible in message.text.
 */
export function extractEntityUrl(entities: any[] | null | undefined): string | null {
  if (!entities || !Array.isArray(entities)) return null;
  for (const entity of entities) {
    // gramjs entity className is 'MessageEntityTextUrl'
    const className = entity?.className || entity?.constructor?.name || "";
    if (className === "MessageEntityTextUrl" || entity?.url) {
      const url = entity.url;
      if (url && typeof url === "string" && url.startsWith("http")) {
        return url;
      }
    }
  }
  return null;
}

/**
 * Extract the redemption link from the message text (e.g., https://shuffle.com/?modal=c&md-code=...)
 * Falls back to plain text URL scanning if no entity URL is found.
 */
export function extractRedemptionLink(text: string): string | null {
  // Match any URL — with or without query parameters
  // Prioritise URLs that look like redemption links (contain code/modal/redeem)
  const redemptionPattern = /(https?:\/\/[^\s]+(?:\?|\/)(?:[^\s]*(?:code|modal|redeem|claim)[^\s]*))/i;
  const redemptionMatch = text.match(redemptionPattern);
  if (redemptionMatch) return redemptionMatch[1];

  // Fallback: any URL with a query string
  const queryPattern = /(https?:\/\/[^\s]+\?[^\s]*)/i;
  const queryMatch = text.match(queryPattern);
  if (queryMatch) return queryMatch[1];

  // Last resort: any https URL in the message
  const anyUrlPattern = /(https?:\/\/[^\s]+)/i;
  const anyMatch = text.match(anyUrlPattern);
  return anyMatch ? anyMatch[1] : null;
}

// ─── Discord forwarding ───────────────────────────────────────────────────────
type ForwardFn = (messageText: string, rolePing: string | null | undefined, casino?: string | null, entityUrl?: string | null) => Promise<void>;

export function setDiscordForwardFn(fn: ForwardFn) {
  discordForwardFn = fn as (messageText: string, rolePing: string | null | undefined) => Promise<void>;
}

async function forwardToDiscord(messageText: string, rolePing: string | null, casino?: string | null, entityUrl?: string | null) {
  if (!discordForwardFn) {
    console.warn("[Telegram] No Discord forward function set");
    return;
  }
  try {
    await (discordForwardFn as ForwardFn)(messageText, rolePing, casino, entityUrl);
  } catch (err) {
    console.error("[Telegram] Failed to forward to Discord:", err);
  }
}

// Casino fallback URLs (used when the message has no specific redemption link)
const CASINO_FALLBACK_URLS: Record<string, string> = {
  "stake.com": "https://stake.com",
  "stake.us": "https://stake.us",
  "shuffle.com": "https://shuffle.com",
  "shuffle.us": "https://shuffle.us",
  "thrill.com": "https://thrill.com",
  "winna.com": "https://winna.com",
  "rainbet.com": "https://rainbet.com",
  "roobet.com": "https://roobet.com",
};

// ─── Build Discord embed ──────────────────────────────────────────────────────
/**
 * Build a Discord embed for the casino code message.
 * Title: "EPIC CODES"
 * Description: cleaned message text
 * entityUrl: URL extracted from Telegram message entities (TextUrl type) — takes priority over text scanning
 * Always includes claim link — entity URL > text URL > casino fallback.
 */
export function buildDiscordEmbed(messageText: string, casino?: string | null, entityUrl?: string | null): EmbedBuilder {
  // Remove the code line from embed — it's shown above the embed in backtick format
  const withoutCode = removeCodeLine(cleanMessageText(messageText));

  // Priority: entity URL (from "Redeem ↗" hyperlink) > URL in message text > casino fallback
  const textLink = extractRedemptionLink(messageText);
  const fallbackUrl = casino ? CASINO_FALLBACK_URLS[casino] ?? null : null;
  const link = entityUrl ?? textLink ?? fallbackUrl;

  // Always append claim CTA — either with specific link or casino fallback
  let description = withoutCode;
  if (link) {
    description += `\n\n↓↓ click the link to claim code ↓↓\n${link}`;
  }

  const embed = new EmbedBuilder()
    .setTitle("EPIC CODES")
    .setDescription(description)
    .setColor(EMBED_COLOR);

  return embed;
}

// ─── Auth ─────────────────────────────────────────────────────────────────────
/**
 * Called from the /api/telegram-auth endpoint with the verification code.
 */
export function submitTelegramAuthCode(code: string): boolean {
  if (pendingAuthResolve) {
    pendingAuthResolve(code);
    pendingAuthResolve = null;
    return true;
  }
  return false;
}

export function isTelegramConnected(): boolean {
  return isConnected;
}

export function isTelegramWaitingForCode(): boolean {
  return pendingAuthResolve !== null;
}

/**
 * Force-save the current session string to the database.
 * Call this from an admin endpoint when the client is already connected.
 */
export async function saveCurrentSession(): Promise<{ ok: boolean; sessionPreview?: string; error?: string }> {
  if (!telegramClient) {
    return { ok: false, error: "Telegram client not initialized" };
  }
  try {
    const sessionStr = String(telegramClient.session.save());
    if (!sessionStr || sessionStr.length <= 10) {
      return { ok: false, error: `Session string is empty or too short: '${sessionStr}'` };
    }
    await saveSession(sessionStr);
    return { ok: true, sessionPreview: sessionStr.substring(0, 20) + "..." };
  } catch (err: any) {
    return { ok: false, error: err?.message || String(err) };
  }
}

// ─── Main init ────────────────────────────────────────────────────────────────
export async function startTelegramScraper(
  getDiscordRoleId: (roleName: string, guildId: string) => Promise<string | null>,
  sendEmbedToDiscordChannel: (
    channelId: string,
    embed: EmbedBuilder,
    rolePingContent?: string
  ) => Promise<void>,
  guildId: string
) {
  const sessionString = await loadSession();
  const session = new StringSession(sessionString);

  // Load last forwarded message ID for deduplication
  await loadLastForwardedId();

  telegramClient = new TelegramClient(session, API_ID, API_HASH, {
    connectionRetries: 10,
    retryDelay: 3000,
    autoReconnect: true,
  });

  // Store at module level for use in fetchAndForwardLatestMessage and restartTelegramClient
  _getDiscordRoleId = getDiscordRoleId;
  _guildId = guildId;
  _sendEmbedToDiscordChannel = sendEmbedToDiscordChannel;

  // Set up the Discord forwarding function with role resolution and embed building
  setDiscordForwardFn(async (messageText: string, rolePing: string | null | undefined, casino?: string | null, entityUrl?: string | null) => {
    const embed = buildDiscordEmbed(messageText, casino, entityUrl);

    // Only send role ping as message content above the embed (no code text outside embed)
    const content = rolePing || undefined;

    await sendEmbedToDiscordChannel(DISCORD_CHANNEL_ID, embed, content);
  });

  try {
    await telegramClient.start({
      phoneNumber: PHONE_NUMBER,
      phoneCode: async () => {
        console.log("[Telegram] Waiting for verification code...");
        return new Promise<string>((resolve) => {
          pendingAuthResolve = resolve;
          // Timeout after 10 minutes
          setTimeout(() => {
            if (pendingAuthResolve) {
              pendingAuthResolve = null;
              resolve("");
            }
          }, 10 * 60 * 1000);
        });
      },
      onError: (err: Error) => {
        console.error("[Telegram] Auth error:", err);
      },
    });

    isConnected = true;
    console.log("[Telegram] Connected successfully");

    // Save session after successful auth — do this AFTER isConnected=true
    // to ensure the session is fully populated before saving
    try {
      const newSession = String(telegramClient.session.save());
      console.log(`[Telegram] Session save() returned: ${newSession ? newSession.substring(0, 20) + '...' : '(empty)'}`);
      if (newSession && newSession.length > 10) {
        await saveSession(newSession);
      } else {
        console.warn("[Telegram] Session string is empty after auth — will not save");
      }
    } catch (saveErr) {
      console.error("[Telegram] Error saving session:", saveErr);
    }

    // Register event handler (backup) and start polling (primary) using shared helper
    await registerHandlersAndPolling(getDiscordRoleId, guildId);
  } catch (err) {
    console.error("[Telegram] Failed to start:", err);
    isConnected = false;
  }
}

// ─── Shared handler + polling registration ───────────────────────────────────────
/**
 * Register the NewMessage backup event handler and start the primary polling loop.
 * Called both on initial startup and after restartTelegramClient() re-authenticates.
 */
async function registerHandlersAndPolling(
  getDiscordRoleId: (roleName: string, guildId: string) => Promise<string | null>,
  guildId: string
) {
  // Resolve channel entity for the event filter
  let channelEntity: any = null;
  try {
    channelEntity = await telegramClient.getEntity(TELEGRAM_CHANNEL);
    console.log(`[Telegram] Resolved channel entity: ${TELEGRAM_CHANNEL} (id=${channelEntity?.id})`);
  } catch (entityErr) {
    console.error(`[Telegram] Failed to resolve channel entity '${TELEGRAM_CHANNEL}':`, entityErr);
    console.warn("[Telegram] Will register handler without chats filter — may miss events");
  }

  // Backup: NewMessage event handler (unreliable on Cloud Run but good to have)
  console.log("[Telegram] Registering NewMessage backup event handler...");
  const eventFilter = channelEntity
    ? new NewMessage({ chats: [channelEntity] })
    : new NewMessage({});

  telegramClient.addEventHandler(async (event: any) => {
    try {
      const message = event.message;
      if (!message || !message.text) return;

      const msgId = String(message.id);
      const msgPreview = message.text.substring(0, 120).replace(/\n/g, " ");
      console.log(`[Telegram] ✉️ Event: new message (id=${msgId}): "${msgPreview}"`);

      // If no chats filter, verify the channel
      if (!channelEntity) {
        const chat = await message.getChat();
        if (!chat) return;
        const chatUsername = (chat as { username?: string }).username;
        if (!chatUsername || chatUsername.toLowerCase() !== TELEGRAM_CHANNEL.toLowerCase()) return;
      }

      // Dedup: skip if already forwarded
      const msgIdNum = parseInt(msgId, 10);
      const lastIdNum = lastForwardedMessageId ? parseInt(lastForwardedMessageId, 10) : 0;
      if (lastForwardedMessageId && msgIdNum <= lastIdNum) {
        console.log(`[Telegram] Event: skipping already-forwarded id=${msgId}`);
        return;
      }

      const entityUrl = extractEntityUrl(message.entities);
      const casino = detectCasino(message.text);
      console.log(`[Telegram] Event: casino=${casino || "(none)"}`);
      let rolePing: string | null = null;

      if (casino) {
        const roleName = CASINO_ROLES[casino];
        if (roleName) {
          const roleId = await getDiscordRoleId(roleName, guildId);
          if (roleId) rolePing = `<@&${roleId}>`;
        }
      }

      console.log(`[Telegram] Event: forwarding id=${msgId}...`);
      await forwardToDiscord(message.text, rolePing, casino, entityUrl);
      await markMessageForwarded(msgId);
      console.log(`[Telegram] Event: ✅ forwarded id=${msgId}`);
    } catch (err) {
      console.error("[Telegram] Event handler error:", err);
    }
  }, eventFilter);

  console.log(`[Telegram] ✅ Backup event handler registered (filter: ${channelEntity ? 'channel-specific' : 'all chats'})`);

  // Primary: polling every 30 seconds
  startPolling(getDiscordRoleId, guildId);
  console.log(`[Telegram] ✅ Polling started (every ${POLL_INTERVAL_MS / 1000}s)`);
}

// ─── Polling ─────────────────────────────────────────────────────────────────
/**
 * Poll the channel for new messages every POLL_INTERVAL_MS.
 * This is the PRIMARY mechanism for detecting new messages on Cloud Run,
 * where gramjs real-time events are unreliable due to TCP connection kills.
 */
function startPolling(
  getDiscordRoleId: (roleName: string, guildId: string) => Promise<string | null>,
  guildId: string
) {
  // Clear any existing interval
  if (pollingInterval) {
    clearInterval(pollingInterval);
  }

  pollingInterval = setInterval(async () => {
    await pollForNewMessages(getDiscordRoleId, guildId);
  }, POLL_INTERVAL_MS);
}

export function getPollingStatus(): { lastPollTime: Date | null; lastPollStatus: string; pollingActive: boolean } {
  return {
    lastPollTime,
    lastPollStatus,
    pollingActive: pollingInterval !== null,
  };
}

async function pollForNewMessages(
  getDiscordRoleId: (roleName: string, guildId: string) => Promise<string | null>,
  guildId: string
) {
  if (!telegramClient || !isConnected) {
    lastPollStatus = "skipped: client not connected";
    console.log("[Telegram Poll] Client not connected, skipping poll");
    return;
  }
  if (!discordForwardFn) {
    lastPollStatus = "skipped: no Discord forward function";
    console.log("[Telegram Poll] No Discord forward function set, skipping poll");
    return;
  }

  lastPollTime = new Date();

  try {
    // Get the channel entity
    const entity = await telegramClient.getEntity(TELEGRAM_CHANNEL);

    // Determine how many messages to fetch
    // If we have a last forwarded ID, fetch up to 20 recent messages and filter
    // If no last ID (first run), just get the latest 1 message
    // 20 messages covers ~10 minutes of typical casino code traffic (codes post ~every 30s during events)
    const limit = lastForwardedMessageId ? 20 : 1;
    const messages = await telegramClient.getMessages(entity, { limit });

    if (!messages || messages.length === 0) {
      return; // No messages, nothing to do
    }

    // Sort messages by ID ascending (oldest first) so we forward in order
    const sorted = [...messages].sort((a: any, b: any) => a.id - b.id);

    const lastIdNum = lastForwardedMessageId ? parseInt(lastForwardedMessageId, 10) : 0;
    let forwarded = 0;

    for (const msg of sorted) {
      const msgId = String(msg.id);
      const msgIdNum = parseInt(msgId, 10);

      // Skip messages we've already forwarded
      if (msgIdNum <= lastIdNum) {
        continue;
      }

      // Skip messages without text (media-only)
      const text = msg.text || msg.message || "";
      if (!text) {
        // Still mark as forwarded so we don't re-check it
        await markMessageForwarded(msgId);
        continue;
      }

      const msgPreview = text.substring(0, 100).replace(/\n/g, " ");
      console.log(`[Telegram Poll] 📬 New message found (id=${msgId}): "${msgPreview}"`);

      // Extract entity URL from message entities
      const entityUrl = extractEntityUrl(msg.entities);
      if (entityUrl) {
        console.log(`[Telegram Poll] Entity URL: ${entityUrl.substring(0, 80)}...`);
      }

      // Detect casino and get role ping
      const casino = detectCasino(text);
      console.log(`[Telegram Poll] Casino detected: ${casino || "(none)"}`);
      let rolePing: string | null = null;

      if (casino) {
        const roleName = CASINO_ROLES[casino];
        if (roleName) {
          const roleId = await getDiscordRoleId(roleName, guildId);
          if (roleId) {
            rolePing = `<@&${roleId}>`;
            console.log(`[Telegram Poll] Role ping: ${roleName} → <@&${roleId}>`);
          } else {
            console.warn(`[Telegram Poll] No role found for '${roleName}' in guild ${guildId}`);
          }
        }
      }

      console.log(`[Telegram Poll] Forwarding message id=${msgId} to Discord...`);
      await forwardToDiscord(text, rolePing, casino, entityUrl);
      await markMessageForwarded(msgId);
      console.log(`[Telegram Poll] ✅ Message id=${msgId} forwarded successfully`);
      forwarded++;
    }

    if (forwarded > 0) {
      lastPollStatus = `forwarded ${forwarded} message(s) at ${new Date().toISOString()}`;
      console.log(`[Telegram Poll] Forwarded ${forwarded} new message(s)`);
    } else {
      lastPollStatus = `ok, no new messages (checked at ${new Date().toISOString()})`;
    }
  } catch (err) {
    // Don't let one poll failure stop future polls
    const errMsg = (err as Error)?.message || String(err);
    lastPollStatus = `error: ${errMsg}`;
    console.error("[Telegram Poll] ❌ Error during poll:", errMsg);
  }
}

export async function stopTelegramScraper() {
  // Stop polling
  if (pollingInterval) {
    clearInterval(pollingInterval);
    pollingInterval = null;
    console.log("[Telegram] Polling stopped");
  }
  if (telegramClient) {
    try {
      await telegramClient.disconnect();
    } catch {
      // ignore
    }
    telegramClient = null;
    isConnected = false;
    console.log("[Telegram] Disconnected");
  }
}

export async function restartTelegramClient(): Promise<{ ok: boolean; message?: string; error?: string }> {
  try {
    // Stop existing client
    await stopTelegramScraper();
    
    // Clear saved session
    await setSiteSetting(DB_SESSION_KEY, "");
    console.log("[Telegram] Session cleared from database");
    
    try {
      if (fs.existsSync(SESSION_FILE)) {
        fs.unlinkSync(SESSION_FILE);
        console.log("[Telegram] Session file deleted");
      }
    } catch (err) {
      console.warn("[Telegram] Could not delete session file:", err);
    }
    
    // Reset state
    lastForwardedMessageId = "";
    pendingAuthResolve = null;
    isConnected = false;
    
    // Create fresh client with empty session
    const session = new StringSession("");
    telegramClient = new TelegramClient(session, API_ID, API_HASH, {
      connectionRetries: 10,
      retryDelay: 3000,
      autoReconnect: true,
    });
    
    console.log("[Telegram] New client created, starting auth flow...");
    
    // Start the auth flow — this will call phoneCode callback
    await telegramClient.start({
      phoneNumber: PHONE_NUMBER,
      phoneCode: async () => {
        console.log("[Telegram] Waiting for verification code...");
        return new Promise<string>((resolve) => {
          pendingAuthResolve = resolve;
          setTimeout(() => {
            if (pendingAuthResolve) {
              pendingAuthResolve = null;
              resolve("");
            }
          }, 10 * 60 * 1000);
        });
      },
      onError: (err: Error) => {
        console.error("[Telegram] Auth error:", err);
      },
    });
    
    // If we get here, auth succeeded
    isConnected = true;
    console.log("[Telegram] Connected successfully after restart");
    
    // Save session
    try {
      const newSession = String(telegramClient.session.save());
      if (newSession && newSession.length > 10) {
        await saveSession(newSession);
      }
    } catch (saveErr) {
      console.error("[Telegram] Error saving session after restart:", saveErr);
    }

    // Re-register event handler and polling using stored callbacks
    if (_getDiscordRoleId && _guildId) {
      await registerHandlersAndPolling(_getDiscordRoleId, _guildId);
    } else {
      console.warn("[Telegram] Cannot register handlers after restart: missing Discord callbacks");
    }
    
    return { ok: true, message: "Telegram client restarted and connected. Polling active." };
  } catch (err) {
    const errorMsg = err instanceof Error ? err.message : String(err);
    console.error("[Telegram] Error restarting client:", err);
    // If the error is that we're waiting for code, that's actually success
    if (errorMsg.includes("waiting") || errorMsg.includes("phoneCode")) {
      return { ok: true, message: "Telegram client restarted. Waiting for verification code." };
    }
    return { ok: false, error: errorMsg };
  }
}

// ─── Test: fetch latest message from channel ─────────────────────────────────
/**
 * Fetches the most recent message from the target channel and runs it through
 * the same forwarding logic used for live messages.
 * Returns the message text that was forwarded, or an error string.
 */
export async function fetchAndForwardLatestMessage(): Promise<{ ok: boolean; message?: string; error?: string }> {
  if (!telegramClient || !isConnected) {
    return { ok: false, error: "Telegram client is not connected" };
  }
  if (!discordForwardFn) {
    return { ok: false, error: "Discord forward function not set" };
  }

  try {
    // Get the channel entity
    const entity = await telegramClient.getEntity(TELEGRAM_CHANNEL);

    // Fetch the last 1 message from the channel
    const messages = await telegramClient.getMessages(entity, { limit: 1 });

    if (!messages || messages.length === 0) {
      return { ok: false, error: "No messages found in channel" };
    }

    const latest = messages[0];
    const text = latest.text || latest.message || "";

    if (!text) {
      return { ok: false, error: "Latest message has no text content" };
    }

    console.log(`[Telegram Test] Forwarding latest message: ${text.substring(0, 100)}...`);

    // Extract entity URL from message entities (TextUrl type)
    const entityUrl = extractEntityUrl(latest.entities);
    if (entityUrl) {
      console.log(`[Telegram Test] Entity URL found: ${entityUrl.substring(0, 80)}...`);
    }

    // Detect casino and get role ping
    const casino = detectCasino(text);
    let rolePing: string | null = null;

    if (casino && _getDiscordRoleId && _guildId) {
      const roleName = CASINO_ROLES[casino];
      if (roleName) {
        console.log(`[Telegram Test] Looking up role '${roleName}' in guild ${_guildId}`);
        const roleId = await _getDiscordRoleId(roleName, _guildId);
        if (roleId) {
          rolePing = `<@&${roleId}>`;
          console.log(`[Telegram Test] Found role ID ${roleId} for casino '${casino}'`);
        } else {
          console.warn(`[Telegram Test] No role ID found for '${roleName}' in guild ${_guildId}`);
        }
      }
    } else if (casino) {
      console.warn(`[Telegram Test] Casino detected ('${casino}') but Discord role lookup not available`);
    }

    await forwardToDiscord(text, rolePing, casino, entityUrl);

    // Mark as forwarded so the real-time listener doesn't re-send it
    const latestId = String(latest.id);
    await markMessageForwarded(latestId);
    console.log(`[Telegram Test] Marked message id=${latestId} as forwarded`);

    return { ok: true, message: text };
  } catch (err: any) {
    console.error("[Telegram Test] Error fetching latest message:", err);
    return { ok: false, error: err?.message || String(err) };
  }
}
