import assert from 'node:assert/strict';

// Inspect rendered geometry and pixels, independently of controller state.
const raster = evaluate => evaluate(`(() => {
  const c = document.querySelector('.scene canvas').getContext('2d');
  const data = c.getImageData(0,0,320,180).data;
  let glint=0, mirror=0, sum=0, transmitted=0, reflected=0, area=0, edge=0, signature=0;
  for (let i=0;i<320*180;i++){
    const x=i%320,y=Math.floor(i/320),v=data[4*i];
    if(x>=160 && y<78 && v>=240) glint+=x<230?1:-1;
    if(x>=160 && y>=78 && v>=170 && v<230) {mirror++;sum+=x}
    if(x>166 && v>222 && data[4*i+2]<140) {
      if(y>92)transmitted++;
      if(y<88)reflected++;
    }
    if(v>=128)area++;
    if(v>20&&v<250)edge++;
    signature=(signature*31+v)>>>0;
  }
  return {glint,mirror,center:mirror?sum/mirror:null,transmitted,reflected,area,edge,signature};
})()`);

export const studyReplays = {
  async G06({seek,rect,shot}) {
    const foot=async()=> (await rect('.paw')).left-(await rect('.stone')).left;
    await seek(80); const start=await foot(), body=await rect('.torso');
    await shot('plant'); await seek(440);
    assert.ok(Math.abs(await foot()-start)<1,'Planted paw slid');
    assert.ok((await rect('.torso')).left>body.left+40);
    await seek(750);assert.ok(await foot()>50);await shot('swing');
  },
  async G07({seek,rect,shot,click,state}) {
    await seek(0);const eye=await rect('.eye'),head=await rect('.head');
    await seek(200);assert.ok((await rect('.eye')).x>eye.x+18 && (await rect('.head')).x===head.x,'Gaze did not lead');
    await shot('look');await seek(700);assert.ok((await rect('.head')).x>head.x+30);await shot('turn');
    await click('left');await state('locked');await click('right');await state('open');
  },
  async C06({seek,rect,shot}) {
    await seek(0);const brow=await rect('.brow'), shoulders=await rect('.shoulders');
    await seek(200);assert.ok((await rect('.brow')).y<brow.y-20 && (await rect('.shoulders')).y===shoulders.y,'Reaction order changed');
    await shot('notice');await seek(600);assert.ok((await rect('.shoulders')).y<shoulders.y-22);await shot('tense');
    await seek(1350);assert.equal((await rect('.shoulders')).y,shoulders.y);await shot('release');
  },
  async C07({evaluate,click,shot}) {
    const left=await raster(evaluate);await shot('left');
    await click('move');const moved=await raster(evaluate);await shot('moved');
    assert.ok(left.mirror>20 && moved.mirror>20 && moved.center-left.center>6,'Reflection did not follow cup');
    assert.ok(left.glint>6 && left.glint===moved.glint,'Fixed key light moved');
    await click('shade');const shade=await raster(evaluate);await shot('flag');
    assert.ok(!shade.glint && moved.center===shade.center,'Flag did not isolate key light');
    await click('right');assert.ok((await raster(evaluate)).glint< -6);await shot('right');
  },
  async C08({evaluate,click,shot,state}) {
    await click('enter');await state('19.47');await shot('air');
    await click('exit');await state('48.59');
    await click('critical');await state('74.62');assert.ok((await raster(evaluate)).transmitted>60);
    await shot('transmitted');await click('beyond');await state('TIR');
    const frame=await raster(evaluate);
    assert.ok(!frame.transmitted && frame.reflected>60,'Incorrect ray beyond critical angle');
    await shot('reflected');
  },
  async C09({evaluate,click,shot}) {
    const coarse=await raster(evaluate);await shot('coarse');
    await click('samples');const sampled=await raster(evaluate);await shot('coarse4');
    await click('mesh');const fine=await raster(evaluate);await shot('fine4');
    await click('samples');const native=await raster(evaluate);await shot('fine');
    const circle=Math.PI*132*72;
    assert.ok(Math.abs(native.area-circle)<200 && native.area-coarse.area>2000,'Mesh refinement missing');
    assert.ok(Math.abs(fine.area-native.area)<200 && Math.abs(coarse.area-sampled.area)<200 &&
      native.signature!==fine.signature && coarse.signature!==sampled.signature && fine.edge>100,'Sampling did not change edge coverage');
  },
  async X03({seek,rect,shot,click,state}) {
    const start=await rect('.parcel');
    await click('reach');await seek(320);await click('cancel');await seek(800);await state('free');
    assert.equal((await rect('.parcel')).y,start.y);await shot('cancelled');
    for(let i=0;i<2;i++){
      await click('reach');await seek(400);await state('held');
      await seek(760);const obj=await rect('.parcel'),hand=await rect('.hand');
      assert.ok(obj.y<start.y-40 && Math.abs(hand.bottom-obj.top)<1 && hand.left===obj.left,'Lost grip');
      if(!i){await click('cancel');await state('free');assert.equal((await rect('.parcel')).y,start.y)}
    }
    await shot('held');
  },
};
