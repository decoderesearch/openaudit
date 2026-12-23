import { isBadRequest } from '@/lib/bad-request';
import * as Sentry from '@sentry/nextjs';
import type { Instrumentation } from 'next';

// Next calls this for errors in Server Components, route handlers and the proxy. Only the Worker
// (worker.ts) starts a Sentry client; with no client, nothing is sent. Errors from malformed
// requests (lib/bad-request.ts) are left out.
export const onRequestError: Instrumentation.onRequestError = (error, request, context) => {
  if (isBadRequest(error, context.routeType)) return;
  return Sentry.captureRequestError(error, request, context);
};
