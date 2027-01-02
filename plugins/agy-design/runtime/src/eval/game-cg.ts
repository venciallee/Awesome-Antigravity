import { createHash } from 'node:crypto';
import type { RawCdpClient } from '../export/cdp.ts';
import type { PlaybackCheck, PlaybackResult } from './playback.ts';

// Use the same run, crop and clock as playback. A positive pixel difference
// alone says nothing about optical accuracy, physical contact or visual taste.
export interface SceneCheck {
  conceptBoardId?: string;
  threshold?: number;
  minBright?: number;
  maxBright?: number;
}

export function validateScene(step: PlaybackCheck, boards: Set<string>) {
  const check = step.scene;
  if (check === undefined) return;
  if (!step.region || !step.changed || !check || typeof check !== 'object' || Array.isArray(check) ||
      !Object.keys(check).length || Object.keys(check).some(k => !['conceptBoardId','threshold','minBright','maxBright'].includes(k)))
    throw Error('scene requires a changed element, a local region and a concept or light check');
  const {conceptBoardId: ref, threshold, minBright, maxBright} = check;
  if (ref !== undefined && (!boards.has(ref) || ref === step.boardId))
    throw Error('Select a separate HTML concept board in this run');
  if (threshold !== undefined && (!Number.isInteger(threshold) || threshold < 1 || threshold > 255))
    throw Error('scene.threshold must be an integer in 1–255');
  if ([minBright,maxBright].some(n => n !== undefined && (!Number.isSafeInteger(n) || n < 0 || threshold === undefined)) ||
      (minBright ?? 0) > (maxBright ?? Infinity))
    throw Error('Expected ordered bright pixel counts and an explicit threshold');
}

export async function measureCrop(client: RawCdpClient, png: Buffer, check: SceneCheck) {
  const sha256 = createHash('sha256').update(png).digest('hex');
  const width = png.readUInt32BE(16), height = png.readUInt32BE(20);
  const base = {sha256,width,height,conceptBoardId:check.conceptBoardId};
  if (check.threshold === undefined) return base;
  if (width * height > 4_194_304 || png.length > 8_388_608) throw Error('Use a smaller scene region');
  // Use a separate JS realm to keep the board's scripts out of the PNG decoder.
  const tree = await client.send<{frameTree:{frame:{id:string}}}>('Page.getFrameTree');
  const {executionContextId} = await client.send<{executionContextId:number}>('Page.createIsolatedWorld',
    {frameId:tree.frameTree.frame.id,worldName:'agy-scene-readback'});
  const response = await client.send<{result:{value?:{bright:number;visible:number}}}>('Runtime.evaluate',{
    contextId:executionContextId, awaitPromise:true, returnByValue:true,
    expression:`(async()=>{
      const img = new Image();
      img.src = "data:image/png;base64,${png.toString('base64')}";
      await img.decode();
      const c = document.createElement('canvas');
      c.width=img.naturalWidth; c.height=img.naturalHeight;
      const ctx=c.getContext('2d');
      ctx.drawImage(img,0,0);
      const px=ctx.getImageData(0,0,c.width,c.height).data;
      let bright=0,visible=0;
      for(let i=0;i<px.length;i+=4){
        if(px[i+3]!==255)continue;
        visible++;
        if(Math.min(px[i],px[i+1],px[i+2])>=${check.threshold})bright++;
      }
      return {bright,visible};
    })()`
  });
  const sample = response.result.value;
  if (!sample?.visible) throw Error('No opaque pixels measured');
  return {...base,...sample,threshold:check.threshold};
}

export function scenePairs(playback: PlaybackResult[], screenshots:Record<string,string>,
    evidence:Record<string,{inputSha256:string;screenshotSha256:string|null}>) {
  return playback.flatMap(frame => {
    const ref=frame.scene?.conceptBoardId;
    if (!ref || !frame.scene || !frame.regionImages || !evidence[ref]?.screenshotSha256 || !screenshots[ref]) return [];
    return [{board:frame.boardId, timeMs:frame.timeMs, input:evidence[frame.boardId]?.inputSha256,
      concept:ref, reference:screenshots[ref], referenceSha256:evidence[ref]?.screenshotSha256,
      frame:frame.screenshot, crop:frame.regionImages.after, cropSha256:frame.scene.sha256,
      playbackPassed:frame.passed, visualVerdict:'unverified' as const}];
  });
}

// Browser-side measurements in CSS pixels, after the preview wrapper's zoom.
// Native canvas controls are not DOM targets. Missing hit areas remain unknown.
export function sceneViewport() {
  const root = document.getElementById('ag-preview-root');
  if (!root) return null;
  const visible = (el: HTMLElement) => el.checkVisibility({checkOpacity:true,checkVisibilityCSS:true});
  const stage = Array.from(root.querySelectorAll('canvas')).filter(visible).map(el => {
    const box=el.getBoundingClientRect();
    return {id:el.dataset.ueId, cssWidth:Math.round(box.width), cssHeight:Math.round(box.height),
      bufferWidth:el.width, bufferHeight:el.height, dpr:devicePixelRatio};
  }).filter(c => c.cssWidth >= innerWidth * 0.55 && c.cssHeight >= 120)
    .sort((a,b)=>b.cssWidth*b.cssHeight-a.cssWidth*a.cssHeight)[0];
  if (!stage) return null;
  const targets = Array.from(root.querySelectorAll<HTMLElement>('button,[role=button],[role=slider],[role=radio],[data-action]'))
    .filter(el=>visible(el) && !el.matches(':disabled,[aria-disabled=true]'))
    .map(el=>{const b=el.getBoundingClientRect();return {id:el.dataset.ueId,w:Math.floor(b.width),h:Math.floor(b.height)};})
    .filter(b=>b.w>0 && b.h>0 && Math.min(b.w,b.h)<44)
    .sort((a,b)=>Math.min(a.w,a.h)-Math.min(b.w,b.h)).slice(0,12);
  return {stage,targets};
}
