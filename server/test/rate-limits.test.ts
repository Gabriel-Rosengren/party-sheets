import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { CREDENTIAL_ATTEMPTS_PER_WINDOW } from '../src/routes/auth';
import { createServer } from '../src/server';
import { uniqueEmail } from './helpers';

/** One failed sign-in, claiming to come from `forwardedFor` if given. */
const failedSignIn = (app: Parameters<typeof request>[0], forwardedFor?: string) => {
  const req = request(app)
    .post('/api/auth/login')
    .send({ email: uniqueEmail('nobody'), password: 'not-the-password' });
  return forwardedFor ? req.set('X-Forwarded-For', forwardedFor) : req;
};

describe('sign-in rate limit', () => {
  it('can not be dodged with a made-up X-Forwarded-For when no proxy is trusted', async () => {
    const { app } = createServer({ rateLimits: true, trustProxy: 0 });

    const statuses: number[] = [];
    for (let i = 0; i <= CREDENTIAL_ATTEMPTS_PER_WINDOW; i++) {
      // A new "IP" every time, as an attacker rotating the header would send.
      const res = await failedSignIn(app, `203.0.113.${i}`);
      statuses.push(res.status);
    }

    expect(statuses.slice(0, -1).every((s) => s === 401)).toBe(true);
    expect(statuses.at(-1)).toBe(429);
  });

  it('uses the address a trusted proxy reports, so clients behind it are limited apart', async () => {
    const { app } = createServer({ rateLimits: true, trustProxy: 1 });

    for (let i = 0; i < CREDENTIAL_ATTEMPTS_PER_WINDOW; i++) {
      await failedSignIn(app, '198.51.100.1').expect(401);
    }
    await failedSignIn(app, '198.51.100.1').expect(429);
    // Another client, as reported by the same proxy, still gets through.
    await failedSignIn(app, '198.51.100.2').expect(401);
  });
});
