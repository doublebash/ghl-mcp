const LOOPBACK: ReadonlySet<string> = new Set(["localhost", "127.0.0.1"]);

function destinationOf(redirectUri: string | undefined): string {
  try {
    const url = new URL(redirectUri ?? "");
    return LOOPBACK.has(url.hostname) ? `an app on this computer (${url.host})` : url.host;
  } catch {
    return "an unrecognised destination";
  }
}

/**
 * What the approval page says about the request. Without the destination, a link
 * someone else started looks identical to your own. The toolkit escapes this text.
 */
export function describeAccessRequest(redirectUri: string | undefined): string {
  const destination = destinationOf(redirectUri);
  return (
    `Access will be sent to: ${destination}. It covers this server's tools, including changing ` +
    "and deleting CRM records and publishing social posts. Only continue if you started this " +
    "connection yourself just now. If someone sent you this link, close the page."
  );
}
