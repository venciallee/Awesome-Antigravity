import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdirSync, mkdtempSync, rmSync, readFileSync, writeFileSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { findChromiumBinary } from '../src/export/cdp.ts';
import { ensureDesignWorkspace, upsertBoard } from '../src/storage/workspace.ts';
import { runDesignProbe } from '../src/eval/index.ts';
import { inspectRun } from '../src/eval/review.ts';
import { loadGlb, buildThreeStage } from '../src/export/three-stage.ts';
import { render3dScene } from '../src/export/three-blender.ts';
import { fileURLToPath } from 'node:url';

const pluginRoot = fileURLToPath(new URL('../../',import.meta.url));
const browser={skip:!findChromiumBinary()};
test('automatic coverage leaves and returns to default radios with two verified clicks',browser,async t=>{
  const root=mkdtempSync(join(tmpdir(),'radio-return-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  ensureDesignWorkspace(root,{activePacks:[]});
  for(const id of ['good','stuck','locked']){
    upsertBoard(root,{id,platform:'web',w:420,h:340,
      // ARIA conveys selection to assistive technology. Paint it explicitly so
      // the evidence cannot depend on browser-specific focus or hover styles.
      css:'button{background:#fff;color:#123}button[aria-checked="true"]{background:#123;color:#fff}',
      html:'<div role="radiogroup"><button data-ue-id="home" data-action="home" role="radio" aria-checked="true">Center</button>'+
        '<button data-ue-id="far" data-action="far" role="radio" aria-checked="false">Far</button></div>',
      logicJs:`for (const key of ['home','far']) onAction(key,()=>{
        if(key==='${id==='stuck'?'home':id==='locked'?'far':'never'}')return;
        boardRoot.querySelectorAll('button').forEach(b=>b.setAttribute('aria-checked',String(b.dataset.action===key)));
      });`});
  }
  const r=await runDesignProbe(root,{layers:[3]});
  const home=(id:string)=>r.interactions!.find(row=>row.boardId===id&&row.click==='home')!;
  assert.equal(home('good').radioSetup?.click,'far');
  assert.equal(home('good').passed,true);
  assert.equal(home('stuck').passed,false);
  assert.equal(home('locked').passed,false);
  const report=JSON.parse(readFileSync(r.reportPath,'utf8'));
  const img=join(dirname(r.reportPath),home('good').radioSetup!.screenshot);
  const end=join(dirname(r.reportPath),home('good').screenshot!);
  assert.ok(!readFileSync(img).equals(readFileSync(end)));
  writeFileSync(img,readFileSync(end));
  assert.ok(inspectRun(root,report).gaps.includes('Changed review captures'));
});

function triangle(external=false) {
  const geometry=Buffer.from(new Float32Array([-1,-1,0,1,-1,0,0,1,0]).buffer);
  const json=JSON.stringify({asset:{version:'2.0'},buffers:[{byteLength:36,...(external?{uri:'other.bin'}:{})}],
    bufferViews:[{buffer:0,byteOffset:0,byteLength:36,target:34962}],
    accessors:[{bufferView:0,componentType:5126,type:'VEC3',count:3,min:[-1,-1,0],max:[1,1,0]}],
    meshes:[{primitives:[{attributes:{POSITION:0}}]}],nodes:[{mesh:0}],scenes:[{nodes:[0]}],scene:0});
  const data=Buffer.from(json.padEnd(Math.ceil(json.length/4)*4,' '));
  const header=Buffer.alloc(20),bin=Buffer.alloc(8);
  header.write('glTF');header.writeUInt32LE(2,4);header.writeUInt32LE(28+data.length+geometry.length,8);
  header.writeUInt32LE(data.length,12);header.write('JSON',16);bin.writeUInt32LE(geometry.length);bin.write('BIN',4);
  return Buffer.concat([header,data,bin,geometry]);
}
test('local GLB input stays inside design assets and rejects network references',t=>{
  const root=mkdtempSync(join(tmpdir(),'asset-check-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const dir=join(root,'.design/assets/3d');
  mkdirSync(dir,{recursive:true});
  const file=join(dir,'test.glb');
  writeFileSync(file,triangle(true));
  assert.throws(()=>loadGlb(root,'assets/3d/test.glb'),/self-contained/);
  assert.throws(()=>loadGlb(root,'assets/3d/../test.glb'));
  writeFileSync(file,triangle());
  symlinkSync(file,join(dir,'alias.glb'));
  assert.throws(()=>loadGlb(root,'assets/3d/alias.glb'),/symlink/);
  assert.equal(loadGlb(root,'assets/3d/test.glb').bytes,triangle().toString('base64'));
  const built=buildThreeStage(pluginRoot,{id:'a',title:'</script><script>bad()',primitives:[{kind:'sphere',id:'test'}]},'front');
  assert.ok(!built.includes('</script><script>bad()'));
});
test('bundled Three.js loads actual binary geometry and renders without Blender or CDN',browser,async t=>{
  const root=mkdtempSync(join(tmpdir(),'three-mesh-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  ensureDesignWorkspace(root,{activePacks:[]});
  const modelPath='assets/3d/triangle.glb';
  mkdirSync(join(root,'.design/assets/3d'),{recursive:true});
  writeFileSync(join(root,'.design',modelPath),triangle());
  const result=await render3dScene(root,{boardId:'sample',engine:'three',modelPath,views:['front'],pluginRoot});
  assert.equal(result.engineUsed,'three',result.warnings.join(' '));
  assert.equal(result.renders.length,1);
  assert.ok(readFileSync(result.renders[0]!).length>1024);
});
