import Fastify from "fastify";
import middie from "@fastify/middie";
import staticFiles from "@fastify/static";
import { resolve } from "node:path";
import { existsSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { apiModules } from "./api-registry.ts";
import { store } from "./store.ts";

export async function createApi() {
  const app = Fastify({ logger: false, bodyLimit: 80 * 1024 * 1024 });
  await app.register(middie);
  for (const api of apiModules) app.use(api.middleware());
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
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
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
