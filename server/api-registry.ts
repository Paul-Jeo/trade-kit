import { botsApi } from "./bots/api.ts";
import { localCliApi } from "./bots/local-cli-api.ts";
import { authApi } from "./auth.ts";
import { crmApi } from "./crm/api.ts";
import { itinerariesApi } from "./itineraries/api.ts";
import { prospectingApi } from "./prospecting/api.ts";
import { chatApi } from "./chat/api.ts";
import { kbApi } from "./kb/api.ts";
import { assetsApi } from "./assets-api.ts";
import { localizationApi } from "./localization-api.ts";
import { templateLabelsApi } from "./templates/labels-api.ts";
import { templatePreviewApi } from "./templates/preview-api.ts";
import { templateImportApi } from "./templates/import-api.ts";
import { jobsApi } from "./jobs-api.ts";
import { stateApi } from "./state-api.ts";
import { shareApi } from "./share-api.ts";
import { pdfApi } from "./pdf-api.ts";
import { xlsxExportApi } from "./xlsx-export-api.ts";

// Keep authentication first, before any handler that reads the current user.
export const apiModules = [
  authApi, botsApi, localCliApi, crmApi, itinerariesApi, prospectingApi, chatApi, kbApi, assetsApi, localizationApi, templateLabelsApi, templatePreviewApi, templateImportApi,
  jobsApi, stateApi, shareApi, pdfApi, xlsxExportApi,
] as const;
