import { readFileSync, realpathSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { SceneSpec } from './three-blender.ts';

// Assets are local to this design. Restrict GLB to a single embedded buffer.
// There is no network resolver and no code from scene files is executed.
export function loadGlb(root:string, relative:string) {
  const name = /^(?:\.design\/)?assets\/3d\/([a-zA-Z0-9_-][a-zA-Z0-9_.-]*\.glb)$/.exec(relative)?.[1];
  if (!name) throw Error('Expected a GLB file in assets/3d');
  const path = resolve(realpathSync(root),'.design','assets','3d',name);
  if (realpathSync(path)!==path) throw Error('GLB must not be a symlink');
  const stat = statSync(path);
  if (!stat.isFile() || stat.size > 16*1024*1024 || stat.size<20) throw Error('Expected a GLB up to 16 MiB');
  const file = readFileSync(path);
  const jsonSize = file.readUInt32LE(12);
  if (file.toString('ascii',0,4)!=='glTF' || file.readUInt32LE(4)!==2 ||
      file.readUInt32LE(8)!==file.length || file.readUInt32LE(16)!==0x4e4f534a ||
      jsonSize>file.length-28 || file.readUInt32LE(24+jsonSize)!==0x004e4942 ||
      file.readUInt32LE(20+jsonSize)!==file.length-28-jsonSize) throw Error('Invalid GLB 2.0 container');
  const doc=JSON.parse(file.toString('utf8',20,20+jsonSize));
  if (doc.asset?.version!=='2.0' || doc.buffers?.length!==1 ||
      doc.buffers[0].uri !== undefined || doc.images?.some((img:{uri?:string})=>img.uri!==undefined) ||
      !doc.meshes?.length || doc.extensionsRequired?.length)
    throw Error('Use self-contained uncompressed GLB 2.0 meshes with embedded textures');
  return {bytes:file.toString('base64'),path};
}

export function buildThreeStage(pluginRoot:string,spec:SceneSpec,view:string,glb?:string) {
  const library = readFileSync(join(pluginRoot,'runtime','vendor','three','stage.min.js'),'utf8');
  if (!glb && (!spec.primitives?.length || spec.primitives.length>128))
    throw Error('Three.js preview requires a GLB or 1–128 primitives');
  const data=JSON.stringify({spec,view,glb}).replaceAll('<','\\u003c');
  return `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none';script-src 'unsafe-inline';style-src 'unsafe-inline';img-src blob:;connect-src blob:">
<title>Three.js · AGY Design</title><style>body{margin:0}canvas{display:block;width:100vw;height:100vh}</style></head>
<body><canvas></canvas><script>${library.replace(/<\/script/gi,'<\\/script')}</script>
<script type="application/json" id="scene">${data}</script>
<script>globalThis.__drawing=globalThis.__agyRender(JSON.parse(document.getElementById('scene').textContent))
.catch(e=>{document.body.dataset.renderer='error';document.body.textContent=String(e);return null});</script></body></html>`;
}
