// A cubic B-spline over metre-spaced terrain samples gives the tyres a
// rounded approach to a kerb. It reproduces a flat or sloping plane exactly.
function cubic(a,b,c,d,t){
  return ((a+4*b+c)+t*(3*(c-a)+t*(3*(a-2*b+c)+t*(d-a+3*(b-c)))))/6;
}
const mix=(a,b,t)=>a+(b-a)*t;
const ease=t=>t*t*(3-2*t);

export function createCurbGround(world,groundAt){
  const grid=world.G,road=world.access.grid.d;
  // A speed hump has its own measured profile. Protect its full painted width.
  const humps=new Set();
  for(const b of world.bumps){
    const reach=Math.ceil(Math.hypot(b.hw,b.length/2))+2;
    for(let z=Math.floor(b.z)-reach;z<=b.z+reach;z++)for(let x=Math.floor(b.x)-reach;x<=b.x+reach;x++){
      const dx=x-b.x,dz=z-b.z;
      if(Math.abs(dx*b.dx+dz*b.dz)<=b.length/2+2 && Math.abs(dx*b.dz-dz*b.dx)<=b.hw+2)
        humps.add((z-grid.z0)*grid.w+x-grid.x0);
    }
  }
  function atBoundary(x,z){
    const i=x-grid.x0,j=z-grid.z0;
    if(i<3||j<3||i>=grid.w-3||j>=grid.h-3)return 0;
    let first=-1,edge=false;
    for(let dz=-2;dz<2;dz++)for(let dx=-2;dx<2;dx++){
      const k=(j+dz)*grid.w+i+dx,surface=grid.d[k];
      if(surface>=8||grid.decks.has(k)||grid.portals[k]||humps.has(k))return 0;
      const type=surface*2+road[k];
      if(first<0)first=type;
      else if(type!==first)edge=true;
    }
    if(!edge)return 0;
    const ground=groundAt(x,z);
    // Keep retaining banks and garage drops distinct from low pavement steps.
    for(const [dx,dz] of [[-1,0],[1,0],[0,-1],[0,1]]){
      if(Math.abs(groundAt(x+dx,z+dz)-ground)>.5)return 0;
    }
    return 1;
  }
  // Only nearby cells are useful to the four wheels, chassis and camera.
  // Fixed-size caches also bound memory during long campus drives.
  const patches=new Array(256);
  function patchAt(x,z){
    const slot=(x&15)+16*(z&15);
    let patch=patches[slot];
    if(patch?.x===x && patch.z===z)return patch;
    const weights=[atBoundary(x,z),atBoundary(x+1,z),atBoundary(x,z+1),atBoundary(x+1,z+1)];
    const heights=[];
    if(weights.some(Boolean)){
      for(let dz=-1;dz<=2;dz++)for(let dx=-1;dx<=2;dx++)heights.push(groundAt(x+dx,z+dz));
    }
    patch={x,z,weights,heights};patches[slot]=patch;return patch;
  }
  return (x,z,level)=>{
    const i=Math.floor(x),j=Math.floor(z),{heights:h,weights:w}=patchAt(i,j);
    if(!h.length)return groundAt(x,z,level);
    const u=x-i,v=z-j;
    const weight=mix(mix(w[0],w[1],ease(u)),mix(w[2],w[3],ease(u)),ease(v));
    const round=cubic(cubic(h[0],h[1],h[2],h[3],u),cubic(h[4],h[5],h[6],h[7],u),
      cubic(h[8],h[9],h[10],h[11],u),cubic(h[12],h[13],h[14],h[15],u),v);
    return weight===1?round:mix(groundAt(x,z,level),round,weight);
  };
}
