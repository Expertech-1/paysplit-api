import { Router, type RequestHandler } from 'express';
import { requireAuthContext } from '../../http/middleware/require-auth.js';
import type { RateLimiters } from '../../http/rate-limits.js';
import { getRequestContext } from '../../http/request-context.js';
import { parse } from '../../http/validate.js';
import type { AuthService } from './auth.service.js';
import {
  changePasswordBody,
  emailBody,
  loginBody,
  refreshTokenBody,
  registerBody,
  resetPasswordBody,
  tokenBody,
} from './auth.schemas.js';

const CHECK_EMAIL_MESSAGE = 'If the details are valid, we have sent an email with next steps.';

export function createAuthRouter(deps: {
  authService: AuthService;
  requireAuth: RequestHandler;
  rateLimiters: RateLimiters;
}): Router {
  const { authService, requireAuth, rateLimiters } = deps;
  const router = Router();
  router.use(rateLimiters.authByIp);

  router.post('/register', async (req, res) => {
    const body = parse(registerBody, req.body);
    await authService.register(body, getRequestContext(req));
    res.status(202).json({ message: CHECK_EMAIL_MESSAGE });
  });

  router.post('/verify-email', async (req, res) => {
    const { token } = parse(tokenBody, req.body);
    await authService.verifyEmail(token, getRequestContext(req));
    res.status(204).end();
  });

  router.post('/resend-verification', rateLimiters.emailActionsByEmail, async (req, res) => {
    const { email } = parse(emailBody, req.body);
    await authService.resendVerification(email);
    res.status(202).json({ message: CHECK_EMAIL_MESSAGE });
  });

  router.post('/login', rateLimiters.loginByEmail, async (req, res) => {
    const { email, password } = parse(loginBody, req.body);
    res.json(await authService.login(email, password, getRequestContext(req)));
  });

  router.post('/refresh', async (req, res) => {
    const { refreshToken } = parse(refreshTokenBody, req.body);
    res.json(await authService.refresh(refreshToken, getRequestContext(req)));
  });

  router.post('/logout', async (req, res) => {
    const { refreshToken } = parse(refreshTokenBody, req.body);
    await authService.logout(refreshToken, getRequestContext(req));
    res.status(204).end();
  });

  router.post('/logout-all', requireAuth, async (req, res) => {
    const { userId } = requireAuthContext(req);
    await authService.logoutAll(userId, getRequestContext(req));
    res.status(204).end();
  });

  router.post('/forgot-password', rateLimiters.emailActionsByEmail, async (req, res) => {
    const { email } = parse(emailBody, req.body);
    await authService.requestPasswordReset(email, getRequestContext(req));
    res.status(202).json({ message: CHECK_EMAIL_MESSAGE });
  });

  router.post('/reset-password', async (req, res) => {
    const { token, password } = parse(resetPasswordBody, req.body);
    await authService.resetPassword(token, password, getRequestContext(req));
    res.status(204).end();
  });

  router.post('/change-password', requireAuth, async (req, res) => {
    const { userId } = requireAuthContext(req);
    const body = parse(changePasswordBody, req.body);
    await authService.changePassword(userId, body, getRequestContext(req));
    res.status(204).end();
  });

  return router;
}
