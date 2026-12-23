import { Hono } from "hono";
import {
  createBearerMiddleware,
  createCors,
  createMcpRouter,
  createOAuthServer,
  createRateLimit,
  type OAuthServerOptions,
  DEFAULT_CLAUDE_ORIGINS,
  log,
  OAUTH_PUBLIC_PATHS,
} from "@bashco/mcp-toolkit";
import {
  ALLOWED_REDIRECT_HOSTS,
  ALLOWED_REDIRECT_SCHEMES,
  DEFAULT_PROTOCOL_VERSION,
  SERVER_NAME,
  SERVER_VERSION,
  SUPPORTED_PROTOCOL_VERSIONS,
} from "./constants.js";
import { describeAccessRequest } from "./consent.js";
import { ghlEnvFrom, type GHLApiEnv, type WorkerEnv } from "./env.js";
import { markUntrusted } from "./mcp/safety.js";
import {
  dispatchReadOnlyToolCall,
  dispatchToolCall,
  readOnlyToolDefinitions,
  toolDefinitions,
} from "./mcp/tools.js";

const app = new Hono<{ Bindings: WorkerEnv }>();

// Outermost, so it covers every response, refusals included. No form-action rule:
// browsers apply it to the redirect after /approve and would block the way back to Claude.
app.use("*", async (c, next) => {
  await next();
  c.header("Content-Security-Policy", "frame-ancestors 'none'; base-uri 'none'; object-src 'none'");
  c.header("X-Frame-Options", "DENY");
  c.header("X-Content-Type-Options", "nosniff");
  c.header("Referrer-Policy", "no-referrer");
  c.header("Cache-Control", "no-store");
});

app.use("*", createCors({ allowedOrigins: DEFAULT_CLAUDE_ORIGINS }));
app.use(
  "*",
  createBearerMiddleware({
    kv: (env) => (env as WorkerEnv).GHL_OAUTH_KV,
    publicPaths: OAUTH_PUBLIC_PATHS,
    realm: SERVER_NAME,
  }),
);

const oauthOptions: OAuthServerOptions<WorkerEnv> = {
  serverName: SERVER_NAME,
  approvalCodeName: "MCP_APPROVAL_CODE",
  kv: (env) => env.GHL_OAUTH_KV,
  approvalCodeSecret: (env) => env.MCP_APPROVAL_CODE,
  allowedRedirectHosts: ALLOWED_REDIRECT_HOSTS,
  allowedRedirectSchemes: ALLOWED_REDIRECT_SCHEMES,
  // The refresh token lasts 90 days from last use.
  refreshTokens: {},
  // 8 hours rather than the 1 hour default: fewer renewals, so fewer KV writes.
  accessTokenTtlSeconds: 8 * 60 * 60,
  rateLimiters: {
    approve: createRateLimit<WorkerEnv>({
      binding: (env) => env.RATE_LIMIT_APPROVE,
      bucketName: "approve",
    }),
    token: createRateLimit<WorkerEnv>({
      binding: (env) => env.RATE_LIMIT_TOKEN,
      bucketName: "token",
    }),
    register: createRateLimit<WorkerEnv>({
      binding: (env) => env.RATE_LIMIT_REGISTER,
      bucketName: "register",
    }),
  },
};
const oauth = createOAuthServer<WorkerEnv>(oauthOptions);

type Dispatch = (env: GHLApiEnv, name: string, args: unknown) => Promise<unknown>;

// Carries the authenticated client id into the read-only router, which sees a rewritten request.
const CLIENT_ID_HEADER = "X-Internal-Client-Id";

function mcpRouter(
  access: "full" | "read_only",
  definitions: typeof toolDefinitions,
  dispatch: Dispatch,
) {
  return createMcpRouter<WorkerEnv>({
    serverName: SERVER_NAME,
    serverVersion: SERVER_VERSION,
    protocolVersions: SUPPORTED_PROTOCOL_VERSIONS,
    defaultProtocolVersion: DEFAULT_PROTOCOL_VERSION,
    toolDefinitions: definitions,
    dispatch: async (env, ctx, name, args) => {
      // Who called what, so an unexpected change can be traced to a login. Never the arguments.
      log.info("tool_call_client", {
        tool: name.slice(0, 64),
        access,
        clientId: ctx.get("clientId") ?? ctx.req.header(CLIENT_ID_HEADER),
      });
      return markUntrusted(name, await dispatch(ghlEnvFrom(env), name, args));
    },
    rateLimiter: createRateLimit<WorkerEnv>({
      binding: (env) => env.RATE_LIMIT_MCP,
      bucketName: "mcp",
    }),
  });
}

const mcp = mcpRouter("full", toolDefinitions, dispatchToolCall);
const readOnlyMcp = mcpRouter("read_only", readOnlyToolDefinitions, dispatchReadOnlyToolCall);

// Same login as /mcp, reading tools only. It limits what the model can be talked into
// doing; it is not a narrower token, so the same bearer still works on /mcp.
app.post("/mcp/readonly", (c) => {
  const headers = new Headers(c.req.raw.headers);
  headers.set(CLIENT_ID_HEADER, c.get("clientId"));
  const request = new Request(new Request(new URL("/mcp", c.req.url), c.req.raw), { headers });
  return readOnlyMcp.fetch(request, c.env);
});

// Ahead of the toolkit's own route so the page can name where access will go. The
// toolkit still validates the request and renders the page.
app.get("/authorize", (c) =>
  createOAuthServer<WorkerEnv>({
    ...oauthOptions,
    serverDescription: describeAccessRequest(c.req.query("redirect_uri")),
  }).routes.fetch(c.req.raw, c.env),
);

app.route("/", oauth.routes);
app.route("/", mcp);

export default app;
