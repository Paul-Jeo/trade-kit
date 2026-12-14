import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { apiModules } from "./server/api-registry.ts";

export default defineConfig({
  server: {
    host: "127.0.0.1",
    fs: {
      deny: [".env", ".env.*", "*.{crt,pem,key,p12,pfx,cer,der}", ".npmrc", ".yarnrc.yml", "**/.git/**", "**/server/private/**", "**/.local/**"],
    },
  },
  preview: { host: "127.0.0.1" },
  plugins: [react(), ...apiModules.map(plugin => plugin())],
});
