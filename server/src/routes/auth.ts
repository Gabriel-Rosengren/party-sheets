import { Router, type Request, type Response } from 'express';
import bcrypt from 'bcrypt';
import rateLimit from 'express-rate-limit';
import { ACCOUNT_HEADER, loginSchema, registerSchema } from '@party-sheets/shared';
import { prisma } from '../db';
import { isUniqueViolation } from '../lib/db-errors';
import { conflict, notFound, unauthorized } from '../lib/http-error';
import { authedUserId, requireAuth } from '../auth/require-auth';
import {
  LEGACY_SESSION_COOKIE,
  MAX_ACCOUNTS_PER_BROWSER,
  clearSessionCookieOptions,
  createSession,
  revokeSession,
  sessionCookieName,
  sessionCookieOptions,
  sessionForAccount,
  sessionsInJar,
} from '../auth/session';
import type { RealtimeNotifier } from '../realtime/notifier';
import { toPublicUser } from '../serializers';

// Native bcrypt hashes on libuv's thread pool. A pure-JS hash would run on the main thread
// and stall every other request while someone signs in.
const BCRYPT_ROUNDS = 12;
// Compared against when the email is unknown, so response time doesn't reveal which
// emails are registered.
const DUMMY_HASH = bcrypt.hashSync('timing-equaliser', BCRYPT_ROUNDS);

/** Sign-ins and sign-ups allowed per client IP in each 15-minute window. */
export const CREDENTIAL_ATTEMPTS_PER_WINDOW = 20;

export const authRouter = (realtime: RealtimeNotifier, { rateLimits }: { rateLimits: boolean }) => {
  const router = Router();

  // Keyed by client IP, which is only trustworthy with the right TRUST_PROXY (see env.ts).
  const credentialLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: CREDENTIAL_ATTEMPTS_PER_WINDOW,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    skip: () => !rateLimits,
    message: { error: 'Too many attempts, try again later' },
  });

  /**
   * Signs a session out. The row goes first: the sockets closed next make their tabs check
   * who they are, and that check must already see the session as gone, even though this
   * browser may not have applied the cleared cookie yet.
   */
  const endSession = async (res: Response, userId: string, sessionId: string) => {
    await revokeSession(sessionId);
    res.clearCookie(sessionCookieName(userId), clearSessionCookieOptions);
    realtime.sessionEnded(sessionId);
  };

  /**
   * Signs `userId` in next to the browser's other accounts. Other accounts are left alone
   * (that's what keeps other tabs on their own account), except the oldest ones beyond the
   * per-browser limit. If the browser already has an active session for `userId`, it is
   * kept as is, so its open tabs and sockets carry on.
   */
  const startSession = async (req: Request, res: Response, userId: string) => {
    const sessions = await sessionsInJar(req.cookies ?? {});
    const others = sessions.filter((s) => s.userId !== userId);
    for (const stale of others.slice(MAX_ACCOUNTS_PER_BROWSER - 1)) {
      await endSession(res, stale.userId, stale.sessionId);
    }
    if (req.cookies?.[LEGACY_SESSION_COOKIE]) {
      res.clearCookie(LEGACY_SESSION_COOKIE, clearSessionCookieOptions);
    }
    if (!sessions.some((s) => s.userId === userId)) {
      res.cookie(sessionCookieName(userId), await createSession(userId), sessionCookieOptions);
    }
  };

  router.post('/register', credentialLimiter, async (req, res) => {
    const input = registerSchema.parse(req.body);

    const emailTaken = () => conflict('An account with that email already exists');

    // Cheap early answer for the common case, before spending time on the password hash.
    const existing = await prisma.user.findUnique({ where: { email: input.email } });
    if (existing) throw emailTaken();

    const passwordHash = await bcrypt.hash(input.password, BCRYPT_ROUNDS);
    const user = await prisma.user
      .create({ data: { email: input.email, displayName: input.displayName, passwordHash } })
      .catch((err: unknown) => {
        // Another sign-up with this email got in between the check above and this write.
        throw isUniqueViolation(err) ? emailTaken() : err;
      });

    await startSession(req, res, user.id);
    res.status(201).json({ user: toPublicUser(user) });
  });

  router.post('/login', credentialLimiter, async (req, res) => {
    const input = loginSchema.parse(req.body);

    const user = await prisma.user.findUnique({ where: { email: input.email } });
    const passwordMatches = await bcrypt.compare(input.password, user?.passwordHash ?? DUMMY_HASH);
    if (!user || !passwordMatches) throw unauthorized('Invalid email or password');

    await startSession(req, res, user.id);
    res.json({ user: toPublicUser(user) });
  });

  // Signs out only the account this tab acts as; other accounts stay signed in.
  router.post('/logout', async (req, res) => {
    const session = await sessionForAccount(req.cookies ?? {}, req.get(ACCOUNT_HEADER));
    if (session) await endSession(res, session.userId, session.sessionId);
    res.status(204).end();
  });

  router.get('/me', requireAuth, async (req, res) => {
    const user = await prisma.user.findUnique({ where: { id: authedUserId(req) } });
    if (!user) throw notFound('User no longer exists');
    res.json({ user: toPublicUser(user) });
  });

  /** Accounts signed in on this browser, most recent first. A new tab picks from these. */
  router.get('/accounts', async (req, res) => {
    const sessions = await sessionsInJar(req.cookies ?? {});
    const users = await prisma.user.findMany({
      where: { id: { in: sessions.map((s) => s.userId) } },
    });
    // Keep the sessions' order (most recent first); skip users that were deleted.
    const usersById = new Map(users.map((u) => [u.id, u]));
    const accounts = sessions.flatMap((s) => {
      const user = usersById.get(s.userId);
      return user ? [toPublicUser(user)] : [];
    });
    res.json({ accounts });
  });

  return router;
};
