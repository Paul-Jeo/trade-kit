import {test} from 'node:test';
import assert from 'node:assert/strict';
import {encodeBackup,decodeBackup} from './backup-codec.ts';
test('repeated original images round-trip once without changing values or text',()=>{
 const image='data:image/jpeg;base64,'+'a'.repeat(100000);const source={quotes:Array.from({length:12},()=>({image,spec:'hello'}))};
 const raw=encodeBackup(source);assert.ok(raw.length<102000);assert.deepEqual(decodeBackup(raw),source);assert.deepEqual(decodeBackup(JSON.stringify(source)),source);
});
test('invalid image references do not silently drop images',()=>{
 assert.throws(()=>decodeBackup(JSON.stringify({format:'trade-kit-images-v1',images:[],data:{$quoteImage:1}})),/引用/);
});
