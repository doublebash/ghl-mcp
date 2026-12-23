/** File types a caller may name when a link does not show one. */
export const MEDIA_TYPES = [
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
  "video/mp4",
  "video/quicktime",
] as const;
export type MediaType = (typeof MEDIA_TYPES)[number];

const BY_EXTENSION: Readonly<Record<string, MediaType>> = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  gif: "image/gif",
  mp4: "video/mp4",
  m4v: "video/mp4",
  mov: "video/quicktime",
};

function typeFromUrl(url: string): MediaType | undefined {
  const file = url.split(/[?#]/, 1)[0] ?? "";
  const extension = /\.([a-z0-9]+)$/i.exec(file)?.[1]?.toLowerCase();
  return extension === undefined ? undefined : BY_EXTENSION[extension];
}

/**
 * Label each item with its file type. GHL accepts a new post without one, but then
 * refuses to schedule or edit it: "media.0.type must be a string".
 *
 * An item whose type cannot be told is left unlabelled rather than guessed at.
 */
export function withMediaTypes<T extends object>(
  media: readonly T[],
  { videoOnly }: { videoOnly: boolean },
): (T & { type?: string })[] {
  return media.map((item) => {
    const { type, url } = item as { type?: unknown; url?: unknown };
    if (typeof type === "string" && type !== "") return item as T & { type?: string };
    const found =
      (typeof url === "string" ? typeFromUrl(url) : undefined) ??
      (videoOnly ? "video/mp4" : undefined);
    return found === undefined ? item : { ...item, type: found };
  });
}
