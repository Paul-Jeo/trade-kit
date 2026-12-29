import type { AcquisitionSkill } from './agent.ts';
import { batchGenerateOutreachDrafts } from './outreach.ts';
import { prospect, research } from './service.ts';

// Both the authenticated UI routes and authorized automations call these member-scoped writers.
export const prospectSkills = {
  prospect_research: research,
  prospect_find: prospect,
  prospect_draft: batchGenerateOutreachDrafts,
} satisfies Record<AcquisitionSkill,unknown>;
