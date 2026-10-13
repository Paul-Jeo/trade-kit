// Child process for persistence and abrupt request interruption checks. Never uses live Gemini.
import assert from 'node:assert/strict';
assert.ok(process.env.DATABASE_URL?.includes('/budget_'));
assert.notEqual(new URL(process.env.DATABASE_URL!).port,'55432');
const {translationBudget}=await import('../../server/translation-budget.ts');
if(process.argv[2]==='interrupt') {
 process.env.GEMINI_API_KEY='synthetic-budget-key';
 globalThis.fetch=async()=>{process.exit(0);};
 const {translateBatch}=await import('../../server/gemini.ts');
 await translateBatch([{id:'probe',path:[],source:'测试内容',context:'测试',mode:'translate'}]);
 throw new Error('Expected abrupt exit inside controlled fetch');
}
console.log(JSON.stringify(await translationBudget.read()));
const {store}=await import('../../server/store.ts');await store.close();
