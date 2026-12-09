import type { z } from 'zod';
import type { ZodOpenApiOperationObject, ZodOpenApiPathsObject } from 'zod-openapi';
import { bearerAuth, errorResponses, jsonBody, jsonResponse } from '../../openapi/common.js';
import {
  acceptedResponse,
  authTokensResponse,
  changePasswordBody,
  emailBody,
  loginBody,
  refreshTokenBody,
  registerBody,
  resetPasswordBody,
  tokenBody,
} from './auth.schemas.js';

const noContent = { '204': { description: 'Done' } };
const accepted = {
  '202': jsonResponse(
    'Accepted; the same response whether or not the email is registered',
    acceptedResponse,
  ),
};

function post(
  summary: string,
  body: z.ZodType,
  responses: ZodOpenApiOperationObject['responses'],
  options: { authenticated?: boolean } = {},
): { post: ZodOpenApiOperationObject } {
  return {
    post: {
      tags: ['Auth'],
      summary,
      requestBody: jsonBody(body),
      responses,
      ...(options.authenticated && { security: bearerAuth }),
    },
  };
}

export const authPaths: ZodOpenApiPathsObject = {
  '/v1/auth/register': post('Create an account and send a verification email', registerBody, {
    ...accepted,
    ...errorResponses(400, 413, 429),
  }),
  '/v1/auth/verify-email': post('Verify an email address with the emailed token', tokenBody, {
    ...noContent,
    ...errorResponses(400, 429),
  }),
  '/v1/auth/resend-verification': post('Send a new verification email', emailBody, {
    ...accepted,
    ...errorResponses(400, 429),
  }),
  '/v1/auth/login': post(
    'Sign in; returns tokens for the web server to keep in cookies',
    loginBody,
    {
      '200': jsonResponse('Signed in', authTokensResponse),
      ...errorResponses(400, 401, 429),
    },
  ),
  '/v1/auth/refresh': post(
    'Rotate the refresh token and issue a new access token',
    refreshTokenBody,
    {
      '200': jsonResponse('New tokens; the old refresh token is spent', authTokensResponse),
      ...errorResponses(400, 401, 429),
    },
  ),
  '/v1/auth/logout': post('End the session that owns this refresh token', refreshTokenBody, {
    ...noContent,
    ...errorResponses(400, 429),
  }),
  '/v1/auth/logout-all': {
    post: {
      tags: ['Auth'],
      summary: 'End every session of the signed-in user',
      security: bearerAuth,
      responses: { ...noContent, ...errorResponses(401, 429) },
    },
  },
  '/v1/auth/forgot-password': post('Email a password reset link', emailBody, {
    ...accepted,
    ...errorResponses(400, 429),
  }),
  '/v1/auth/reset-password': post(
    'Set a new password with the emailed token; ends every session',
    resetPasswordBody,
    { ...noContent, ...errorResponses(400, 429) },
  ),
  '/v1/auth/change-password': post(
    'Change the password; ends every session',
    changePasswordBody,
    { ...noContent, ...errorResponses(400, 401, 429) },
    { authenticated: true },
  ),
};
