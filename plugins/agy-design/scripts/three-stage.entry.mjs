// Bundled separately so the editor never pays for an unused renderer.
import * as T from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';

async function draw({spec, glb, view}) {
  const canvas = document.querySelector('canvas');
  const renderer = new T.WebGLRenderer({canvas, alpha:true, antialias:true, preserveDrawingBuffer:true});
  renderer.setSize(1280,720,false);
  renderer.toneMapping = T.ACESFilmicToneMapping;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = T.PCFSoftShadowMap;
  const scene = new T.Scene();
  if (!spec.transparentBackground) scene.background = new T.Color(spec.background ?? '#e9eaed');
  const pmrem = new T.PMREMGenerator(renderer);
  const room = new RoomEnvironment();
  scene.environment = pmrem.fromScene(room,0.03).texture;
  scene.environmentIntensity = 0.8;
  pmrem.dispose();
  room.dispose();
  const group = new T.Group();
  scene.add(group);
  if (glb) {
    const manager = new T.LoadingManager();
    manager.setURLModifier(url => {
      if (!url.startsWith('blob:')) throw Error('External asset blocked');
      return url;
    });
    const bytes = Uint8Array.from(atob(glb), c => c.charCodeAt(0));
    const asset = await new GLTFLoader(manager).parseAsync(bytes.buffer,'');
    group.add(asset.scene);
  } else {
    for (const p of spec.primitives) {
      const geometry = {
        box:()=>new T.BoxGeometry(),
        'rounded-box':()=>new RoundedBoxGeometry(1,1,1,5,0.07),
        cylinder:()=>new T.CylinderGeometry(0.5,0.5,1,96),
        sphere:()=>new T.SphereGeometry(0.5,96,64),
        plane:()=>new T.PlaneGeometry().rotateX(-Math.PI/2),
        torus:()=>new T.TorusGeometry(0.5,0.16,48,128).rotateX(-Math.PI/2),
      }[p.kind]();
      const mesh = new T.Mesh(geometry, new T.MeshStandardMaterial({
        color:p.color ?? '#cfcfcf', roughness:p.roughness ?? 0.35, metalness:p.metalness ?? 0,
      }));
      if (p.position) mesh.position.fromArray(p.position);
      if (p.rotation) mesh.rotation.set(...p.rotation.map(x=>T.MathUtils.degToRad(x)));
      if (p.scale) mesh.scale.fromArray(p.scale);
      group.add(mesh);
    }
  }
  let count=0;
  group.traverse(obj=>{
    if (obj.isMesh) {obj.castShadow=true; obj.receiveShadow=true; count++;}
  });
  if (!count) throw Error('No renderable mesh');
  const key = new T.DirectionalLight(0xfff5eb,2.5);
  key.position.fromArray(spec.lightingPreset==='dramatic'?[3,2,-2]:spec.lightingPreset==='softbox'?[0,4,2]:[-3,5,4]);
  key.castShadow=true;
  key.shadow.mapSize.set(2048,2048);
  key.shadow.normalBias=.005;
  scene.add(key);
  const camera=new T.PerspectiveCamera(spec.camera?.fov??40,16/9,0.01,2000);
  const target=new T.Vector3().fromArray(spec.camera?.target??[0,0,0]);
  const eye=new T.Vector3().fromArray(spec.camera?.position??[3,2,5]);
  const dir = {front:[0,0,1],side:[1,0,0],top:[0,1,0]}[view];
  if (dir) eye.copy(new T.Vector3(...dir).multiplyScalar(eye.distanceTo(target)).add(target));
  if (view==='top') camera.up.set(0,0,-1);
  camera.position.copy(eye);
  camera.lookAt(target);
  renderer.render(scene,camera);
  const gl=renderer.getContext();
  if (gl.isContextLost() || gl.getError()!==gl.NO_ERROR || !renderer.info.render.triangles)
    throw Error('No verified triangle draw');
  document.body.dataset.renderer='three';
  return {revision:T.REVISION, meshes:count, triangles:renderer.info.render.triangles};
}
globalThis.__agyRender=draw;
