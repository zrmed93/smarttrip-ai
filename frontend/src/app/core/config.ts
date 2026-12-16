/** Pre-seeded demo user (no authentication in this project). */
export const DEMO_USER_ID = 1;

/** Relative API roots: the same URLs work behind the Nginx gateway and through the dev-server proxy. */
export const API = {
  core: '/api/core',
  ai: '/api/ai',
} as const;

/** "My Trips" polls for the async RabbitMQ briefing only while a trip is still waiting for it. */
export const BRIEFING_POLL_INTERVAL_MS = 3_000;
/** About 2 minutes of polling; after that the trip shows "Briefing delayed" and a manual refresh. */
export const BRIEFING_MAX_POLLS = 40;

/** Mirrors ai-service MAX_PDF_BYTES and the gateway's client_max_body_size. */
export const MAX_PDF_BYTES = 20 * 1024 * 1024;
