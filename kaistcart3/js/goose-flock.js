import {createGooseModels} from './goose-models.js';
import {createPondWalk} from './goose-roaming.js';

const count=17,gravity=9.81;
const clamp=(v,a,b)=>Math.min(b,Math.max(a,v));
const smooth=t=>{t=clamp(t,0,1);return t*t*(3-2*t);};
const angleDelta=(from,to)=>Math.atan2(Math.sin(to-from),Math.cos(to-from));

// The swept kart footprint is a rounded capsule around its longitudinal
// axis. Interpolate its height at closest contact so a jump can clear a bird.
function touchesBird(bird,beforeX,beforeZ,previous,kart){
  const s=Math.sin(kart.th),c=Math.cos(kart.th);
  const ax=(beforeX-previous.x)*c-(beforeZ-previous.z)*s;
  const az=(beforeX-previous.x)*s+(beforeZ-previous.z)*c;
  const bx=(bird.x-kart.x)*c-(bird.z-kart.z)*s;
  const bz=(bird.x-kart.x)*s+(bird.z-kart.z)*c;
  if(Math.min(ax,bx)>.96||Math.max(ax,bx)<-.96||Math.min(az,bz)>1.58||Math.max(az,bz)<-1.58)return false;
  const dx=bx-ax,dz=bz-az,den=dx*dx+dz*dz;
  function contact(t){
    t=clamp(t,0,1);
    const x=ax+t*dx,z=az+t*dz,end=z-clamp(z,-.59,.62);
    if(x*x+end*end>.96**2)return false;
    const base=previous.base+t*(kart.base-previous.base);
    return base<bird.y+.77 && base+1.1>bird.y+.12;
  }
  return contact(0)||contact(1)||(Math.abs(dx)>1e-8&&contact(-ax/dx))||
    (den>1e-8&&(contact((-ax*dx+(-.59-az)*dz)/den)||contact((-ax*dx+(.62-az)*dz)/den)));
}

export function createGooseFlock(scene,world,groundAt,random=Math.random){
  const pond=world.D.areas.find(a=>a.id===-20786142),waterY=world.waterLevels.get(pond);
  const route=createPondWalk(world,random),canTravel=route.canTravel,models=createGooseModels(scene,count,waterY);
  const birds=Array.from({length:count},(_,i)=>{
    const row=Math.floor((i+1)/2),side=i===0?0:i%2?1:-1;
    return {x:0,y:0,z:0,heading:0,stride:i*2.39,flap:i*.91,flight:0,tilt:0,bank:0,
      mode:'walking',lag:row*1.44+(side<0?.42:0),side:side*(.89+.15*Math.sin(i*2.2))+.32*Math.sin(row),
      phase:i*2.39,vx:0,vy:0,vz:0,rearm:0,graze:0,look:0,swim:0,wake:0};
  });
  const target={};
  let time=0,lastKart=null,wasNear=false;
  function slot(b){
    const weave=.24*Math.sin(time*.53+b.phase)+.15*Math.sin(time*.21+b.phase*1.7);
    route.slot(b.lag-.19*Math.sin(time*.43+b.phase),b.side+weave,target);
  }
  const surface={y:0,swim:0,wake:0};
  function readSurface(b){
    const inset=route.waterDepth(b.x,b.z);
    surface.swim=0;surface.wake=0;
    if(inset<=-.65){surface.y=groundAt(b.x,b.z);return;}
    // The model origin is at the feet. At full draft the lower belly sits
    // below the water mesh and the breast, folded wings and neck are exposed.
    const draft=.28,bob=.012*Math.sin(time*2.2+b.phase)+.005*Math.sin(time*3.1+b.z*.4);
    const floatY=waterY-draft+bob;
    // A 5 m ground triangle can straddle the shoreline. Follow its actual
    // slope until the pond is deep enough to lift the bird off its feet.
    if(inset>=7.1){surface.y=floatY;surface.swim=1;surface.wake=1;return;}
    let bed=groundAt(b.x,b.z);
    const deep=smooth((inset-2.5)/4.6);
    bed+=deep*(Math.min(bed,waterY-.75)-bed);
    const shore=smooth((inset+.65)/1.3);
    surface.swim=shore*smooth((waterY-bed)/draft);
    surface.y=bed+shore*Math.max(0,floatY-bed);
    surface.wake=surface.swim*smooth((inset-1.4)/1.3);
  }
  function settle(b){
    readSurface(b);b.y=surface.y;b.swim=surface.swim;b.wake=surface.wake;
    if(b.mode!=='returning')b.mode=b.swim>=.5?'swimming':'walking';
  }
  function groundFormation(){
    for(const b of birds){
      slot(b);b.x=target.x;b.z=target.z;b.heading=target.heading;
      b.mode='walking';b.flight=0;b.tilt=0;b.bank=0;b.rearm=0;b.graze=0;b.look=0;
      settle(b);
    }
    separate(Infinity);
    models.update(birds);
  }
  // Individuals give each other room at tight turns and where a returning
  // bird rejoins its row. They need more clearance from beak to tail than
  // across their shoulders. A low-flying bird has right of way on landing.
  function separate(dt){
    const limit=1.8*dt;
    for(const b of birds){b.shifted=false;b.avoidX=Math.sin(b.heading);b.avoidZ=Math.cos(b.heading);}
    for(let pass=0;pass<4;pass++){
      let adjusted=false;
      for(let i=0;i<birds.length;i++)for(let j=0;j<i;j++){
        const a=birds[i],b=birds[j],airA=a.mode==='airborne',airB=b.mode==='airborne';
        if((airA||airB)&&Math.abs(a.y-b.y)>.8)continue;
        const dx=a.x-b.x,dz=a.z-b.z,d2=dx*dx+dz*dz;
        if(d2>=.96**2)continue;
        const d=Math.sqrt(d2),ux=d>1e-6?dx/d:Math.cos(a.phase),uz=d>1e-6?dz/d:Math.sin(a.phase);
        const alongA=ux*a.avoidX+uz*a.avoidZ,alongB=ux*b.avoidX+uz*b.avoidZ;
        const overlap=.65+.15*(alongA*alongA+alongB*alongB)-d;
        if(overlap<.0001)continue;
        const share=airA&&!airB?.16:airB&&!airA?.84:.5;
        let da=Math.min(limit,share*overlap),db=Math.min(limit,(1-share)*overlap);
        if(!canTravel(a.x+ux*da,a.z+uz*da)){da=0;db=Math.min(limit,overlap);}
        if(!canTravel(b.x-ux*db,b.z-uz*db)){
          db=0;const more=Math.min(limit,overlap);
          if(canTravel(a.x+ux*more,a.z+uz*more))da=more;
        }
        if(da){a.x+=ux*da;a.z+=uz*da;a.shifted=true;}
        if(db){b.x-=ux*db;b.z-=uz*db;b.shifted=true;}
        adjusted||=da>0||db>0;
      }
      if(!adjusted)break;
    }
    for(const b of birds)if(b.shifted&&b.mode!=='airborne')settle(b);
  }
  function launch(b,kart,speed){
    const along=Math.atan2(kart.vx,kart.vz);
    const side=Math.sign((b.x-kart.x)*Math.cos(along)-(b.z-kart.z)*Math.sin(along))||Math.sign(Math.sin(b.phase+.27));
    const heading=along+side*(.13+.13*(1+Math.sin(b.phase))*.5),dx=Math.sin(heading),dz=Math.cos(heading);
    b.vy=3.1+Math.min(4.9,speed*.23);
    const airTime=2*b.vy/gravity,horizontal=2+Math.min(9,speed*.39);
    const travel=(1-Math.exp(-.6*airTime))/.6;
    const reach=travel*horizontal;
    let room=0;
    for(let d=.35;d<=reach+.35;d+=.35){
      if(!canTravel(b.x+dx*d,b.z+dz*d))break;
      room=d;
    }
    const v=Math.min(horizontal,room/travel);
    b.vx=dx*v;b.vz=dz*v;b.mode='airborne';b.airTime=0;b.launchHeading=heading;b.launchSide=side;
    b.rearm=1.3;b.graze=0;b.look=0;b.swim=0;b.wake=0;
  }
  function airborne(b,dt){
    const drag=Math.exp(-.6*dt),advance=(1-drag)/.6;
    const x=b.x+b.vx*advance,z=b.z+b.vz*advance;
    if(canTravel(x,z)){b.x=x;b.z=z;}else{b.vx=0;b.vz=0;}
    b.vx*=drag;b.vz*=drag;b.y+=b.vy*dt-.5*gravity*dt*dt;b.vy-=gravity*dt;
    b.airTime+=dt;b.flight=Math.min(1,b.airTime*9);b.flap+=dt*(13.5+1.5*Math.sin(b.phase));
    b.heading+=angleDelta(b.heading,b.launchHeading)*(1-Math.exp(-6*dt));
    b.tilt=clamp(b.vy*.065,-.34,.47)*b.flight;
    b.bank=b.launchSide*.19*Math.sin(Math.min(1,b.airTime*2.5)*Math.PI);
    readSurface(b);
    if(b.vy<=0 && b.y<=surface.y){
      b.y=surface.y;b.swim=surface.swim;b.wake=surface.wake;b.mode='returning';b.rearm=1.3;b.bank=0;
    }
  }
  function follow(b,dt){
    slot(b);
    const dx=target.x-b.x,dz=target.z-b.z,d=Math.hypot(dx,dz);
    const catchup=b.mode==='returning',move=Math.min(d,dt*(catchup?2.7:2.1));
    const oldX=b.x,oldZ=b.z;
    if(d>.0001){
      let heading=Math.atan2(dx,dz);
      if(canTravel(b.x+Math.sin(heading)*move,b.z+Math.cos(heading)*move)){
        b.x+=dx/d*move;b.z+=dz/d*move;
      }else{
        // Walk around the obstruction on the side nearer this bird's slot.
        const sign=b.side>=0?1:-1;
        for(const turn of [.60,-.60,1.15,-1.15,1.65,-1.65]){
          const angle=heading+turn*sign,x=b.x+Math.sin(angle)*move,z=b.z+Math.cos(angle)*move;
          if(canTravel(x,z)){b.x=x;b.z=z;break;}
        }
      }
      if(b.x!==oldX || b.z!==oldZ)heading=Math.atan2(b.x-oldX,b.z-oldZ);
      if(!route.resting||move>.4*dt||catchup)
        b.heading+=angleDelta(b.heading,heading)*(1-Math.exp(-6.5*dt));
    }
    if(catchup&&d<.38)b.mode='walking';
    settle(b);
    const resting=route.resting&&!catchup&&b.swim<.1;
    const graze=resting&&route.onGrass(b.x,b.z)?(.5+.5*Math.sin(time*(.94+.19*Math.cos(b.phase))+b.phase))**1.5:0;
    const blend=1-Math.exp(-4.4*dt);
    b.graze+=(graze-b.graze)*blend;
    b.look+=((resting?.40*Math.sin(time*.69+b.phase):0)-b.look)*blend;
    b.stride+=Math.hypot(b.x-oldX,b.z-oldZ)*(6.2-2.2*b.swim)+dt*.8*b.swim;
    b.flight=Math.max(0,b.flight-2.5*dt);b.tilt*=Math.exp(-9*dt);b.flap+=dt*10*b.flight;
  }
  groundFormation();
  function resetKartContact(){lastKart=null;}
  function update(dt,player){
    if(!(dt>0)||!player?.body)return;
    dt=Math.min(dt,.12);
    route.slot(5,0,target);
    const near=(player.x-target.x)**2+(player.z-target.z)**2<190**2;
    if(!near){
      time+=dt;route.advance(dt,time);
      models.group.visible=false;wasNear=false;resetKartContact();return;
    }
    if(!wasNear){groundFormation();wasNear=true;}
    const kart={x:player.x,z:player.z,th:player.th,base:player.body.y-player.body.rideHeight,
      vx:player.vx,vz:player.vz};
    const speed=Math.hypot(kart.vx,kart.vz);
    const travelled=lastKart?Math.hypot(kart.x-lastKart.x,kart.z-lastKart.z):0;
    const canHit=lastKart && speed>.55 && travelled>.001 && travelled<=Math.max(1.8,(speed+6)*dt*1.65);
    time+=dt;route.advance(dt,time);
    for(const b of birds){
      const beforeX=b.x,beforeZ=b.z;
      b.rearm=Math.max(0,b.rearm-dt);
      if(b.mode==='airborne')airborne(b,dt);
      else{
        follow(b,dt);
        if(canHit&&!b.rearm&&touchesBird(b,beforeX,beforeZ,lastKart,kart))launch(b,kart,speed);
      }
    }
    separate(dt);
    lastKart=kart;models.update(birds);
  }
  return {birds,update,resetKartContact};
}
