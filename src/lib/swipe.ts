export function swipeStep(dx:number,dy:number,width:number,elapsed:number) {
  const distance=Math.abs(dx)
  if(width<=0 || distance<Math.abs(dy)*1.25)return 0
  const far=distance>=Math.min(110,Math.max(42,width*0.18))
  const flick=distance>=26 && distance/Math.max(1,elapsed)>=0.5
  return far||flick ? (dx<0?1:-1) : 0
}

export type Point = {x:number; y:number}
export type View = Point & {scale:number}

// Points are relative to the centre of the viewport.
export function zoomAt(view:View, from:Point, to:Point, requested:number, image:Point, frame:Point):View {
  const scale=Math.min(4,Math.max(1,requested))
  function position(axis:keyof Point){
    const limit=Math.max(0,(image[axis]*scale-frame[axis])/2)
    const offset=to[axis]-(from[axis]-view[axis])*scale/view.scale
    return limit===0?0:Math.min(limit,Math.max(-limit,offset))
  }
  return {x:position("x"),y:position("y"),scale}
}

export function dismissPull(distance:number,height:number,elapsed:number){
  return distance>=Math.min(150,height*.18) || (distance>55 && distance/Math.max(1,elapsed)>.6)
}
