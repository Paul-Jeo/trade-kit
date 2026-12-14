import {beforeEach,after} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

// Import before provider modules: Gemini captures its config path at module load.
const dir=mkdtempSync(join(tmpdir(),'translation-unit-'));
const names=['QUOTE_GEMINI_CONFIG','QUOTE_DEEPSEEK_CONFIG','GEMINI_API_KEY'] as const;
const previous=Object.fromEntries(names.map(name=>[name,process.env[name]]));
const gemini=join(dir,'gemini.json'),deepseek=join(dir,'deepseek.json');
function reset(){
 process.env.QUOTE_GEMINI_CONFIG=gemini;
 process.env.QUOTE_DEEPSEEK_CONFIG=deepseek;
 process.env.GEMINI_API_KEY='synthetic-unit-key';
}
reset();
beforeEach(t=>{
 assert.ok('mock' in t);
 reset();rmSync(gemini,{force:true});rmSync(deepseek,{force:true});
 let unexpected=0;
 t.mock.method(globalThis,'fetch',async()=>{unexpected++;throw new Error('Unmocked fetch in translation unit test');});
 // Provider retry logic can swallow fetch errors; still fail the test at teardown.
 t.after(()=>assert.equal(unexpected,0,'Translation test attempted an unmocked fetch'));
});
after(()=>{
 rmSync(dir,{recursive:true,force:true});
 for(const name of names){if(previous[name]===undefined)delete process.env[name];else process.env[name]=previous[name];}
});
