import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, realpathSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {PROSPECT_WORKFLOW_KEYS} from '../src/prospect-types.ts';
import {materializeSkillsForRun, scanHostSkills} from './bot-skills.mjs';

test('PAUL-8 desktop discovery uses the same keys as the three acquisition writers', t => {
  const home = realpathSync.native(mkdtempSync(join(tmpdir(),'vela-prospect-skills-')));
  t.after(() => rmSync(home,{recursive:true,force:true,maxRetries:3}));
  const found = scanHostSkills({home});
  const names = ['prospect_research','prospect_find','prospect_draft'];
  const ids = names.map(key => 'vela-builtin-'+key);
  const {skillsDir,index} = materializeSkillsForRun(found,ids,home);
  for (const [i,key] of names.entries()) {
    assert.ok(PROSPECT_WORKFLOW_KEYS.includes(key));
    const skill = found.skills.find(s => s.id === ids[i]);
    assert.equal(skill.source,'builtin');
    assert.equal(skill.name,key);
    assert.ok(index.includes(ids[i]));
    assert.equal(readFileSync(join(skillsDir,ids[i],'SKILL.md'),'utf8'),readFileSync(skill.path,'utf8'));
  }
  assert.ok(!index.includes('vela-browser'));
});
