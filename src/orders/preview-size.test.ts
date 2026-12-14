import test from 'node:test';
import assert from 'node:assert/strict';
import {previewWidth} from './preview-size.ts';
test('whole page fits both dimensions independently of raster resolution',()=>{
 const space={width:600,height:500};
 for(const scale of [1,2]){
  const page={width:893*scale,height:1263*scale};
  const width=previewWidth(space,page,null);
  assert.ok(width<=space.width);assert.ok(width*page.height/page.width<=space.height);
  assert.equal(previewWidth(space,page,100),600);
  assert.equal(previewWidth(space,page,150),900);
 }
 assert.equal(previewWidth({width:200,height:900},{width:893,height:1263},null),200);
});

test('zoom defaults to compact width, restores valid choices and tolerates blocked storage',async t=>{
 const {readPreviewZoom,savePreviewZoom}=await import('./preview-size.ts');
 const values=new Map<string,string>();
 const descriptor=Object.getOwnPropertyDescriptor(globalThis,'localStorage');
 Object.defineProperty(globalThis,'localStorage',{configurable:true,value:{getItem:(key:string)=>values.get(key)??null,setItem:(key:string,next:string)=>{values.set(key,next);}}});
 t.after(()=>{if(descriptor)Object.defineProperty(globalThis,'localStorage',descriptor);else Reflect.deleteProperty(globalThis,'localStorage');});
 assert.equal(readPreviewZoom(),undefined);
 assert.equal(values.size,0,'reading the automatic default must not write it');
 values.set('trade-kit-preview-zoom','100');
 assert.equal(readPreviewZoom(),undefined,'old automatic width preference is ignored');
 savePreviewZoom(undefined);
 assert.equal(values.has('trade-kit-preview-zoom-v2'),false,'automatic default is never saved');
 for(const zoom of [null,100,140,10]){savePreviewZoom(zoom);assert.equal(values.get('trade-kit-preview-zoom-v2'),JSON.stringify(zoom));assert.equal(readPreviewZoom(),zoom);}
 for(const invalid of ['bad','0','181']){values.set('trade-kit-preview-zoom-v2',invalid);assert.equal(readPreviewZoom(),undefined);}
 t.mock.method(localStorage,'getItem',()=>{throw new Error('blocked');});
 t.mock.method(localStorage,'setItem',()=>{throw new Error('blocked');});
 assert.equal(readPreviewZoom(),undefined);assert.doesNotThrow(()=>savePreviewZoom(150));
});

test('default preview is 75 percent with an 820 pixel cap',()=>{
 assert.equal(previewWidth({width:800,height:900},{width:600,height:800},undefined),600);
 assert.equal(previewWidth({width:1600,height:900},{width:600,height:800},undefined),820);
});
