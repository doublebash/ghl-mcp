export const SERVER_NAME = "ghl-mcp";
// Keep in lockstep with package.json — tests/mcp/schemas.test.ts asserts they match.
export const SERVER_VERSION = "2.10.2";

export const GHL_BASE_URL = "https://services.leadconnectorhq.com";
export const GHL_API_VERSION = "2021-07-28";

export const SUPPORTED_PROTOCOL_VERSIONS = ["2024-11-05", "2025-03-26"] as const;
export const DEFAULT_PROTOCOL_VERSION: (typeof SUPPORTED_PROTOCOL_VERSIONS)[number] = "2024-11-05";

export const DEFAULT_APPOINTMENT_LOOKAHEAD_DAYS = 30;
export const MIN_APPOINTMENT_LOOKAHEAD_DAYS = 1;
export const MAX_APPOINTMENT_LOOKAHEAD_DAYS = 365;

export const DEFAULT_CONVERSATION_LIMIT = 20;
export const MIN_CONVERSATION_LIMIT = 1;
export const MAX_CONVERSATION_LIMIT = 100;

// A contact's SMS and email threads are separate conversations, so history has
// to span more than one. Capped because each thread costs a subrequest.
export const MAX_MERGED_CONVERSATIONS = 3;

export const GHL_ID_PATTERN = /^[a-zA-Z0-9_-]{1,64}$/;

export const OPPORTUNITY_STATUSES = ["open", "won", "lost", "abandoned"] as const;
export type OpportunityStatus = (typeof OPPORTUNITY_STATUSES)[number];

export const ALLOWED_REDIRECT_HOSTS = new Set<string>([
  "claude.ai",
  "api.claude.ai",
  "claude.com",
  "api.claude.com",
  // Claude Code Desktop uses http://localhost:<port>/callback for OAuth
  // (RFC 8252 native-app pattern). Localhost is only reachable from this
  // machine, so the token cannot be intercepted by remote attackers.
  "localhost",
  "127.0.0.1",
]);

export const ALLOWED_REDIRECT_SCHEMES = new Set<string>(["https:", "http:"]);

// How far a tool will page through GHL when a filter has to be applied here, and
// how many sequential requests that may take. Past this the result says it is partial.
export const SCAN_MAX_ITEMS = 2000;
export const SCAN_MAX_PAGES = 20;
export const GHL_MAX_PAGE_SIZE = 100;

// What GHL returns from a task search that names no limit.
export const GHL_DEFAULT_TASK_LIMIT = 25;

export const DEFAULT_CONTACT_SEARCH_LIMIT = 25;
export const MIN_CONTACT_SEARCH_LIMIT = 1;
export const MAX_CONTACT_SEARCH_LIMIT = 100;

// Ceiling on how many records any one tool hands back. Results above this are
// trimmed and the response says so explicitly, so the model is never left to
// assume a truncated list was the whole list.
export const MAX_RESULT_ITEMS = 100;

export const SOCIAL_PLATFORMS = ["facebook", "instagram", "youtube", "linkedin", "tiktok"] as const;
export type SocialPlatform = (typeof SOCIAL_PLATFORMS)[number];

// Statuses a posting tool may set. "scheduled" is deliberately absent: scheduling
// goes through schedule_social_post, so the future-date rule lives in one schema
// rather than five, and creating a post is always a reviewable act first.
export const AUTHORABLE_POST_STATUSES = ["draft", "published"] as const;
export type AuthorableStatus = (typeof AUTHORABLE_POST_STATUSES)[number];

export const SOCIAL_POST_STATUSES = ["draft", "scheduled", "published"] as const;

// Confirmed against the live API in the Phase 0 spike: posts/list answered 201
// under this version. See docs/plans/2026-08-21-phase0-findings.md.
export const SOCIAL_API_VERSION = "2021-07-28";

// Social account ids are composite — {objectId}_{locationId}_{platformNativeId}_{suffix} —
// and run 63-89 characters in practice, well past GHL_ID_PATTERN's 64. Same safe
// charset, wider ceiling. Post ids keep the tighter pattern: they are 24-character
// ObjectIds and they travel in URL paths, where the bound is doing real work.
export const SOCIAL_ACCOUNT_ID_PATTERN = /^[a-zA-Z0-9_-]{1,128}$/;

export const MAX_MEDIA_ITEMS = 10;
export const MAX_SUMMARY_LENGTH = 5000;
export const MAX_MEDIA_URL_LENGTH = 2048;
export const MAX_YOUTUBE_TITLE_LENGTH = 100;
export const SOCIAL_POST_LIST_LIMIT = 50;
