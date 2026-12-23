// Errors that Next and React throw for a request that a client sent malformed, such as a scanner
// probing the site with crafted payloads. Next answers these with a 500; they say nothing about our
// code, so instrumentation.ts does not send them to Sentry.

// From decoding a Server Action body.
const ACTION_ERRORS = new Set([
  'Invalid reference.',
  'Connection closed.',
  'Already initialized stream.',
  'Already initialized typed array.',
  'Referenced Blob is not a Blob.',
  'Reply finished with incomplete file part.',
  'Unexpected end of form',
  'Malformed part header',
  'Multipart: Boundary not found',
]);

// From parsing the Next-Router-State-Tree header of a page request.
const RENDER_ERRORS = new Set([
  'The router state header was sent but could not be parsed.',
  'The router state header was too large.',
  'Multiple router state headers were sent. This is not allowed.',
]);

/** True for an error from a malformed Server Action body or router state header. */
export function isBadRequest(error: unknown, routeType: string | undefined): boolean {
  if (!(error instanceof Error)) return false;
  if (routeType === 'action') return ACTION_ERRORS.has(error.message);
  if (routeType === 'render') return RENDER_ERRORS.has(error.message);
  return false;
}
