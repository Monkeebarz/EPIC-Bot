import { z } from "zod";
import { COOKIE_NAME } from "@shared/const";
import { getSessionCookieOptions } from "./_core/cookies";
import { systemRouter } from "./_core/systemRouter";
import { publicProcedure, router } from "./_core/trpc";
import { TRPCError } from "@trpc/server";
import {
  getLeaderboardPlayers, addLeaderboardPlayer, updateLeaderboardPlayer, deleteLeaderboardPlayer,
  getScheduleGames, addScheduleGame, updateScheduleGame, deleteScheduleGame,
  getChampions, addChampion, updateChampion, deleteChampion,
  getSiteSettings, setSiteSetting,
  getGalleryImages, addGalleryImage, deleteGalleryImage,
  upsertDiscordMember, getDiscordMemberByDiscordId,
  upsertRsvp, deleteRsvp, getGameRsvps, getMemberRsvp,
} from "./db";

const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || "epic2024";

const adminProcedure = publicProcedure.use(async ({ ctx, next }) => {
  const adminToken = ctx.req.headers['x-admin-token'] as string | undefined;
  if (!adminToken || adminToken !== ADMIN_PASSWORD) {
    throw new TRPCError({ code: 'UNAUTHORIZED', message: 'Invalid admin credentials' });
  }
  return next({ ctx });
});

export const appRouter = router({
  system: systemRouter,
  auth: router({
    me: publicProcedure.query(opts => opts.ctx.user),
    logout: publicProcedure.mutation(({ ctx }) => {
      const cookieOptions = getSessionCookieOptions(ctx.req);
      ctx.res.clearCookie(COOKIE_NAME, { ...cookieOptions, maxAge: -1 });
      return { success: true } as const;
    }),
    adminLogin: publicProcedure
      .input(z.object({ password: z.string() }))
      .mutation(({ input }) => {
        if (input.password !== ADMIN_PASSWORD) {
          throw new TRPCError({ code: 'UNAUTHORIZED', message: 'Invalid admin password' });
        }
        return { success: true, token: ADMIN_PASSWORD };
      }),
  }),

  leaderboard: router({
    list: publicProcedure.query(async () => getLeaderboardPlayers()),
    add: adminProcedure
      .input(z.object({
        name: z.string().min(1),
        points: z.number().int().min(0).default(0),
        gamesPlayed: z.number().int().min(0).default(0),
        wins: z.number().int().min(0).default(0),
      }))
      .mutation(async ({ input }) => { await addLeaderboardPlayer(input); return { success: true }; }),
    update: adminProcedure
      .input(z.object({
        id: z.number().int(),
        name: z.string().min(1).optional(),
        points: z.number().int().min(0).optional(),
        gamesPlayed: z.number().int().min(0).optional(),
        wins: z.number().int().min(0).optional(),
        sortOrder: z.number().int().optional(),
      }))
      .mutation(async ({ input }) => { const { id, ...data } = input; await updateLeaderboardPlayer(id, data); return { success: true }; }),
    delete: adminProcedure
      .input(z.object({ id: z.number().int() }))
      .mutation(async ({ input }) => { await deleteLeaderboardPlayer(input.id); return { success: true }; }),
  }),

  schedule: router({
    list: publicProcedure.query(async () => getScheduleGames()),
    add: adminProcedure
      .input(z.object({
        title: z.string().min(1),
        date: z.string().min(1),
        time: z.string().min(1),
        buyIn: z.string().min(1),
        gameType: z.string().min(1),
        description: z.string().optional(),
      }))
      .mutation(async ({ input }) => { await addScheduleGame(input); return { success: true }; }),
    update: adminProcedure
      .input(z.object({
        id: z.number().int(),
        title: z.string().min(1).optional(),
        date: z.string().optional(),
        time: z.string().optional(),
        buyIn: z.string().optional(),
        gameType: z.string().optional(),
        description: z.string().optional(),
      }))
      .mutation(async ({ input }) => { const { id, ...data } = input; await updateScheduleGame(id, data); return { success: true }; }),
    delete: adminProcedure
      .input(z.object({ id: z.number().int() }))
      .mutation(async ({ input }) => { await deleteScheduleGame(input.id); return { success: true }; }),
  }),

  champions: router({
    list: publicProcedure.query(async () => getChampions()),
    add: adminProcedure
      .input(z.object({
        season: z.number().int().min(1),
        championName: z.string().min(1),
        startDate: z.string().min(1),
        endDate: z.string().min(1),
        playersOutlasted: z.number().int().min(0).default(0),
        description: z.string().optional(),
        imageUrl: z.string().optional(),
      }))
      .mutation(async ({ input }) => { await addChampion(input); return { success: true }; }),
    update: adminProcedure
      .input(z.object({
        id: z.number().int(),
        season: z.number().int().min(1).optional(),
        championName: z.string().min(1).optional(),
        startDate: z.string().optional(),
        endDate: z.string().optional(),
        playersOutlasted: z.number().int().min(0).optional(),
        description: z.string().optional(),
        imageUrl: z.string().optional(),
      }))
      .mutation(async ({ input }) => { const { id, ...data } = input; await updateChampion(id, data); return { success: true }; }),
    delete: adminProcedure
      .input(z.object({ id: z.number().int() }))
      .mutation(async ({ input }) => { await deleteChampion(input.id); return { success: true }; }),
  }),

  settings: router({
    get: publicProcedure.query(async () => getSiteSettings()),
    set: adminProcedure
      .input(z.object({ key: z.string().min(1), value: z.string() }))
      .mutation(async ({ input }) => { await setSiteSetting(input.key, input.value); return { success: true }; }),
    setMany: adminProcedure
      .input(z.array(z.object({ key: z.string().min(1), value: z.string() })))
      .mutation(async ({ input }) => {
        for (const { key, value } of input) { await setSiteSetting(key, value); }
        return { success: true };
      }),
  }),

  gallery: router({
    list: publicProcedure.query(async () => getGalleryImages()),
    add: adminProcedure
      .input(z.object({ url: z.string().min(1), fileName: z.string().optional() }))
      .mutation(async ({ input }) => {
        let finalUrl = input.url;
        if (input.url.startsWith('data:')) {
          const { storagePut } = await import('./storage');
          const base64Data = input.url.split(',')[1];
          const buffer = Buffer.from(base64Data, 'base64');
          const fileName = input.fileName || `gallery-${Date.now()}.png`;
          const result = await storagePut(`gallery/${fileName}`, buffer, 'image/png');
          finalUrl = result.url;
        }
        await addGalleryImage({ url: finalUrl, sortOrder: 0 });
        return { success: true };
      }),
    delete: adminProcedure
      .input(z.object({ id: z.number().int() }))
      .mutation(async ({ input }) => { await deleteGalleryImage(input.id); return { success: true }; }),
  }),

  discord: router({
    getLoginUrl: publicProcedure.query(() => {
      const clientId = process.env.DISCORD_CLIENT_ID;
      const redirectUri = process.env.DISCORD_REDIRECT_URI;
      if (!clientId || !redirectUri) throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: 'Discord OAuth not configured' });
      const scope = 'identify';
      return `https://discord.com/api/oauth2/authorize?client_id=${clientId}&redirect_uri=${encodeURIComponent(redirectUri)}&response_type=code&scope=${scope}`;
    }),
    callback: publicProcedure
      .input(z.object({ code: z.string(), state: z.string().optional() }))
      .mutation(async ({ input }) => {
        const clientId = process.env.DISCORD_CLIENT_ID;
        const clientSecret = process.env.DISCORD_CLIENT_SECRET;
        const redirectUri = process.env.DISCORD_REDIRECT_URI;
        if (!clientId || !clientSecret || !redirectUri) throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: 'Discord OAuth not configured' });
        
        // Exchange code for access token
        const tokenResponse = await fetch('https://discord.com/api/v10/oauth2/token', {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            client_id: clientId,
            client_secret: clientSecret,
            code: input.code,
            grant_type: 'authorization_code',
            redirect_uri: redirectUri,
          }).toString(),
        });
        
        if (!tokenResponse.ok) throw new TRPCError({ code: 'UNAUTHORIZED', message: 'Failed to exchange Discord code' });
        const tokenData = await tokenResponse.json() as { access_token: string };
        
        // Get user info
        const userResponse = await fetch('https://discord.com/api/v10/users/@me', {
          headers: { Authorization: `Bearer ${tokenData.access_token}` },
        });
        
        if (!userResponse.ok) throw new TRPCError({ code: 'UNAUTHORIZED', message: 'Failed to fetch Discord user' });
        const userData = await userResponse.json() as { id: string; username: string; avatar: string | null };
        
        // Store/update member in database
        const member = await upsertDiscordMember({
          discordId: userData.id,
          username: userData.username,
          avatar: userData.avatar ? `https://cdn.discordapp.com/avatars/${userData.id}/${userData.avatar}.png` : null,
        });
        
        return { success: true, member };
      }),
  }),

  rsvp: router({
    list: publicProcedure
      .input(z.object({ gameId: z.number().int() }))
      .query(async ({ input }) => {
        const rsvps = await getGameRsvps(input.gameId);
        return rsvps;
      }),
    set: publicProcedure
      .input(z.object({ gameId: z.number().int(), memberId: z.number().int(), status: z.enum(['attending', 'not_attending']) }))
      .mutation(async ({ input }) => {
        await upsertRsvp(input.gameId, input.memberId, input.status);
        return { success: true };
      }),
    delete: publicProcedure
      .input(z.object({ gameId: z.number().int(), memberId: z.number().int() }))
      .mutation(async ({ input }) => {
        await deleteRsvp(input.gameId, input.memberId);
        return { success: true };
      }),
    getMemberRsvp: publicProcedure
      .input(z.object({ gameId: z.number().int(), memberId: z.number().int() }))
      .query(async ({ input }) => {
        return await getMemberRsvp(input.gameId, input.memberId);
      }),
  }),
});

export type AppRouter = typeof appRouter;
