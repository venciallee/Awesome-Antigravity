                                                    

// Signed distances, normals, occlusion and one secondary reflection are
// evaluated in world space. All geometry inputs are numbers, never shader text.
export function buildWebglStage(spec           , view        )         {
  const number = (x         , fallback        , lo=-1000, hi=1000) =>
    typeof x === 'number' && Number.isFinite(x) ? Math.min(hi, Math.max(lo,x)) : fallback;
  const vector = (a                    , base          ) => base.map((n,i)=>number(a?.[i],n));
  const color = (s                  , fallback        ) => {
    const value = /^#[0-9a-f]{6}$/i.test(s ?? '') ? s  : fallback;
    return [1,3,5].map(i=>(parseInt(value.slice(i,i+2),16)/255)**2.2);
  };
  const target = vector(spec.camera?.target,[0,0,0]);
  const hero = vector(spec.camera?.position,[3,2,5]);
  const distance = Math.max(1,Math.hypot(...hero.map((x,i)=>x-target[i] )));
  const axis = view==='front'?[0,0,1]:view==='side'?[1,0,0]:view==='top'?[0,1,0]:null;
  const eye = axis ? axis.map((n,i)=>target[i] +n*distance) : hero;
  if (Math.hypot(...eye.map((x,i)=>x-target[i] )) < 0.001) throw Error('Camera and target must differ');
  const shapes=['box','rounded-box','sphere','cylinder','torus','plane'];
  const objects = (spec.primitives ?? []).map(p=>{
    const kind = shapes.indexOf(p.kind);
    if (kind<0) throw Error('Unsupported primitive');
    return {
      pos:vector(p.position,[0,0,0]), rot:vector(p.rotation,[0,0,0]).map(x=>x*Math.PI/180),
      halfSize:vector(p.scale,[1,1,1]).map(x=>Math.max(0.001,Math.abs(x)*0.5)),
      color:color(p.color,'#d97757'), material:[number(p.metalness,0,0,1),number(p.roughness,0.4,0.04,1),kind],
    };
  });
  if (!objects.length || objects.length>24) throw Error('WebGL preview needs 1–24 supported scene primitives');
  const inputs={eye,target,objects,bg:color(spec.background,'#faf9f5'),alpha:spec.transparentBackground?0:1,
    fov:Math.tan(number(spec.camera?.fov,40,10,140)*Math.PI/360),
    light:spec.lightingPreset==='dramatic'?[3,2,-2]:spec.lightingPreset==='softbox'?[0,4,2]:[-3,5,4]};
  return `<!doctype html><meta charset="utf-8"><title>AGY WebGL preview</title>
<style>body{margin:0}canvas{display:block;width:100vw;height:100vh}</style>
<canvas width="1280" height="720"></canvas><script>
(() => {
const scene=${JSON.stringify(inputs)};
const gl=document.querySelector('canvas').getContext('webgl2',{preserveDrawingBuffer:true});
if(!gl)throw Error('WebGL2 unavailable');
const p=gl.createProgram();
function attach(type,source){
  const sh=gl.createShader(type);gl.shaderSource(sh,source);gl.compileShader(sh);
  if(!gl.getShaderParameter(sh,gl.COMPILE_STATUS))throw Error(gl.getShaderInfoLog(sh));
  gl.attachShader(p,sh);
}
attach(gl.VERTEX_SHADER,'#version 300 es\\nvoid main(){gl_Position=vec4(gl_VertexID==1?3.:-1.,gl_VertexID==2?3.:-1.,0.,1.);}');
attach(gl.FRAGMENT_SHADER,${JSON.stringify(fragment.replace('COUNT',String(objects.length)))});
gl.linkProgram(p);
if(!gl.getProgramParameter(p,gl.LINK_STATUS))throw Error(gl.getProgramInfoLog(p));
gl.useProgram(p);
const loc=k=>gl.getUniformLocation(p,k);
for(const k of ['eye','target','light','bg'])gl.uniform3fv(loc(k),scene[k]);
for(const k of ['alpha','fov'])gl.uniform1f(loc(k),scene[k]);
for(const k of ['pos','rot','halfSize','color','material'])gl.uniform3fv(loc(k+'[0]'),scene.objects.flatMap(o=>o[k]));
gl.drawArrays(gl.TRIANGLES,0,3);
if(gl.getError()===gl.NO_ERROR)document.body.dataset.renderer='webgl2';
})();
</script>`;
}

const fragment = `#version 300 es
precision highp float;
const int N=COUNT;
uniform vec3 pos[N],rot[N],halfSize[N],color[N],material[N],eye,target,light,bg;
uniform float fov,alpha;
out vec4 pixel;
mat2 turn(float a){float c=cos(a),s=sin(a);return mat2(c,-s,s,c);}
float sdf(vec3 v,int i){
  vec3 q=v-pos[i];
  q.xy=turn(rot[i].z)*q.xy;q.zx=turn(rot[i].y)*q.zx;q.yz=turn(rot[i].x)*q.yz;
  vec3 h=halfSize[i];
  int kind=int(material[i].z);
  if(kind==5)h.y=0.002;
  vec3 u=q/h;
  float m=min(h.x,min(h.y,h.z));
  if(kind==2)return (length(u)-1.)*m;
  if(kind==3){
    vec2 d=vec2(length(u.xz)-1.,abs(u.y)-1.);
    return (min(max(d.x,d.y),0.)+length(max(d,0.)))*m;
  }
  if(kind==4)return (length(vec2(length(u.xz)-1.,u.y))-0.32)*m;
  float radius=kind==1?m*0.20:0.;
  vec3 d=abs(q)-h+radius;
  return length(max(d,0.))+min(max(d.x,max(d.y,d.z)),0.)-radius;
}
int trace(vec3 origin,vec3 dir,out vec3 point){
  float t=0.0;
  for(int j=0;j<96;j++){
    point=origin+t*dir;
    float dist=2000.;int id=-1;
    for(int i=0;i<N;i++){float d=sdf(point,i);if(d<dist){dist=d;id=i;}}
    if(dist<0.00065)return id;
    t+=dist;if(t>2000.)break;
  }
  return -1;
}
vec3 normalAt(vec3 p,int i){
  vec2 e=vec2(0.001,0.);
  return normalize(vec3(sdf(p+e.xyy,i)-sdf(p-e.xyy,i),sdf(p+e.yxy,i)-sdf(p-e.yxy,i),sdf(p+e.yyx,i)-sdf(p-e.yyx,i)));
}
vec3 studio(vec3 r,float rough){
  float strip=pow(max(0.,dot(r,normalize(light))),mix(240.,4.,rough));
  return mix(vec3(.035),vec3(.5,.65,.9),r.y*.5+.5)+vec3(2.5)*strip;
}
vec4 shade(vec3 d){
  vec3 p; int i=trace(eye,d,p);
  if(i<0)return vec4(bg,alpha);
  vec3 n=normalAt(p,i),l=normalize(light),r=reflect(d,n),secondary;
  float metal=material[i].x, rough=material[i].y;
  vec3 base=color[i],f0=mix(vec3(.04),base,metal);
  vec3 fresnel=f0+(1.-f0)*pow(1.-clamp(dot(n,-d),0.,1.),5.);
  vec3 o=p+n*.003;
  float shadow=trace(o,l,secondary)<0?1.:0.;
  float lit=max(0.,dot(n,l))*shadow;
  vec3 reflection=studio(r,rough);
  int hit=trace(o,r,secondary);
  if(hit>=0){
    vec3 bounce=color[hit]*(.18+max(0.,dot(normalAt(secondary,hit),l)));
    reflection=mix(bounce,reflection,rough*rough);
  }
  vec3 diffuse=base*(1.-metal)*(.12+.94*lit);
  vec3 highlight=vec3(lit*pow(max(0.,dot(n,normalize(l-d))),mix(320.,6.,rough)));
  return vec4(diffuse*(1.-fresnel)+fresnel*(reflection+highlight),1.);
}
void main(){
  vec3 f=normalize(target-eye),r=normalize(cross(f,abs(f.y)>.999?vec3(0.,0.,-1.):vec3(0.,1.,0.))),u=cross(r,f);
  vec4 sum=vec4(0.);
  for(int i=0;i<4;i++){
    vec2 uv=(gl_FragCoord.xy+vec2(float(i%2),float(i/2))*.5-.25-vec2(640.,360.))/360.;
    vec4 sampleColor=shade(normalize(f+fov*(uv.x*r+uv.y*u)));
    sum+=vec4(sampleColor.rgb*sampleColor.a,sampleColor.a);
  }
  pixel=vec4(pow(clamp(sum.rgb/max(.001,sum.a),0.,1.),vec3(1./2.2)),1.)*(sum.a*.25);
}`;
