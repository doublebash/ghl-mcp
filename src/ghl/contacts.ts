import { GHL_DEFAULT_TASK_LIMIT, GHL_MAX_PAGE_SIZE, SCAN_MAX_ITEMS, SCAN_MAX_PAGES } from "../constants.js";
import type { GHLApiEnv } from "../env.js";
import { ToolError } from "@bashco/mcp-toolkit";
import { ghlFetch } from "./client.js";
import { scanPages } from "./pagination.js";
import { buildPath } from "./path.js";
import type { Contact, ContactSummary, Note, Task } from "./types.js";

export interface CreateContactInput {
  firstName?: string;
  lastName?: string;
  email?: string;
  phone?: string;
  companyName?: string;
  source?: string;
  tags?: string[];
  assignedTo?: string;
  customFields?: { id: string; field_value: string }[];
}

export interface ContactCursor {
  startAfter: number;
  startAfterId: string;
}

export interface SearchContactsOptions {
  limit: number;
  after?: ContactCursor;
}

export interface ContactSearchResult {
  items: ContactSummary[];
  complete: boolean;
  total?: number;
  /** Pass back to get the following page. */
  next?: ContactCursor;
}

/** GHL pages contacts by the last record seen; it rejects `skip` with a 422. */
function cursorOf(contact: ContactSummary | undefined): ContactCursor | undefined {
  const raw = contact?.startAfter;
  if (!Array.isArray(raw)) return undefined;
  const [startAfter, startAfterId] = raw as unknown[];
  return typeof startAfter === "number" && typeof startAfterId === "string"
    ? { startAfter, startAfterId }
    : undefined;
}

export async function searchContacts(
  env: GHLApiEnv,
  query: string,
  { limit, after }: SearchContactsOptions,
): Promise<ContactSearchResult> {
  const data = await ghlFetch<{ contacts?: ContactSummary[]; meta?: { total?: number } }>(env, {
    method: "GET",
    path: "/contacts/",
    query: { locationId: env.GHL_LOCATION_ID, query, limit, ...(after ?? {}) },
  });
  const items = data?.contacts ?? [];
  // meta.total counts every match, so it settles completeness only on the first page.
  const total = typeof data?.meta?.total === "number" ? data.meta.total : undefined;
  const complete =
    items.length < limit || (after === undefined && total !== undefined && items.length >= total);
  const next = complete ? undefined : cursorOf(items.at(-1));
  return {
    items,
    complete,
    ...(total !== undefined ? { total } : {}),
    ...(next !== undefined ? { next } : {}),
  };
}

export async function getContact(env: GHLApiEnv, contactId: string): Promise<Contact> {
  const data = await ghlFetch<{ contact?: Contact }>(env, {
    method: "GET",
    path: buildPath("/contacts/{contactId}", { contactId }),
  });
  if (!data?.contact) throw ToolError.notFound("contact", contactId);
  return data.contact;
}

export async function addTag(env: GHLApiEnv, contactId: string, tags: string[]): Promise<unknown> {
  return ghlFetch(env, {
    method: "POST",
    path: buildPath("/contacts/{contactId}/tags", { contactId }),
    body: { tags },
  });
}

export async function addTask(
  env: GHLApiEnv,
  contactId: string,
  title: string,
  dueDate: string,
  body?: string,
): Promise<Task | unknown> {
  const data = await ghlFetch<{ task?: Task }>(env, {
    method: "POST",
    path: buildPath("/contacts/{contactId}/tasks", { contactId }),
    body: {
      title,
      body: body ?? "",
      dueDate,
      completed: false,
      assignedTo: env.GHL_USER_ID,
    },
  });
  return data?.task ?? data;
}

export async function completeTask(
  env: GHLApiEnv,
  contactId: string,
  taskId: string,
  completed: boolean,
): Promise<Task | unknown> {
  const data = await ghlFetch<{ task?: Task }>(env, {
    method: "PUT",
    path: buildPath("/contacts/{contactId}/tasks/{taskId}/completed", { contactId, taskId }),
    body: { completed },
  });
  return data?.task ?? data;
}

export async function listTasks(env: GHLApiEnv, contactId: string): Promise<Task[]> {
  const data = await ghlFetch<{ tasks?: Task[] }>(env, {
    method: "GET",
    path: buildPath("/contacts/{contactId}/tasks", { contactId }),
  });
  return data?.tasks ?? [];
}

export async function getTask(
  env: GHLApiEnv,
  contactId: string,
  taskId: string,
): Promise<Task> {
  const data = await ghlFetch<{ task?: Task }>(env, {
    method: "GET",
    path: buildPath("/contacts/{contactId}/tasks/{taskId}", { contactId, taskId }),
  });
  if (!data?.task) throw ToolError.notFound("task", taskId);
  return data.task;
}

export interface UpdateTaskInput {
  title?: string;
  body?: string;
  dueDate?: string;
  assignedTo?: string;
}

export async function updateTask(
  env: GHLApiEnv,
  contactId: string,
  taskId: string,
  input: UpdateTaskInput,
): Promise<Task | unknown> {
  const data = await ghlFetch<{ task?: Task }>(env, {
    method: "PUT",
    path: buildPath("/contacts/{contactId}/tasks/{taskId}", { contactId, taskId }),
    body: input,
  });
  return data?.task ?? data;
}

export async function deleteTask(
  env: GHLApiEnv,
  contactId: string,
  taskId: string,
): Promise<unknown> {
  return ghlFetch(env, {
    method: "DELETE",
    path: buildPath("/contacts/{contactId}/tasks/{taskId}", { contactId, taskId }),
  });
}

export interface SearchTasksInput {
  completed?: boolean;
  contactId?: string;
  assignedTo?: string;
  query?: string;
  dueDateFrom?: string;
  dueDateTo?: string;
  limit?: number;
  skip?: number;
}

export interface TaskSearchResult {
  items: Task[];
  complete: boolean;
  total?: number;
}

export async function searchTasks(
  env: GHLApiEnv,
  input: SearchTasksInput,
): Promise<TaskSearchResult> {
  // GHL's task search lives under the location namespace, not the contact one.
  // Supported body fields (per the v2 OpenAPI spec): contactId[], completed,
  // assignedTo[], query, limit, skip, businessId. Notably absent: any form of
  // due-date filter, and any total.
  const filters: Record<string, unknown> = {};
  if (input.completed !== undefined) filters.completed = input.completed;
  if (input.contactId !== undefined) filters.contactId = [input.contactId];
  if (input.assignedTo !== undefined) filters.assignedTo = [input.assignedTo];
  if (input.query !== undefined) filters.query = input.query;

  const fetchTasks = async (paging: { limit?: number; skip?: number }): Promise<Task[]> => {
    const data = await ghlFetch<{ tasks?: Task[] }>(env, {
      method: "POST",
      path: buildPath("/locations/{locationId}/tasks/search", {
        locationId: env.GHL_LOCATION_ID,
      }),
      body: { ...filters, ...paging },
    });
    // GHL's task-search response uses `_id` (Mongo-style); every other task
    // endpoint returns `id`. Normalise so callers can always use `task.id`.
    return (data?.tasks ?? []).map((t) =>
      t.id === undefined && typeof t._id === "string" ? { ...t, id: t._id } : t,
    );
  };

  const limit = input.limit ?? GHL_DEFAULT_TASK_LIMIT;
  const skip = input.skip ?? 0;

  if (input.dueDateFrom === undefined && input.dueDateTo === undefined) {
    const items = await fetchTasks({
      ...(input.limit !== undefined ? { limit: input.limit } : {}),
      ...(input.skip !== undefined ? { skip: input.skip } : {}),
    });
    const complete = items.length < limit;
    return {
      items,
      complete,
      // An empty page past the end says nothing about how many there are.
      ...(complete && (skip === 0 || items.length > 0) ? { total: skip + items.length } : {}),
     };
  }

  // The window has to be applied here, so every page must be read first: filtering
  // one page would answer "nothing due" whenever the matches sat on the next one.
  const scan = await scanPages<Task>(
    async (_page, offset) => ({
      items: await fetchTasks({ limit: GHL_MAX_PAGE_SIZE, skip: offset }),
    }),
    { keyOf: (t) => t.id, maxItems: SCAN_MAX_ITEMS, maxPages: SCAN_MAX_PAGES },
  );
  const from = input.dueDateFrom !== undefined ? Date.parse(input.dueDateFrom) : -Infinity;
  const to = input.dueDateTo !== undefined ? Date.parse(input.dueDateTo) : Infinity;
  // Tasks without a parseable dueDate are "not in window".
  const matches = scan.items.filter((t) => {
    if (!t.dueDate) return false;
    const due = Date.parse(t.dueDate);
    return Number.isFinite(due) && due >= from && due <= to;
  });
  return {
    items: matches.slice(skip, skip + limit),
    complete: scan.complete && skip + limit >= matches.length,
    ...(scan.complete ? { total: matches.length } : {}),
  };
}

export async function addNote(env: GHLApiEnv, contactId: string, body: string): Promise<Note | unknown> {
  const data = await ghlFetch<{ note?: Note }>(env, {
    method: "POST",
    path: buildPath("/contacts/{contactId}/notes", { contactId }),
    body: { body, userId: env.GHL_USER_ID },
  });
  return data?.note ?? data;
}

export async function listNotes(env: GHLApiEnv, contactId: string): Promise<Note[]> {
  const data = await ghlFetch<{ notes?: Note[] }>(env, {
    method: "GET",
    path: buildPath("/contacts/{contactId}/notes", { contactId }),
  });
  return data?.notes ?? [];
}

export async function updateNote(
  env: GHLApiEnv,
  contactId: string,
  noteId: string,
  body: string,
): Promise<Note | unknown> {
  // Only the body is sent. Passing userId here would re-stamp authorship on
  // every edit, quietly reassigning a colleague's note to whoever holds the
  // API token. Authorship belongs to whoever created the note.
  const data = await ghlFetch<{ note?: Note }>(env, {
    method: "PUT",
    path: buildPath("/contacts/{contactId}/notes/{noteId}", { contactId, noteId }),
    body: { body },
  });
  return data?.note ?? data;
}

export async function deleteNote(env: GHLApiEnv, contactId: string, noteId: string): Promise<unknown> {
  return ghlFetch(env, {
    method: "DELETE",
    path: buildPath("/contacts/{contactId}/notes/{noteId}", { contactId, noteId }),
  });
}

export async function updateContact(
  env: GHLApiEnv,
  contactId: string,
  input: Partial<CreateContactInput>,
): Promise<Contact> {
  const data = await ghlFetch<{ contact?: Contact }>(env, {
    method: "PUT",
    path: buildPath("/contacts/{contactId}", { contactId }),
    body: input,
  });
  if (!data?.contact) {
    throw new ToolError({
      userMessage: "failed to update contact",
      internalMessage: `update_contact returned no contact for id ${contactId}`,
    });
  }
  return data.contact;
}

export async function createContact(env: GHLApiEnv, input: CreateContactInput): Promise<Contact> {
  const body = { ...input, locationId: env.GHL_LOCATION_ID };
  const data = await ghlFetch<{ contact?: Contact }>(env, {
    method: "POST",
    path: "/contacts/",
    body,
  });
  if (!data?.contact) {
    throw new ToolError({
      userMessage: "failed to create contact",
      internalMessage: "create_contact returned no contact",
    });
  }
  return data.contact;
}
