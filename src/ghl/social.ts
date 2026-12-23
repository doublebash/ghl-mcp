import {
  createUpstreamClient,
  type UpstreamClient,
  type UpstreamRequestInit,
} from "@bashco/mcp-toolkit";
import { ToolError } from "@bashco/mcp-toolkit";
import {
  GHL_BASE_URL,
  SCAN_MAX_ITEMS,
  SCAN_MAX_PAGES,
  SOCIAL_API_VERSION,
  SOCIAL_PLATFORMS,
  SOCIAL_POST_LIST_LIMIT,
  type AuthorableStatus,
  type SocialPlatform,
} from "../constants.js";
import type { GHLApiEnv } from "../env.js";
import { requireBody } from "./client.js";
import { withMediaTypes } from "./media.js";
import { scanPages, type ScanPage } from "./pagination.js";
import { buildPath } from "./path.js";
import type { MediaItem, SocialAccount, SocialPost } from "./types.js";

// GHL answers 401 for two quite different causes on these endpoints: a private
// integration token missing a socialplanner scope, and a connected social
// account whose platform token has expired. The Phase 0 spike hit the first.
// A summary naming only one sends the reader off to fix the wrong thing, so
// this names both and puts the cheaper check first.
const UNAUTHORISED_SUMMARY =
  "the integration token may be missing a socialplanner scope, or the connected social account " +
  "may need reconnecting in the GoHighLevel Social Planner settings";

// One client per env, matching ghlFetch's approach — a posting tool can issue
// several calls, and there is no reason to rebuild the client for each.
const clients = new WeakMap<GHLApiEnv, UpstreamClient>();

function socialClientFor(env: GHLApiEnv): UpstreamClient {
  const existing = clients.get(env);
  if (existing) return existing;

  const client = createUpstreamClient({
    upstreamName: "GHL Social",
    baseUrl: GHL_BASE_URL,
    buildHeaders: async () => ({
      Authorization: `Bearer ${env.GHL_API_TOKEN}`,
      Version: SOCIAL_API_VERSION,
    }),
    statusSummaries: {
      401: UNAUTHORISED_SUMMARY,
      403: UNAUTHORISED_SUMMARY,
    },
  });
  clients.set(env, client);
  return client;
}

/** Single entry point for Social Planner calls. */
export async function socialFetch<T = unknown>(
  env: GHLApiEnv,
  init: UpstreamRequestInit,
): Promise<T> {
  return requireBody(await socialClientFor(env).fetch<T>(init), init);
}

interface RawAccount {
  id?: unknown;
  _id?: unknown;
  platform?: unknown;
  name?: unknown;
  profileId?: unknown;
}

const PROFILE_ID_PATTERN = /^[a-f0-9]{24}$/;

function normaliseAccount(raw: RawAccount): SocialAccount | null {
  const id = typeof raw.id === "string" ? raw.id : typeof raw._id === "string" ? raw._id : "";
  if (id === "") return null;
  const platform = typeof raw.platform === "string" ? raw.platform.toLowerCase() : "unknown";
  return {
    id,
    platform,
    supported: (SOCIAL_PLATFORMS as readonly string[]).includes(platform),
    ...(typeof raw.name === "string" ? { name: raw.name } : {}),
    // Silently dropped when malformed: a bad profileId should cost that account
    // its statistics, not break posting for every account.
    ...(typeof raw.profileId === "string" && PROFILE_ID_PATTERN.test(raw.profileId)
      ? { profileId: raw.profileId }
      : {}),
  };
}

function configurationError(detail: string): ToolError {
  return new ToolError({
    userMessage:
      "social accounts are not configured on this server — the operator needs to set the " +
      "GHL_SOCIAL_ACCOUNTS secret to a JSON array of { id, platform, name }",
    internalMessage: `GHL_SOCIAL_ACCOUNTS ${detail}`,
    status: 500,
  });
}

/**
 * The social accounts connected in GoHighLevel, read from configuration.
 *
 * Not from the API: GET /social-media-posting/{locationId}/accounts requires
 * socialplanner/account.readonly, which this location's private integration
 * cannot grant. Swapping back to the live endpoint later is a change to this
 * function alone — every caller, assertAccountsBelongTo included, is unaffected.
 */
export async function listSocialAccounts(env: GHLApiEnv): Promise<SocialAccount[]> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(env.GHL_SOCIAL_ACCOUNTS);
  } catch {
    throw configurationError("is not valid JSON");
  }
  if (!Array.isArray(parsed)) {
    throw configurationError("is not a JSON array");
  }

  const accounts: SocialAccount[] = [];
  for (const item of parsed) {
    const account = normaliseAccount(item as RawAccount);
    if (account !== null) accounts.push(account);
  }
  return accounts;
}

/**
 * Guards against posting to the wrong network — a LinkedIn id handed to
 * post_to_youtube would otherwise reach GHL and fail there, or worse, succeed
 * somewhere unintended.
 */
export async function assertAccountsBelongTo(
  env: GHLApiEnv,
  platform: SocialPlatform,
  accountIds: string[],
): Promise<void> {
  const accounts = await listSocialAccounts(env);
  const byId = new Map(accounts.map((a) => [a.id, a]));

  for (const id of accountIds) {
    const account = byId.get(id);
    if (account === undefined) {
      throw ToolError.validation(
        "unknown social account id — run list_social_accounts for the valid ids",
        `account ${id} is not configured for location ${env.GHL_LOCATION_ID}`,
      );
    }
    if (account.platform !== platform) {
      throw ToolError.validation(
        `account ${id} is a ${account.platform} account, not ${platform}`,
        `platform mismatch: ${id} is ${account.platform}, expected ${platform}`,
      );
    }
  }
}

export interface CreatePostInput {
  platform: SocialPlatform;
  accountIds: string[];
  type: "post" | "story" | "reel";
  status: AuthorableStatus;
  summary?: string;
  media?: MediaItem[];
  followUpComment?: string;
  /** Platform-specific block, e.g. { youtubePostDetails: {...} }, built in platforms.ts. */
  details: Record<string, unknown>;
}

/**
 * GHL returns posts with a Mongo `_id`. Renaming it to `id` keeps every tool
 * result on one convention, matching what search_tasks already does.
 */
function normalisePost(raw: unknown): SocialPost | null {
  if (typeof raw !== "object" || raw === null) return null;
  const record = raw as Record<string, unknown>;
  const id =
    typeof record._id === "string" ? record._id : typeof record.id === "string" ? record.id : "";
  if (id === "") return null;

  const rest = { ...record };
  delete rest._id;
  return { ...rest, id };
}

/** YouTube and TikTok posts here are always exactly one video. */
function isVideoOnly(details: Record<string, unknown>): boolean {
  return "youtubePostDetails" in details || "tiktokPostDetails" in details;
}

export async function createPost(env: GHLApiEnv, input: CreatePostInput): Promise<SocialPost> {
  await assertAccountsBelongTo(env, input.platform, input.accountIds);

  const data = await socialFetch<{ results?: { post?: unknown } }>(env, {
    method: "POST",
    path: buildPath("/social-media-posting/{locationId}/posts", {
      locationId: env.GHL_LOCATION_ID,
    }),
    body: {
      accountIds: input.accountIds,
      type: input.type,
      status: input.status,
      // Required: GHL 422s with "userId must be a string / should not be empty".
      userId: env.GHL_USER_ID,
      ...(input.summary !== undefined ? { summary: input.summary } : {}),
      ...(input.media !== undefined ? { media: withMediaTypes(input.media, { videoOnly: isVideoOnly(input.details) }) }
        : {}),
      ...(input.followUpComment !== undefined ? { followUpComment: input.followUpComment } : {}),
      ...input.details,
    },
  });

  const post = normalisePost(data?.results?.post);
  if (post === null) {
    throw new ToolError({
      userMessage:
        "GoHighLevel accepted the request but returned no post — check the Social Planner before retrying, " +
        "so you do not end up posting twice",
      internalMessage: `unexpected create-post response: ${JSON.stringify(data).slice(0, 512)}`,
      status: 502,
    });
  }
  return post;
}

const POST_TEMPLATE = "/social-media-posting/{locationId}/posts/{postId}";

export interface ListPostFilters {
  platform?: SocialPlatform;
  /** Mapped onto GHL's `type` field — see listPosts. */
  status?: "draft" | "scheduled" | "published";
  fromDate?: string;
  toDate?: string;
  limit?: number;
}

export interface ListPostsResult {
  posts: SocialPost[];
  /** False when matching posts may exist that were not looked at. */
  complete: boolean;
  /** How many posts match, when known. */
  total?: number;
}

/**
 * The Social Planner queue.
 *
 * Three things about this endpoint were established by probing it rather than
 * from documentation, and all three are load-bearing:
 *
 * - `skip` and `limit` must be number STRINGS. Numbers return 422.
 * - There is no `status` body field; 422 says "property status should not
 *   exist". Status filtering happens through `type` instead.
 * - `type: "recent"` excludes drafts, so omitting `type` — not passing "recent"
 *   or "all" — is what actually means "everything".
 *
 * `accountIds` is rejected too, which is why the platform filter runs here.
 */
export async function listPosts(
  env: GHLApiEnv,
  filters: ListPostFilters,
): Promise<ListPostsResult> {
  const limit = filters.limit ?? SOCIAL_POST_LIST_LIMIT;

  if (filters.platform === undefined) {
    const { items, total } = await fetchPostPage(env, filters, 0, limit);
    const complete = total !== undefined ? items.length >= total : items.length < limit;
    return { posts: items, complete, ...(total !== undefined ? { total } : {}) };
  }

  // Posts carry account ids, not platform names, and the endpoint will not
  // filter by account — so resolve the platform's accounts and match here, across
  // every page: matching one page alone would miss anything further down the queue.
  const accounts = await listSocialAccounts(env);
  const ids = new Set(accounts.filter((a) => a.platform === filters.platform).map((a) => a.id));
  const scan = await scanPages<SocialPost>(
    (_page, offset) => fetchPostPage(env, filters, offset, SOCIAL_POST_LIST_LIMIT),
    { keyOf: (p) => p.id, maxItems: SCAN_MAX_ITEMS, maxPages: SCAN_MAX_PAGES },
  );
  const matches = scan.items.filter((p) => (p.accountIds ?? []).some((id) => ids.has(id)));
  return {
    posts: matches.slice(0, limit),
    complete: scan.complete && matches.length <= limit,
    ...(scan.complete ? { total: matches.length } : {}),
  };
}

async function fetchPostPage(
  env: GHLApiEnv,
  filters: ListPostFilters,
  skip: number,
  limit: number,
): Promise<ScanPage<SocialPost>> {
  const data = await socialFetch<{
    results?: { posts?: unknown[]; count?: number };
    posts?: unknown[];
  }>(env, {
    method: "POST",
    path: buildPath("/social-media-posting/{locationId}/posts/list", {
      locationId: env.GHL_LOCATION_ID,
    }),
    body: {
      skip: String(skip),
      limit: String(limit),
      ...(filters.status !== undefined ? { type: filters.status } : {}),
      ...(filters.fromDate !== undefined ? { fromDate: filters.fromDate } : {}),
      ...(filters.toDate !== undefined ? { toDate: filters.toDate } : {}),
    },
  });

  const raw = data?.results?.posts ?? data?.posts ?? [];
  const posts: SocialPost[] = [];
  for (const item of raw) {
    const post = normalisePost(item);
    if (post !== null) posts.push(post);
  }

  const count = data?.results?.count;
  return { items: posts, total: typeof count === "number" ? count : undefined };
}

export async function getPost(env: GHLApiEnv, postId: string): Promise<SocialPost> {
  const data = await socialFetch<{ results?: { post?: unknown } }>(env, {
    method: "GET",
    path: buildPath(POST_TEMPLATE, { locationId: env.GHL_LOCATION_ID, postId }),
  });

  const post = normalisePost(data?.results?.post);
  if (post === null) throw ToolError.notFound("social post", postId);
  return post;
}

// What a post keeps when it is changed. GHL's update spec requires `type` and does not
// say whether omitted fields survive, so they are sent back as they were.
const CARRIED_FIELDS = [
  "type",
  "accountIds",
  "summary",
  "followUpComment",
  "tags",
] as const;
// GHL drops these when an update leaves them out (seen live: scheduling a draft lost
// facebookPostDetails). They hold things like a YouTube title and privacy. Only TikTok's
// is in the update spec; if GHL ever refuses the others the change fails and nothing is lost.
const DETAIL_FIELDS = [
  "facebookPostDetails",
  "instagramPostDetails",
  "youtubePostDetails",
  "linkedinPostDetails",
  "tiktokPostDetails",
] as const;
// altText is missing from the spec, but GHL stores it and accepts it on an update.
const MEDIA_FIELDS = [
  "url",
  "caption",
  "altText",
  "type",
  "thumbnail",
  "defaultThumb",
  "id",
] as const;

/** Statuses in which the post has gone out or is going out, so a change could post it again. */
const LOCKED_STATUSES: ReadonlySet<string> = new Set([
  "published",
  "in_progress",
  "notification_sent",
  "deleted",
]);

function pickPresent(
  source: Record<string, unknown>,
  keys: readonly string[],
): Record<string, unknown> {
  return Object.fromEntries(
    keys.flatMap((k) => (source[k] === undefined || source[k] === null ? [] : [[k, source[k]]])),
  );
}

/** A post's platform settings, without the nulls and empty blocks GHL adds when read. */
function platformDetails(post: SocialPost): Record<string, Record<string, unknown>> {
  return Object.fromEntries(
    DETAIL_FIELDS.flatMap((field) => {
      const block = post[field];
      if (typeof block !== "object" || block === null) return [];
      const settings = block as Record<string, unknown>;
      const present = pickPresent(settings, Object.keys(settings));
      return Object.keys(present).length === 0 ? [] : [[field, present]];
    }),
  );
}

export type ChangedPost = SocialPost & { warning?: string };

/**
 * Read, change, read back.
 *
 * GHL answers an update with { success, statusCode, message } and no post. Expecting
 * one made every successful change report "not found", inviting a duplicate.
 */
async function changePost(
  env: GHLApiEnv,
  postId: string,
  change: { summary?: string; media?: MediaItem[]; scheduleDate?: string },
): Promise<ChangedPost> {
  const before = await getPost(env, postId);
  // A deleted post stays readable and keeps its old status, so check the flag itself.
  if (before.deleted === true) {
    throw ToolError.validation(
      "this post has been deleted, so it can no longer be changed or scheduled",
      `refused change to ${postId}: deleted`,
    );
  }
  if (before.status !== undefined && LOCKED_STATUSES.has(before.status)) {
    throw ToolError.validation(
      `this post is ${before.status.replace("_", " ")}, so it can no longer be changed or scheduled`,
      `refused change to ${postId}: status ${before.status}`,
    );
  }

  const details = platformDetails(before);

  // Restate when it goes out, so an edit can neither move nor unschedule it.
  const timing =
    change.scheduleDate !== undefined
      ? { status: "scheduled", scheduleDate: change.scheduleDate }
      : before.status === "scheduled" && before.scheduleDate
        ? { status: "scheduled", scheduleDate: before.scheduleDate }
        : before.status === "draft"
          ? { status: "draft" }
          : {};
  const current: object[] | undefined =
    change.media ??
    (Array.isArray(before.media)
      ? (before.media as Record<string, unknown>[]).map((m) => pickPresent(m, MEDIA_FIELDS))
      : undefined);
  const media = current && withMediaTypes(current, { videoOnly: isVideoOnly(details) });
  if (media?.some((m) => m.type === undefined)) {
    throw ToolError.validation(
      "GoHighLevel needs the file type of every photo and video, and it could not be told from the link. " +
        "Nothing was changed. Use update_social_post to send the media again with type set, e.g. image/jpeg.",
      `media type unknown for post ${postId}`,
    );
  }

  const reply = await socialFetch<{ success?: boolean } | undefined>(env, {
    method: "PUT",
    path: buildPath(POST_TEMPLATE, { locationId: env.GHL_LOCATION_ID, postId }),
    body: {
      type: "post",
      ...pickPresent(before, CARRIED_FIELDS),
      ...details,
      userId: env.GHL_USER_ID,
      ...(change.summary !== undefined ? { summary: change.summary } : {}),
      ...(media !== undefined ? { media } : {}),
      ...timing,
    },
  });
  if (reply?.success === false) {
    throw new ToolError({
      userMessage: "GoHighLevel refused the change to this post",
      internalMessage: `update of ${postId} answered success: false`,
      status: 502,
    });
  }

  let after: SocialPost;
  try {
    after = await getPost(env, postId);
  } catch {
    // The change went through; only the check failed. An error here would invite a retry.
    return {
      id: postId,
      warning:
        "GoHighLevel accepted the change, but the post could not be read back to confirm it. " +
        "Check with get_social_post before trying again.",
    };
  }

  const problems: string[] = [];
  if (change.scheduleDate !== undefined) {
    if (after.status !== "scheduled") {
      problems.push(`the post is ${after.status ?? "in an unknown state"}, not scheduled`);
    } else if (
      after.scheduleDate !== undefined &&
      Date.parse(after.scheduleDate) !== Date.parse(change.scheduleDate)
    ) {
      problems.push(`the scheduled time is ${after.scheduleDate}`);
    }
  }
  if (change.summary !== undefined && after.summary !== change.summary) {
    problems.push("the caption is not the one that was sent");
  }
  if (media !== undefined) {
    const kept = Array.isArray(after.media) ? (after.media as Record<string, unknown>[]) : [];
    if (kept.length !== media.length) {
      problems.push(`the post has ${kept.length} media files, not ${media.length}`);
    } else {
      for (const field of ["altText", "caption"] as const) {
        const sent = media as Record<string, unknown>[];
        if (sent.some((m, i) => (m[field] || undefined) !== (kept[i]?.[field] || undefined))) {
          problems.push(`the media ${field} was lost or changed`);
        }
      }
    }
  }
  const detailsAfter = platformDetails(after);
  for (const [field, settings] of Object.entries(details)) {
    const lost = Object.keys(settings).filter(
      (k) => JSON.stringify(detailsAfter[field]?.[k]) !== JSON.stringify(settings[k]),
    );
    if (lost.length > 0) problems.push(`${field} was lost or changed (${lost.join(", ")})`);
  }
  return problems.length === 0
    ? after
    : {
        ...after,
        warning: `GoHighLevel accepted the change, but ${problems.join("; ")}. Check it in the Social Planner.`,
      };
}

/** Content edits only. Moving a post to another time belongs to schedulePost. */
export async function updatePost(
  env: GHLApiEnv,
  postId: string,
  patch: { summary?: string; media?: MediaItem[] },
): Promise<ChangedPost> {
  return changePost(env, postId, patch);
}

export async function schedulePost(
  env: GHLApiEnv,
  postId: string,
  scheduleDate: string,
): Promise<ChangedPost> {
  return changePost(env, postId, { scheduleDate });
}

export async function deletePost(
  env: GHLApiEnv,
  postId: string,
): Promise<{ deleted: true; postId: string }> {
  await socialFetch(env, {
    method: "DELETE",
    path: buildPath(POST_TEMPLATE, { locationId: env.GHL_LOCATION_ID, postId }),
  });
  return { deleted: true, postId };
}
