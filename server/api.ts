import { templateImportMiddleware } from './template-import-api.ts';
import { templateLabelsMiddleware } from "./template-labels-api.ts";
import { templatePreviewMiddleware } from "./template-preview-api.ts";
import { localizationMiddleware } from "./localization-api.ts";
import { assetsMiddleware } from "./assets-api.ts";
import Fastify from "fastify";
import middie from "@fastify/middie";
import staticFiles from "@fastify/static";
import { resolve } from "node:path";
import { existsSync } from "node:fs";
import { authMiddleware } from "./auth.ts";
import { stateMiddleware } from "./state-api.ts";
import { shareMiddleware } from "./share-api.ts";
import { crmSyncMiddleware } from "./crm-sync-api.ts";
import { jobsMiddleware } from "./jobs-api.ts";
import { pdfMiddleware } from "./pdf-api.ts";
import { store } from "./store.ts";
export async function createApi() {
  const app = Fastify({ logger: false, bodyLimit: 80 * 1024 * 1024 });
  await app.register(middie);
  for (const middleware of [
    authMiddleware(),
    assetsMiddleware(),
    localizationMiddleware(),
    templateLabelsMiddleware(),
    templatePreviewMiddleware(),
    templateImportMiddleware(),
    jobsMiddleware(),
    stateMiddleware(),
    shareMiddleware(),
    crmSyncMiddleware(),
    pdfMiddleware(),
  ])
    app.use(middleware);
  app.all("/api/*", async (_req, reply) =>
    reply.code(404).send({ error: "API 不存在" }),
  );
  app.all("/api", async (_req, reply) =>
    reply.code(404).send({ error: "API 不存在" }),
  );
  const root = resolve("dist");
  if (existsSync(resolve(root, "index.html"))) {
    await app.register(staticFiles, { root, index: false });
    app.setNotFoundHandler((request, reply) => {
      if (request.url.split("?")[0].startsWith("/api"))
        return reply.code(404).send({ error: "API 不存在" });
      if (
        request.method === "GET" &&
        request.headers.accept?.includes("text/html") &&
        !request.url.split("?")[0].includes(".")
      )
        return reply.sendFile("index.html");
      return reply.code(404).send({ error: "文件不存在" });
    });
    app.get("/", (_req, reply) => reply.sendFile("index.html"));
  }
  app.addHook("onClose", async () => {
    await store.close();
  });
  return app;
}
if (import.meta.url === new URL(process.argv[1], "file:").href) {
  const app = await createApi();
  const address = await app.listen({
    host: process.env.QUOTE_API_HOST || "127.0.0.1",
    port: Number(process.env.PORT) || 3000,
  });
  process.stdout.write(`Trade Kit API: ${address}\n`);
  for (const signal of ["SIGINT", "SIGTERM"] as const)
    process.on(signal, () => {
      void app.close();
    });
}
