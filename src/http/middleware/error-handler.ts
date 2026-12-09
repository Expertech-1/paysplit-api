import * as Sentry from '@sentry/node';
import type { ErrorRequestHandler, RequestHandler } from 'express';
import { withoutQueryParams } from '../../db/errors.js';
import { AppError } from '../../lib/errors.js';
import type { Logger } from '../../lib/logger.js';

interface BodyParserError {
  type: string;
  status: number;
}

function isBodyParserError(error: unknown): error is BodyParserError {
  return typeof error === 'object' && error !== null && 'type' in error && 'status' in error;
}

/** Maps errors thrown before our handlers run (malformed or oversized JSON) to AppErrors. */
function toAppError(error: unknown): AppError | null {
  if (error instanceof AppError) return error;
  if (isBodyParserError(error)) {
    if (error.type === 'entity.too.large') {
      return new AppError('PAYLOAD_TOO_LARGE', 413, 'The request body is too large.');
    }
    if (error.status === 400 || error.status === 415) {
      return new AppError('BAD_REQUEST', error.status, 'The request body could not be read.');
    }
  }
  return null;
}

export const notFoundHandler: RequestHandler = (_req, _res, next) => {
  next(new AppError('NOT_FOUND', 404, 'The requested resource does not exist.'));
};

export function createErrorHandler(logger: Logger): ErrorRequestHandler {
  return (error: unknown, req, res, _next) => {
    const appError = toAppError(error);
    if (appError) {
      res.status(appError.status).json({
        error: {
          code: appError.code,
          message: appError.message,
          ...(appError.fields && { fields: appError.fields }),
        },
      });
      return;
    }

    const safeError = withoutQueryParams(error);
    logger.error({ err: safeError, method: req.method, path: req.path }, 'Unhandled error');
    Sentry.captureException(safeError);
    res.status(500).json({
      error: { code: 'INTERNAL_ERROR', message: 'Something went wrong. Please try again.' },
    });
  };
}
