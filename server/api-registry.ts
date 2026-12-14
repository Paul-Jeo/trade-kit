import { authApi } from "./auth.ts";
import { assetsApi } from "./assets-api.ts";
import { localizationApi } from "./localization-api.ts";
import { templateLabelsApi } from "./templates/labels-api.ts";
import { templatePreviewApi } from "./templates/preview-api.ts";
import { templateImportApi } from "./templates/import-api.ts";
import { jobsApi } from "./jobs-api.ts";
import { stateApi } from "./state-api.ts";
import { shareApi } from "./share-api.ts";
import { crmSyncApi } from "./feishu/crm-sync-api.ts";
import { pdfApi } from "./pdf-api.ts";

// Keep authentication first, before any handler that reads the current user.
export const apiModules = [
  authApi, assetsApi, localizationApi, templateLabelsApi, templatePreviewApi, templateImportApi,
  jobsApi, stateApi, shareApi, crmSyncApi, pdfApi,
] as const;
