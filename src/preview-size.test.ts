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
