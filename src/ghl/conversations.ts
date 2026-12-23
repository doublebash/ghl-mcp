import { ToolError } from "@bashco/mcp-toolkit";
import { MAX_MERGED_CONVERSATIONS } from "../constants.js";
import type { GHLApiEnv } from "../env.js";
import { ghlFetch } from "./client.js";
import { buildPath } from "./path.js";
import type { Message } from "./types.js";

export interface ConversationHistory {
  contactId: string;
  /** The most recently active thread — kept for callers that only want one id. */
  conversationId?: string;
  /** Every thread the messages were drawn from, most recently active first. */
  conversationIds: string[];
  /** Threads this contact has in total, including any beyond the merge cap. */
  conversationCount: number;
  /** True when the contact has more threads than were merged into `messages`. */
  truncated: boolean;
  /** True when these threads hold older messages that were not returned. */
  moreMessages: boolean;
  messages: Message[];
}

interface MessagePage {
  messages?: Message[];
  nextPage?: boolean;
}

/**
 * GHL's spec shows { messages: [...] }, while the live API nests that whole object
 * one level deeper: { messages: { messages: [...], nextPage } }. Accept both.
 */
function readMessagePage(data: { messages?: Message[] | MessagePage; nextPage?: boolean }): {
  messages: Message[];
  more: boolean;
} {
  const inner = data.messages;
  const page: MessagePage =
    inner !== undefined && inner !== null && !Array.isArray(inner)
      ? inner
      : { messages: inner ?? [], nextPage: data.nextPage ?? false };
  if (page.messages !== undefined && !Array.isArray(page.messages)) {
    throw new ToolError({
      userMessage: "GoHighLevel sent the messages in an unexpected format, so they could not be read",
      internalMessage: "conversation messages: neither an array nor { messages: [] }",
      status: 502,
    });
  }
  return { messages: page.messages ?? [], more: page.nextPage === true };
}

interface ConversationRef {
  id: string;
  lastMessageDate?: string | number;
  dateUpdated?: string | number;
}

/** Newest activity first; anything undated sorts last rather than jumping the queue. */
function activityTime(c: ConversationRef): number {
  const raw = c.lastMessageDate ?? c.dateUpdated;
  if (raw === undefined) return -Infinity;
  const t = typeof raw === "number" ? raw : Date.parse(raw);
  return Number.isFinite(t) ? t : -Infinity;
}

function messageTime(m: Message): number {
  if (!m.dateAdded) return -Infinity;
  const t = Date.parse(m.dateAdded);
  return Number.isFinite(t) ? t : -Infinity;
}

/**
 * A GHL contact routinely has more than one conversation — SMS and email are
 * separate threads. Reading only the first one silently hides half the history,
 * which is worst exactly when the question is "what did we last say to this
 * person". Merge the most recently active threads, newest message first, and
 * report whether anything was left out.
 */
export async function getConversationHistory(
  env: GHLApiEnv,
  contactId: string,
  limit: number,
): Promise<ConversationHistory> {
  const search = await ghlFetch<{ conversations?: ConversationRef[] }>(env, {
    method: "GET",
    path: "/conversations/search",
    query: { locationId: env.GHL_LOCATION_ID, contactId },
  });

  const conversations = (search?.conversations ?? []).filter((c) => typeof c?.id === "string");
  if (conversations.length === 0) {
    return {
      contactId,
      conversationIds: [],
      conversationCount: 0,
      truncated: false,
      moreMessages: false,
      messages: [],
    };
  }

  const ordered = [...conversations].sort((a, b) => activityTime(b) - activityTime(a));
  const selected = ordered.slice(0, MAX_MERGED_CONVERSATIONS);

  // Bounded fan-out: at most MAX_MERGED_CONVERSATIONS subrequests, issued
  // together so extra threads cost latency once rather than once each.
  const pages = await Promise.all(
    selected.map(async (c) => {
      const data = await ghlFetch<Parameters<typeof readMessagePage>[0]>(env, {
        method: "GET",
        path: buildPath("/conversations/{conversationId}/messages", { conversationId: c.id }),
        query: { limit },
      });
      // Tag each message so a merged transcript still shows which thread it came from.
      const page = readMessagePage(data);
      return {
        more: page.more,
        messages: page.messages.map((m) => ({ ...m, conversationId: c.id })),
      };
    }),
  );

  const merged = pages
    .flatMap((p) => p.messages)
    .sort((a, b) => messageTime(b) - messageTime(a));
  const messages = merged.slice(0, limit);

  const firstId = selected[0]?.id;
  return {
    contactId,
    ...(firstId !== undefined ? { conversationId: firstId } : {}),
    conversationIds: selected.map((c) => c.id),
    conversationCount: ordered.length,
    truncated: ordered.length > selected.length,
    moreMessages: merged.length > messages.length || pages.some((p) => p.more),
    messages,
  };
}
