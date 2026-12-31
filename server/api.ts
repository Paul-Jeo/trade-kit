import Fastify from "fastify";
import middie from "@fastify/middie";
import staticFiles from "@fastify/static";
import { relative, resolve, sep } from "node:path";
import { existsSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { apiModules } from "./api-registry.ts";
import { bootInternalImGateways, stopAllInternalImGateways } from "./internal-im/gateway-manager.ts";
import { cleanupExpiredSessions } from "./session-cleanup.ts";
import { store } from "./store.ts";

const fingerprint = /^assets\/[^/]+-[A-Za-z0-9_-]{8}\.(?:m?js|css|woff2?|ttf|svg|png|jpe?g|webp|ico)$/;

export async function createApi(options?: { bootInternalIm?: boolean }) {
  const app = Fastify({ logger: false, bodyLimit: 80 * 1024 * 1024 });
  await app.register(middie);
  app.use("/api", (_req, res, next) => {
    // Connect handlers finish the raw response before Fastify's reply hooks.
    const setHeader = res.setHeader.bind(res);
    res.setHeader = (name, value) => {
      if (name.toLowerCase() === "cache-control" && value === "no-store" && res.statusCode !== 404)
        return setHeader(name, "private, no-store");
      return setHeader(name, value);
    };
    next();
  });
  for (const api of apiModules) app.use(api.middleware());
  for (const path of ["/api", "/api/*"])
    app.all(path, async (_req, reply) =>
      reply.code(404).header("Cache-Control", "no-store").send({ error: "API 不存在" }),
    );
  const root = resolve("dist");
  const built = existsSync(resolve(root, "index.html"));
  if (built) {
    await app.register(staticFiles, {
      root,
      index: false,
      cacheControl: false,
      setHeaders(reply, filePath) {
        const file = relative(root, filePath).split(sep).join("/");
        if (!reply.hasHeader("Cache-Control"))
          reply.header("Cache-Control", fingerprint.test(file)
            ? "public, max-age=31536000, immutable" : "no-cache");
      },
    });
    app.get("/", (_req, reply) => reply.sendFile("index.html"));
  }
  app.setNotFoundHandler((request, reply) => {
    const path = request.url.split("?")[0];
    if (
      built &&
      (request.method === "GET" || request.method === "HEAD") &&
      request.headers.accept?.includes("text/html") &&
      !/^\/(?:api|assets|templates)(?:\/|$)/.test(path) &&
      !path.includes(".")
    ) {
      reply.header("Vary", "Accept");
      if (path.startsWith("/share/"))
        reply.header("Cache-Control", "no-store").header("Referrer-Policy", "no-referrer");
      return reply.sendFile("index.html");
    }
    return reply.code(404).header("Cache-Control", "no-store").send({ error: "文件不存在" });
  });
  let cleanup: Promise<unknown> | undefined;
  const timer = setInterval(() => {
    cleanup ??= cleanupExpiredSessions(store.pool)
      .catch(() => app.log.warn("Session cleanup failed, retrying next interval"))
      .finally(() => { cleanup = undefined; });
  }, 15 * 60_000);
  timer.unref();
  app.addHook("onClose", async () => {
    clearInterval(timer);
    stopAllInternalImGateways();
    await cleanup;
    await store.close();
  });
  if (options?.bootInternalIm || process.env.VELA_INTERNAL_IM_BOOT_ON_START === "1") {
    await bootInternalImGateways();
  }
  return app;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const app = await createApi({ bootInternalIm: true });
  const address = await app.listen({
    host: process.env.QUOTE_API_HOST || "127.0.0.1",
    port: Number(process.env.PORT) || 3000,
  });
  process.stdout.write(`Vela API: ${address}\n`);
  for (const signal of ["SIGINT", "SIGTERM"] as const)
    process.on(signal, () => {
      void app.close();
    });
}
