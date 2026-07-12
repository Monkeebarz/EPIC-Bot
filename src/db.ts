import { eq, asc, and } from "drizzle-orm";
import { drizzle } from "drizzle-orm/mysql2";
import {
  InsertUser, users,
  leaderboardPlayers, InsertLeaderboardPlayer,
  scheduleGames, InsertScheduleGame,
  champions, InsertChampion,
  siteSettings,
  galleryImages, InsertGalleryImage,
  discordMembers, InsertDiscordMember, DiscordMember,
  gameRsvps, InsertGameRsvp, GameRsvp,
} from "../drizzle/schema";
import { ENV } from './_core/env';

let _db: ReturnType<typeof drizzle> | null = null;

// Lazily create the drizzle instance so local tooling can run without a DB.
export async function getDb() {
  if (!_db && process.env.DATABASE_URL) {
    try {
      _db = drizzle(process.env.DATABASE_URL);
    } catch (error) {
      console.warn("[Database] Failed to connect:", error);
      _db = null;
    }
  }
  return _db;
}

export async function upsertUser(user: InsertUser): Promise<void> {
  if (!user.openId) {
    throw new Error("User openId is required for upsert");
  }

  const db = await getDb();
  if (!db) {
    console.warn("[Database] Cannot upsert user: database not available");
    return;
  }

  try {
    const values: InsertUser = {
      openId: user.openId,
    };
    const updateSet: Record<string, unknown> = {};

    const textFields = ["name", "email", "loginMethod"] as const;
    type TextField = (typeof textFields)[number];

    const assignNullable = (field: TextField) => {
      const value = user[field];
      if (value === undefined) return;
      const normalized = value ?? null;
      values[field] = normalized;
      updateSet[field] = normalized;
    };

    textFields.forEach(assignNullable);

    if (user.lastSignedIn !== undefined) {
      values.lastSignedIn = user.lastSignedIn;
      updateSet.lastSignedIn = user.lastSignedIn;
    }
    if (user.role !== undefined) {
      values.role = user.role;
      updateSet.role = user.role;
    } else if (user.openId === ENV.ownerOpenId) {
      values.role = 'admin';
      updateSet.role = 'admin';
    }

    if (!values.lastSignedIn) {
      values.lastSignedIn = new Date();
    }

    if (Object.keys(updateSet).length === 0) {
      updateSet.lastSignedIn = new Date();
    }

    await db.insert(users).values(values).onDuplicateKeyUpdate({
      set: updateSet,
    });
  } catch (error) {
    console.error("[Database] Failed to upsert user:", error);
    throw error;
  }
}

export async function getUserByOpenId(openId: string) {
  const db = await getDb();
  if (!db) {
    console.warn("[Database] Cannot get user: database not available");
    return undefined;
  }

  const result = await db.select().from(users).where(eq(users.openId, openId)).limit(1);

  return result.length > 0 ? result[0] : undefined;
}

// ─── Leaderboard ─────────────────────────────────────────────────────────────

export async function getLeaderboardPlayers() {
  const db = await getDb();
  if (!db) return [];
  return db.select().from(leaderboardPlayers).orderBy(asc(leaderboardPlayers.sortOrder), asc(leaderboardPlayers.id));
}

export async function addLeaderboardPlayer(data: Omit<InsertLeaderboardPlayer, 'id' | 'createdAt' | 'updatedAt'>) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  const existing = await db.select().from(leaderboardPlayers);
  const maxOrder = existing.length > 0 ? Math.max(...existing.map(p => p.sortOrder)) : 0;
  await db.insert(leaderboardPlayers).values({ ...data, sortOrder: maxOrder + 1 });
}

export async function updateLeaderboardPlayer(id: number, data: Partial<Omit<InsertLeaderboardPlayer, 'id' | 'createdAt' | 'updatedAt'>>) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  await db.update(leaderboardPlayers).set(data).where(eq(leaderboardPlayers.id, id));
}

export async function deleteLeaderboardPlayer(id: number) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  await db.delete(leaderboardPlayers).where(eq(leaderboardPlayers.id, id));
}

// ─── Schedule ─────────────────────────────────────────────────────────────────

export async function getScheduleGames() {
  const db = await getDb();
  if (!db) return [];
  return db.select().from(scheduleGames).orderBy(asc(scheduleGames.date), asc(scheduleGames.time));
}

export async function addScheduleGame(data: Omit<InsertScheduleGame, 'id' | 'createdAt' | 'updatedAt'>) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  await db.insert(scheduleGames).values(data);
}

export async function updateScheduleGame(id: number, data: Partial<Omit<InsertScheduleGame, 'id' | 'createdAt' | 'updatedAt'>>) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  await db.update(scheduleGames).set(data).where(eq(scheduleGames.id, id));
}

export async function deleteScheduleGame(id: number) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  await db.delete(scheduleGames).where(eq(scheduleGames.id, id));
}

// ─── Champions ───────────────────────────────────────────────────────────────

export async function getChampions() {
  const db = await getDb();
  if (!db) return [];
  return db.select().from(champions).orderBy(asc(champions.season));
}

export async function addChampion(data: Omit<InsertChampion, 'id' | 'createdAt' | 'updatedAt'>) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  const existing = await db.select().from(champions);
  const maxOrder = existing.length > 0 ? Math.max(...existing.map(c => c.sortOrder)) : 0;
  await db.insert(champions).values({ ...data, sortOrder: maxOrder + 1 });
}

export async function updateChampion(id: number, data: Partial<Omit<InsertChampion, 'id' | 'createdAt' | 'updatedAt'>>) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  await db.update(champions).set(data).where(eq(champions.id, id));
}

export async function deleteChampion(id: number) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  await db.delete(champions).where(eq(champions.id, id));
}

// ─── Site Settings ────────────────────────────────────────────────────────────

export async function getSiteSettings(): Promise<Record<string, string>> {
  const db = await getDb();
  if (!db) return {};
  const rows = await db.select().from(siteSettings);
  return Object.fromEntries(rows.map(r => [r.key, r.value ?? '']));
}

export async function setSiteSetting(key: string, value: string) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  await db.insert(siteSettings).values({ key, value }).onDuplicateKeyUpdate({ set: { value } });
}

// ─── Gallery ─────────────────────────────────────────────────────────────────

export async function getGalleryImages() {
  const db = await getDb();
  if (!db) return [];
  return db.select().from(galleryImages).orderBy(asc(galleryImages.sortOrder), asc(galleryImages.id));
}

export async function addGalleryImage(data: Omit<InsertGalleryImage, 'id' | 'createdAt'>) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  const existing = await db.select().from(galleryImages);
  const maxOrder = existing.length > 0 ? Math.max(...existing.map(g => g.sortOrder)) : 0;
  await db.insert(galleryImages).values({ ...data, sortOrder: maxOrder + 1 });
}

export async function deleteGalleryImage(id: number) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  await db.delete(galleryImages).where(eq(galleryImages.id, id));
}

// Discord members
export async function upsertDiscordMember(data: InsertDiscordMember): Promise<DiscordMember> {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  
  const existing = await db.select().from(discordMembers).where(eq(discordMembers.discordId, data.discordId!));
  
  if (existing.length > 0) {
    await db.update(discordMembers)
      .set({ username: data.username, avatar: data.avatar, updatedAt: new Date() })
      .where(eq(discordMembers.discordId, data.discordId!));
    return existing[0];
  }
  
  await db.insert(discordMembers).values(data);
  const result = await db.select().from(discordMembers).where(eq(discordMembers.discordId, data.discordId!));
  return result[0];
}

export async function getDiscordMemberById(id: number): Promise<DiscordMember | undefined> {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  const result = await db.select().from(discordMembers).where(eq(discordMembers.id, id));
  return result[0];
}

export async function getDiscordMemberByDiscordId(discordId: string): Promise<DiscordMember | undefined> {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  const result = await db.select().from(discordMembers).where(eq(discordMembers.discordId, discordId));
  return result[0];
}

// RSVPs
export async function upsertRsvp(gameId: number, memberId: number, status: 'attending' | 'not_attending'): Promise<GameRsvp> {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  
  const existing = await db.select().from(gameRsvps)
    .where(and(eq(gameRsvps.gameId, gameId), eq(gameRsvps.memberId, memberId)));
  
  if (existing.length > 0) {
    await db.update(gameRsvps)
      .set({ status, updatedAt: new Date() })
      .where(and(eq(gameRsvps.gameId, gameId), eq(gameRsvps.memberId, memberId)));
    return existing[0];
  }
  
  await db.insert(gameRsvps).values({ gameId, memberId, status });
  const result = await db.select().from(gameRsvps)
    .where(and(eq(gameRsvps.gameId, gameId), eq(gameRsvps.memberId, memberId)));
  return result[0];
}

export async function deleteRsvp(gameId: number, memberId: number): Promise<void> {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  await db.delete(gameRsvps)
    .where(and(eq(gameRsvps.gameId, gameId), eq(gameRsvps.memberId, memberId)));
}

export async function getGameRsvps(gameId: number) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  return db.select({
    id: gameRsvps.id,
    gameId: gameRsvps.gameId,
    memberId: gameRsvps.memberId,
    status: gameRsvps.status,
    discordUsername: discordMembers.username,
    discordAvatar: discordMembers.avatar,
  }).from(gameRsvps)
    .leftJoin(discordMembers, eq(gameRsvps.memberId, discordMembers.id))
    .where(eq(gameRsvps.gameId, gameId));
}

export async function getMemberRsvp(gameId: number, memberId: number): Promise<GameRsvp | undefined> {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  const result = await db.select().from(gameRsvps)
    .where(and(eq(gameRsvps.gameId, gameId), eq(gameRsvps.memberId, memberId)));
  return result[0];
}

// Helper to find player by name (for slash commands) - case-insensitive
export async function findPlayerByName(name: string) {
  const db = await getDb();
  if (!db) return undefined;
  // Get all players and do case-insensitive match (MySQL collation may vary)
  const allPlayers = await db.select().from(leaderboardPlayers);
  const match = allPlayers.find(p => p.name.toLowerCase().trim() === name.toLowerCase().trim());
  return match || undefined;
}

// Helper to remove points from player
export async function removePointsFromPlayer(name: string, pointsToRemove: number) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  const player = await findPlayerByName(name);
  if (!player) throw new Error(`Player "${name}" not found`);
  const newPoints = Math.max(0, player.points - pointsToRemove);
  await db.update(leaderboardPlayers).set({ points: newPoints }).where(eq(leaderboardPlayers.id, player.id));
}

// Helper to get game by ID
export async function getScheduleGameById(id: number) {
  const db = await getDb();
  if (!db) return undefined;
  const result = await db.select().from(scheduleGames).where(eq(scheduleGames.id, id)).limit(1);
  return result.length > 0 ? result[0] : undefined;
}
