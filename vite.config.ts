import { templateImportApi } from './server/template-import-api.ts';
import { templateLabelsApi } from "./server/template-labels-api.ts";
import { templatePreviewApi } from "./server/template-preview-api.ts";
import { localizationApi } from "./server/localization-api.ts";
import { assetsApi } from "./server/assets-api.ts";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { jobsApi } from "./server/jobs-api.ts";
import { authApi } from "./server/auth.ts";
import { stateApi } from "./server/state-api.ts";
import { shareApi } from "./server/share-api.ts";
import { crmSyncApi } from "./server/crm-sync-api.ts";
import { pdfApi } from "./server/pdf-api.ts";

export default defineConfig({
  server: {
    host: "127.0.0.1",
    fs: {
      deny: [".env", ".env.*", "*.{crt,pem,key,p12,pfx,cer,der}", ".npmrc", ".yarnrc.yml", "**/.git/**", "**/server/private/**", "**/.local/**"],
    },
  },
  preview: { host: "127.0.0.1" },
  plugins: [react(), authApi(), assetsApi(), localizationApi(), templateLabelsApi(), templatePreviewApi(), templateImportApi(), jobsApi(), stateApi(), shareApi(), crmSyncApi(), pdfApi()],
});
