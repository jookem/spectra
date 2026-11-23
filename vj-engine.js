(function(){
const VERT = `#version 300 es
in vec2 a;void main(){gl_Position=vec4(a,0.0,1.0);}`;

const POST = `#version 300 es
precision highp float;
out vec4 o;
uniform sampler2D uScene;
uniform vec2 uRes;
uniform float uTime,uFx,uLoud,uBeat,uBass;
// Defocus strength. Set by the host and only ever non-zero on the 2D families,
// so the 3D scenes — which already carry real depth — are untouched.
uniform float uBokeh;
// 1 when the scene texture's alpha carries a real circle-of-confusion per pixel
// (the 3D families write it during the march), 0 when there is no depth to read
// and focus has to be guessed from the frame center.
uniform float uDofDepth;
// Depth for the flat families, read off the finished frame: brightness is
// height. uDepth is the amount (0 = off), uDMode picks how it is shown
// (0 relief, 1 parallax bands, 2 terrain flyover, 3 Z: the field pulled out
// toward the viewer and back), uDTilt is the gyro plane tilt so the pad steers
// the light, the layers and the flight.
uniform float uDepth,uDMode;
// Where the viewer is, from AR head tracking: x right and y up (about -0.5..0.5
// at the edges of the camera's view), z how far they have leaned in (log of the
// face's size against where it started). uViewOn is 1 while a head is tracked.
// Z traces the field from an eye at that spot, so the screen is a window.
uniform vec3 uView; uniform float uViewOn;
// Z: phase of the wave that carries bands of the field toward the viewer,
// integrated on the host from Speed and the beat so it never jumps.
uniform float uZPh;
// Terrain flight distance, integrated on the host so it holds still with Auto
// off and never jumps when the speed changes.
uniform float uTerrZ;
// Distance blur on the terrain, 0..1 (driven by the DOF trim).
uniform float uTerrFog;
// What fills the low ground on the terrain, as bits: 1 water (see-through,
// shore foam, caustics), 2 low mist. 0 keeps the plain dark water plane.
uniform float uTerrLow;
// Water on the flat 2D scenes with Depth off: 1 fills the near-black empty
// space with water. uWaterHue turns the water's tint away from the scene's
// own color, in turns, so water and subject never share a hue.
uniform float uWater, uWaterHue, uWaterMono;
vec3 hueRot(vec3 c, float a){ const vec3 k=vec3(0.57735); float ca=cos(a); return c*ca+cross(k,c)*sin(a)+k*dot(k,c)*(1.0-ca); }
// The water's tint: the scene's hue turned round the wheel by the scheme.
// The tint is the whole frame's average, which for most scenes is a faint cast
// on gray, and the old version faded to a fixed cyan below 0.08 saturation
// AFTER the turn, so on those scenes every scheme gave the same cyan and the
// menu did nothing. The hue is taken at full strength first, however faint the
// cast, and the scheme turns that; only a truly neutral frame starts from cyan,
// and even that is still turned, so each scheme is a different color.
vec3 waterTint(vec3 tint){
  float mx=max(tint.r,max(tint.g,tint.b)), mn=min(tint.r,min(tint.g,tint.b)), sat=mx-mn;
  vec3 base=mix(vec3(0.3,0.68,1.0), (tint-mn)/max(sat,1e-4), smoothstep(0.004,0.03,sat));
  vec3 w=max(hueRot(base, uWaterHue*6.28318), vec3(0.0));
  w/=max(max(w.r,max(w.g,w.b)),0.02);
  // Monochromatic keeps the hue and goes deeper and richer instead.
  if(uWaterMono>0.5) w=pow(w, vec3(2.2));
  return w;
}
uniform vec2 uDTilt;
// Post denoise, 0..1, from the top half of the Smth trim. Clamps each pixel to
// the range of its 8 neighbors (kills single-pixel speckle and crawling
// sparkle) and then blends toward a luminance-weighted 3x3 average.
uniform float uDenoise;
// Bloom, 0..1, from the Lights trim. Reads coarse mips of the frame, which the
// host generates while it is on.
uniform float uBloom;
float h2(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453);}
float Lm(vec2 p){ return dot(texture(uScene,p).rgb, vec3(0.2126,0.7152,0.0722)); }
vec2 MR(vec2 p){ return 1.0-abs(1.0-mod(p,2.0)); }
// Terrain height: two-ring nine-tap blur (inner cross, wider diagonal ring) so
// filigree reads as rolling ground, not spikes or a plus-shaped stipple.
// Read from a coarse mip level (the host mipmaps the frame while terrain is
// on), so each tap is already the average of a 16x16 patch: band edges in the
// fractal become ramps instead of cliffs, for fewer taps than a wide blur.
float Lt(vec2 p){ return dot(textureLod(uScene,p,3.0).rgb, vec3(0.2126,0.7152,0.0722)); }
float Lf(vec2 p){ return dot(textureLod(uScene,p,1.5).rgb, vec3(0.2126,0.7152,0.0722)); }
float Lb(vec2 p){ return dot(textureLod(uScene,p,5.0).rgb, vec3(0.2126,0.7152,0.0722)); }
// Terrain height: a broad mip-5 base (rolling hills) carrying a little mip-3
// detail, soft-kneed so plateaus round over. Fractal filigree never reaches
// the ground as spikes.
float TH(vec2 xz){
  vec2 c=xz*0.9+0.5; const float r=0.03;
  float base=(Lb(MR(c))*2.0+Lb(MR(c+vec2(r,r)))+Lb(MR(c-vec2(r,r)))+Lb(MR(c+vec2(r,-r)))+Lb(MR(c+vec2(-r,r))))/6.0;
  // Detail follows complexity: where the fine and coarse reads disagree the
  // frame is busy (filaments, spirals), so finer levels are let through there
  // and those regions grow real ridges; flat regions stay rolling.
  float mid=Lt(MR(c)), fine=Lf(MR(c));
  float busy=smoothstep(0.02,0.14,abs(mid-base));
  float a=base+(mid-base)*mix(0.22,0.55,busy)+(fine-mid)*0.32*busy;
  a=clamp(a,0.0,1.0);
  return a*a*(3.0-2.0*a);
}
// Terrain relief: an object-fixed bump map (value noise), on the
// ground's lighting normal only, so it adds rock detail without making the
// height field (and the march) any more expensive. Octaves finer than a pixel
// fade out.
float bH(vec3 p){ p=fract(p*0.1031); p+=dot(p,p.zyx+31.32); return fract((p.x+p.y)*p.z); }
float bN(vec3 p){ vec3 i=floor(p),f=fract(p); f=f*f*(3.0-2.0*f);
  return mix(mix(mix(bH(i),bH(i+vec3(1,0,0)),f.x),mix(bH(i+vec3(0,1,0)),bH(i+vec3(1,1,0)),f.x),f.y),
             mix(mix(bH(i+vec3(0,0,1)),bH(i+vec3(1,0,1)),f.x),mix(bH(i+vec3(0,1,1)),bH(i+vec3(1,1,1)),f.x),f.y),f.z); }
float bF(vec3 q,float fp){ float v=0.0,a=0.5;
  for(int i=0;i<3;i++){ v+=a*bN(q)*(1.0-smoothstep(0.2,0.6,fp)); q=q*2.07+vec3(1.7,9.2,3.1); fp*=2.07; a*=0.5; }
  return v; }
vec4 bumpT(vec3 n,vec3 p,float wl,float px,float k){
  vec3 q=p/wl; float fp=px/wl; const float e=0.07;
  float h0=bF(q,fp);
  vec3 g=vec3(bF(q+vec3(e,0,0),fp),bF(q+vec3(0,e,0),fp),bF(q+vec3(0,0,e),fp))-h0;
  g/=e; g-=n*dot(g,n);
  return vec4(normalize(n-g*k),h0);
}
// Parallax height: continuous, from a mip-2/3 blend of the frame.
// Z height, -1 (back) .. 1 (out toward the viewer), from one coarse read of
// the frame. Dark space sits back; anything lit rides a wave over brightness
// and distance from the middle, so successive bands of the fractal rise and
// fall in turn, and the beat lifts the bright parts forward.
float ZH(vec2 p){
  vec2 m=MR(p);
  float l=mix(dot(textureLod(uScene,m,2.5).rgb,vec3(0.2126,0.7152,0.0722)),dot(textureLod(uScene,m,4.0).rgb,vec3(0.2126,0.7152,0.0722)),0.6);
  float on=smoothstep(0.02,0.2,l);
  float w=sin(6.2831853*(l*1.1-uZPh)+length(p-0.5)*4.0);
  return mix(-0.7, clamp(w*0.75+l*0.35+uBeat*0.3*l-0.1,-1.0,1.0), on);
}
float PH(vec2 p){ vec2 m=MR(p); float a=mix(dot(textureLod(uScene,m,2.0).rgb,vec3(0.2126,0.7152,0.0722)),dot(textureLod(uScene,m,3.5).rgb,vec3(0.2126,0.7152,0.0722)),0.5); return a*a*(3.0-2.0*a); }
void main(){
  vec2 uv=gl_FragCoord.xy/uRes;
  vec2 cc=uv-0.5;
  float ab=uFx*(0.004+uBeat*0.005)*length(cc)*2.0;
  float dA=clamp(uDepth,0.0,1.0);
  bool dOn=dA>0.004;
  vec2 suv=uv; float shade=1.0; bool terr=false; vec3 tcol=vec3(0.0);
  bool plx=false; vec3 pcol=vec3(0.0);
  if(dOn && uDMode>0.5 && uDMode<1.5){
    // Parallax occlusion over a continuous height: view ray stepped down
    // through the height volume, refined between the last two steps, so the
    // surface slides without bands or tears. Driven by tilt plus a slow sway.
    vec2 dir=(uDTilt*1.2+vec2(sin(uTime*0.21),cos(uTime*0.16))*0.55*(1.0-uViewOn*0.8)+uView.xy*2.4)*0.14*dA;
    const int NS=24; float stp=1.0/float(NS);
    float lay=1.0, hPrev=0.0, hCur=PH(uv), lPrev=1.0; vec2 p=uv;
    for(int i=0;i<NS;i++){ if(hCur>=lay) break; lPrev=lay; hPrev=hCur; lay-=stp; p=uv-dir*(1.0-lay); hCur=PH(p); }
    float aft=hCur-lay, bef=hPrev-lPrev, w=aft/(aft-bef+1e-5);
    p=mix(p, uv-dir*(1.0-lPrev), clamp(w,0.0,1.0));
    float h=PH(p);
    // Soft self-shadow toward a light that leans with the tilt.
    vec2 ldir=normalize(dir+vec2(0.6,0.8)*0.02)*0.05*dA; float sh=1.0;
    for(int k=1;k<=6;k++){ float fk=float(k)/6.0; sh=min(sh,1.0-clamp((PH(p+ldir*fk)-h-fk*0.12)*6.0,0.0,1.0)*(1.0-fk*0.5)); }
    // Multiplane: a deep plane, zoomed back and drifting slower, shows through
    // the lowest ground; low ground also goes darker and softer.
    vec2 fp=0.5+(p-0.5)*0.82+dir*0.35;
    vec3 back=textureLod(uScene,MR(fp),3.0).rgb*0.55;
    vec3 near=textureLod(uScene,MR(p),(1.0-h)*2.5*dA).rgb;
    float deep=smoothstep(0.32,0.05,h);
    pcol=mix(near,back,deep*0.75*dA);
    pcol*=mix(1.0,(0.45+0.75*h)*(0.55+0.45*sh),dA);
    plx=true;
  }
  bool zsp=false; vec3 zcol=vec3(0.0);
  if(dOn && uDMode>2.5){
    // Z: the field as a height map seen through the screen. Bands of the
    // fractal, picked by brightness, are carried toward the viewer and back by
    // a slow wave (the beat pushes them forward), and dark space sits behind.
    // Each pixel's ray leaves an eye in front of the screen, so a head-tracked
    // viewer who steps aside or up sees round the raised parts, as through a
    // window; without tracking the eye sways a little on its own.
    float ar=uRes.x/uRes.y; vec2 asp=vec2(ar,1.0);
    vec2 sw=vec2(sin(uTime*0.19),cos(uTime*0.14))*0.10*(1.0-uViewOn);
    vec3 E=vec3(uView.x*0.9*ar+sw.x+uDTilt.y*0.25, uView.y*0.8+sw.y+uDTilt.x*0.25, 1.7*exp(-clamp(uView.z,-0.7,0.7)*0.9));
    vec3 S=vec3((uv-0.5)*asp,0.0), rd=normalize(S-E);
    float H=0.03+0.17*dA;
    const int NZ=32;
    float t0=(H-E.z)/rd.z, t1=(-H-E.z)/rd.z, dt=(t1-t0)/float(NZ);
    float t=t0, tp=t0; bool hit=false;
    for(int i=0;i<=NZ;i++){
      vec3 p=E+rd*t;
      if(p.z<=ZH(p.xy/asp+0.5)*H){ hit=true; break; }
      tp=t; t+=dt;
    }
    if(!hit) t=t1;
    for(int k=0;k<5;k++){ float tm=0.5*(tp+t); vec3 p=E+rd*tm; if(p.z<=ZH(p.xy/asp+0.5)*H) t=tm; else tp=tm; }
    vec3 p=E+rd*t; vec2 tc=p.xy/asp+0.5;
    float h=ZH(tc);
    vec2 ex=vec2(3.0/uRes.y)/asp*2.0;
    float hx=(ZH(tc+vec2(ex.x,0.0))-ZH(tc-vec2(ex.x,0.0)))*H/(ex.x*2.0*ar);
    float hy=(ZH(tc+vec2(0.0,ex.y))-ZH(tc-vec2(0.0,ex.y)))*H/(ex.y*2.0);
    vec3 n=normalize(vec3(-hx,-hy,1.0));
    // Walls (where the field climbs steeply) would show the frame stretched
    // along the ray; they take a softer read and fall into shade instead.
    float wall=1.0-smoothstep(0.12,0.5,n.z);
    vec3 alb=mix(texture(uScene,MR(tc)).rgb, textureLod(uScene,MR(tc),3.0).rgb*0.6, wall);
    // Light from above and in front of the viewer, so what comes forward
    // catches it and what falls back goes into shade.
    vec3 ld=normalize(vec3(-0.35,0.55,0.75)+vec3(uView.xy,0.0)*0.6);
    float df=max(dot(n,ld),0.0);
    float sp=pow(max(dot(n,normalize(ld-rd)),0.0),36.0);
    float near=clamp(h*0.5+0.5,0.0,1.0);
    zcol=alb*(0.55+0.7*df)*mix(0.7,1.2,near)+sp*(0.2+uBeat*0.5)*near;
    zsp=true;
  }
  if(dOn && uDMode>1.5 && uDMode<2.5){
    // Terrain: the frame laid flat as a height field (mirror-tiled so it never
    // ends) and flown over. The scene keeps animating underneath.
    float ar=uRes.x/uRes.y; vec2 q=(uv-0.5)*vec2(ar,1.0);
    float pit=0.42+uDTilt.x*0.35-uView.y*0.6, yaw=uDTilt.y*0.7+uView.x*1.1;
    // Bank into the turn.
    float bk=-uDTilt.y*0.28; q=mat2(cos(bk),-sin(bk),sin(bk),cos(bk))*q;
    vec3 rd=normalize(vec3(q.x,q.y-pit,1.15));
    float cy=cos(yaw), sy=sin(yaw); rd.xz=mat2(cy,-sy,sy,cy)*rd.xz;
    float Hh=0.035+0.13*dA;
    // Altitude follows the ground ahead (same for every pixel, so it moves the
    // camera, not the picture).
    vec2 fw=vec2(sy,cy);
    float gA=max(max(TH(vec2(0.0,uTerrZ)),TH(vec2(0.0,uTerrZ)+fw*0.25)),TH(vec2(0.0,uTerrZ)+fw*0.5));
    vec3 ro=vec3(0.0,0.24+gA*Hh*1.1,uTerrZ);
    // Scene tint for sky, haze and the height ramp.
    vec3 avg=textureLod(uScene,vec2(0.5),9.0).rgb;
    vec3 tint=avg/max(max(avg.r,max(avg.g,avg.b)),0.02);
    float wl=Hh*0.16;
    vec3 voidc=vec3(0.004,0.005,0.008);
    float t=0.02, tp=t; bool hit=false; bool wat=false;
    float tw=rd.y<-1e-4 ? (ro.y-wl)/(-rd.y) : 1e4;
    for(int i=0;i<128;i++){
      vec3 p=ro+rd*t;
      float h=max(TH(p.xz)*Hh,wl);
      if(p.y<h){ hit=true; break; }
      tp=t; t+=max(0.0025+t*0.0015,(p.y-h)*0.42); if(t>9.0) break;
    }
    float dofk=clamp(uTerrFog,0.0,1.0);
    // Horizon haze, fading up into the void. The haze and the low mist take
    // their hue from the same color scheme as the water (waterTint), at the
    // scene's average brightness, so the three read as one designed palette.
    float hz=clamp(rd.y+0.08,0.0,1.0);
    vec3 fogc=waterTint(tint); float fogL=dot(avg,vec3(0.2126,0.7152,0.0722));
    vec3 sky=mix(fogc*(0.18+0.25*uLoud+fogL*0.6), voidc, smoothstep(0.0,0.35,hz));
    vec3 ld=normalize(vec3(0.55,0.42,0.35));
    if(hit){
      for(int k=0;k<6;k++){ float tm=0.5*(tp+t); vec3 p=ro+rd*tm; if(p.y<max(TH(p.xz)*Hh,wl)) t=tm; else tp=tm; }
      wat = t>=tw-0.002;
      vec3 p=ro+rd*t;
      vec3 c;
      bool wOn=mod(floor(uTerrLow+0.5),2.0)>0.5;
      if(wat && wOn){
        // Shallow water: two rolling ripple layers (taller on the bass), the
        // ground seen through it and darkening with depth, light caustics on
        // the bed and foam lines that run along the shore.
        // A broad swell under fine ripples; the ripples fade with distance so
        // far water stays a smooth sheen instead of averaging out to flat.
        vec2 rq=p.xz*9.0; float rt=uTime*1.2;
        vec2 sw=p.xz*2.6;
        vec2 wg=vec2(sin(rq.x+rt)+0.6*sin(rq.x*2.3-rq.y*1.7+rt*1.6), cos(rq.y*1.1+rt*0.9)+0.6*cos(rq.y*2.1+rq.x*1.3-rt*1.3));
        vec2 sg=vec2(sin(sw.x*0.8+sw.y*0.5+rt*0.6), cos(sw.y*0.9-sw.x*0.4+rt*0.5));
        float wa=(0.22+uBass*0.3)*mix(1.0,0.35,clamp(t/4.0,0.0,1.0));
        vec3 n=normalize(vec3(wg.x*wa+sg.x*0.12, 1.0, wg.y*wa+sg.y*0.12));
        vec3 wtn=waterTint(tint);
        float gH=TH(p.xz)*Hh;
        float dW=clamp((wl-gH)/max(wl,1e-4),0.0,1.0);
        vec3 bed=textureLod(uScene,MR((p.xz+n.xz*0.035*dW)*0.9+0.5),2.0).rgb;
        float cs=pow(abs(sin(rq.x*0.6+wg.y*0.8+rt)*sin(rq.y*0.6-wg.x*0.8-rt*0.7)),5.0);
        bed*=0.55+cs*1.2*(1.0-dW);
        vec3 deepc=wtn*0.07+avg*0.05;
        vec3 under=mix(bed*mix(vec3(0.8),wtn,0.45), deepc, smoothstep(0.0,0.9,dW));
        // What the water mirrors: a bright band at the horizon going dark
        // overhead, so every ripple that tips the reflection up or down shows
        // as a light or dark streak — that is what makes it read as water.
        vec3 rr=reflect(rd,n);
        float hzR=clamp(rr.y,0.0,1.0);
        vec3 rc=mix(wtn*(0.45+0.4*uLoud)+avg*0.5+vec3(0.03), voidc+wtn*0.04, smoothstep(0.0,0.28,hzR));
        float t2=0.01;
        for(int j=0;j<32;j++){ vec3 q2=p+rr*t2; float h2=TH(q2.xz)*Hh; if(q2.y<h2){ rc=textureLod(uScene,MR(q2.xz*0.9+0.5),3.0).rgb*0.8; break; } t2+=max(0.01,(q2.y-h2)*0.6); if(t2>3.0) break; }
        float fr=0.2+0.8*pow(1.0-max(-rd.y,0.0),4.0);
        c=mix(under, rc, clamp(fr,0.0,0.92));
        float shore=1.0-smoothstep(0.0,0.3,dW);
        float fl=smoothstep(0.6,0.95,0.5+0.5*sin(dW*34.0-uTime*2.2+wg.x*1.5));
        c+=(fl*0.7+0.3)*shore*shore*(0.3+0.4*uLoud)*(wtn*0.4+0.6);
        float gl=max(dot(reflect(-ld,n),-rd),0.0);
        c+=(pow(gl,40.0)*0.35+pow(gl,300.0)*1.6)*(0.6+uBeat*0.8)*(wtn*0.5+0.5);
      } else if(wat){
        // Water: rippled normal (bass-driven), reflected ray marched for the ridges.
        vec2 rq=p.xz*14.0; float rt=uTime*1.4;
        vec3 n=normalize(vec3(sin(rq.x+rt)*0.5+sin(rq.y*1.3-rt*0.8)*0.5, 9.0-uBass*5.0, cos(rq.y+rt*1.1)*0.5));
        vec3 rr=reflect(rd,n); float t2=0.01; vec3 rc=sky; 
        for(int j=0;j<32;j++){ vec3 q2=p+rr*t2; float h2=TH(q2.xz)*Hh; if(q2.y<h2){ rc=textureLod(uScene,MR(q2.xz*0.9+0.5),3.0).rgb*0.8; break; } t2+=max(0.01,(q2.y-h2)*0.6); if(t2>3.0) break; }
        float fr=0.25+0.75*pow(1.0-max(-rd.y,0.0),4.0);
        c=mix(avg*0.12+tint*0.02, rc, fr*0.85);
        c+=pow(max(dot(reflect(-ld,n),-rd),0.0),60.0)*(0.25+uBeat*0.5)*tint;
      } else {
        vec2 tc=MR(p.xz*0.9+0.5);
        // Normal step shrinks up close so the finer ridges are lit, not smeared.
        float ex=mix(0.008,0.03,clamp(t/3.0,0.0,1.0)), h0=TH(p.xz);
        float hx=(TH(p.xz+vec2(ex,0.0))-TH(p.xz-vec2(ex,0.0)))*Hh;
        float hz2=(TH(p.xz+vec2(0.0,ex))-TH(p.xz-vec2(0.0,ex)))*Hh;
        vec3 n=normalize(vec3(-hx,2.0*ex,-hz2));
        // Relief on the ground: strength follows the Depth trim, and the bump
        // pattern is fixed to the land so it scrolls with the flight.
        vec4 bt=bumpT(n,p,0.035,t*2.0/uRes.y,0.45*smoothstep(0.0,0.6,dA));
        n=bt.xyz;
        float lod=clamp((t-0.5)*dofk*2.4,0.0,7.0);
        vec3 alb=textureLod(uScene,tc,lod).rgb;
        // Height ramp: wet dark valleys, lit ridges, scene texture on top.
        float hN=clamp(h0,0.0,1.0);
        alb*=mix(vec3(0.35)+tint*0.15, vec3(1.15)+tint*0.1, smoothstep(0.15,0.8,hN));
        // Soft shadow from a low sun.
        float sh=1.0, st=0.02;
        for(int k=0;k<12;k++){ vec3 sp=p+n*0.002+ld*st; float d=sp.y-TH(sp.xz)*Hh; sh=min(sh,clamp(10.0*d/st,0.0,1.0)); if(sh<0.02) break; st+=max(0.015,d); if(st>1.2) break; }
        // Crease darkening: ground below its surroundings.
        float rim=(TH(p.xz+vec2(0.08,0.0))+TH(p.xz-vec2(0.08,0.0))+TH(p.xz+vec2(0.0,0.08))+TH(p.xz-vec2(0.0,0.08)))*0.25;
        float ao=clamp(1.0-(rim-h0)*3.0,0.35,1.0);
        ao*=mix(1.0,0.7+0.6*bt.w,0.5*smoothstep(0.0,0.6,dA));
        float df=max(dot(n,ld),0.0);
        c=alb*(0.18*ao+1.0*df*(0.25+0.75*sh))+avg*0.15*ao*(0.5+0.5*n.y);
        c+=pow(max(dot(reflect(-ld,n),-rd),0.0),12.0)*(0.06+uBeat*0.16)*sh;
      }
      float hN2=wat?0.0:clamp(TH(p.xz),0.0,1.0);
      float te=max(t-1.2,0.0)*(1.0+(1.0-hN2)*0.9);
      float fogH=1.0-exp(-pow(te/5.5,1.6));
      tcol=mix(c,sky,fogH);
    } else tcol=sky;
    if(uTerrLow>1.5){
      // Low mist: exponential height fog sitting on the water line, integrated
      // along the ray in closed form, so it costs no steps. It breathes with
      // a slow drift over the ground and lifts with the music.
      float T=hit?t:9.0, k=Hh*0.45;
      float y0=ro.y-wl, ry=rd.y;
      float od = abs(ry)>1e-4 ? exp(-y0/k)*(1.0-exp(-ry*T/k))*k/ry : exp(-y0/k)*T;
      vec2 mx=(ro.xz+rd.xz*min(T,3.0))*2.2;
      float br=0.65+0.35*sin(mx.x+uTime*0.35)*sin(mx.y*0.8-uTime*0.27);
      float fa=1.0-exp(-max(od,0.0)*(0.8+uLoud*0.8)*br);
      vec3 mc=fogc*(0.12+0.18*uLoud+fogL*0.55)+vec3(0.015);
      tcol=mix(tcol, mc, clamp(fa,0.0,0.5));
    }
    terr=true;
  }
  vec3 col;
  col.r=texture(uScene,suv+cc*ab).r;
  col.g=texture(uScene,suv).g;
  col.b=texture(uScene,suv-cc*ab).b;
  if(uDenoise>0.001){
    vec2 px=1.0/uRes; vec3 mn=vec3(1e9), mx=vec3(-1e9), acc=vec3(0.0); float wsum=0.0;
    float lc=dot(col,vec3(0.2126,0.7152,0.0722));
    for(int j=-1;j<=1;j++) for(int i=-1;i<=1;i++){
      if(i==0 && j==0) continue;
      vec3 s=texture(uScene,suv+vec2(i,j)*px*(1.0+uDenoise)).rgb;
      mn=min(mn,s); mx=max(mx,s);
      float w=exp(-abs(dot(s,vec3(0.2126,0.7152,0.0722))-lc)*mix(14.0,4.0,uDenoise));
      acc+=s*w; wsum+=w;
    }
    vec3 cl=clamp(col,mn,mx);
    col=mix(col,cl,clamp(uDenoise*3.0,0.0,1.0));
    col=mix(col,(col+acc)/(1.0+wsum),uDenoise*0.75);
  }
  col*=shade;
  if(!dOn && uWater>0.5){
    // Flat water for the empty space of a 2D scene: only the near-black reads
    // as water, and it moves — two ripple layers, light from the bright parts
    // nearby bleeding into it through the ripples, caustics and glints, all in
    // the water's own hue so it never blends into the subject.
    float l=dot(col,vec3(0.2126,0.7152,0.0722));
    float m=1.0-smoothstep(0.008,0.05,l);
    if(m>0.001){
      vec2 p=uv*vec2(uRes.x/uRes.y,1.0); float rt=uTime;
      vec2 w=vec2(sin(p.x*18.0+rt*1.3)+0.6*sin(p.x*41.0-p.y*23.0+rt*2.1), cos(p.y*16.0+rt*1.1)+0.6*cos(p.y*37.0+p.x*19.0-rt*1.7));
      vec2 off=w*(0.004+uBass*0.006);
      vec3 avg=textureLod(uScene,vec2(0.5),9.0).rgb;
      vec3 wtn=waterTint(avg/max(max(avg.r,max(avg.g,avg.b)),0.02));
      vec3 near=textureLod(uScene,uv+off*3.0,4.0).rgb*1.5+textureLod(uScene,uv+off*6.0,6.0).rgb*1.1;
      float nl=dot(near,vec3(0.2126,0.7152,0.0722));
      float cs=pow(abs(sin(p.x*9.0+w.y*1.2+rt*0.8)*sin(p.y*9.0-w.x*1.2-rt*0.6)),6.0);
      float gl=smoothstep(0.9,1.0,0.5+0.25*(w.x+w.y));
      vec3 wat=wtn*(0.03+0.025*uLoud) + wtn*nl*0.7 + near*0.12 + wtn*cs*(0.08+0.12*uLoud) + mix(vec3(1.0),wtn,0.4)*gl*(0.12+uBeat*0.25);
      col=mix(col, wat, m);
    }
  }
  if(dOn && uDMode<0.5){
    // Relief: the brightness field read as a surface and lit by a light that
    // circles the frame, pushed round by the bass and steered by the tilt.
    vec2 px=1.5/uRes, px3=px*3.0;
    float hx=Lm(uv+vec2(px.x,0.0))-Lm(uv-vec2(px.x,0.0))+0.5*(Lm(uv+vec2(px3.x,0.0))-Lm(uv-vec2(px3.x,0.0)));
    float hy=Lm(uv+vec2(0.0,px.y))-Lm(uv-vec2(0.0,px.y))+0.5*(Lm(uv+vec2(0.0,px3.y))-Lm(uv-vec2(0.0,px3.y)));
    vec3 n=normalize(vec3(-hx,-hy,0.12/(0.15+dA*1.6)));
    float la=uTime*0.35+uBass*1.5;
    vec3 ld=normalize(vec3(cos(la)*0.8+uDTilt.y,sin(la)*0.8+uDTilt.x,0.6));
    float df=max(dot(n,ld),0.0);
    float sp=pow(max(dot(n,normalize(ld+vec3(0.0,0.0,1.0))),0.0),40.0);
    col=mix(col,col*(0.25+1.05*df)+sp*(0.3+uBeat*0.6),dA);
  }
  if(terr) col=mix(col,tcol,smoothstep(0.0,0.12,dA));
  if(plx) col=mix(col,pcol,smoothstep(0.0,0.12,dA));
  if(zsp) col=mix(col,zcol,smoothstep(0.0,0.12,dA));
  // Shallow focal plane. A macro lens on something this small holds only a
  // narrow band sharp, and that limit is most of why a fractal photograph reads
  // as an object in space rather than a plot.
  if(uBokeh>0.004 && !terr && uDofDepth>0.5){
    // Lens defocus on the 3D families. Alpha holds depth as e = d/(d+dist)
    // (see render3). Focus is pulled to the nearest surface around the middle
    // of the frame: thirteen taps on two rings, so a hole at dead center (a
    // tunnel, a gap between lobes) doesn't throw focus to the far wall behind
    // the subject. Each pixel's circle of confusion is then a thin lens's,
    // 1 - focus/depth: signed, negative in front of the focal plane and
    // positive behind, growing without limit toward the eye and toward the
    // aperture's full size at infinity.
    float rc=1e9;
    for(int i=0;i<13;i++){
      float a=float(i)*1.0471976+(i>6?0.5235988:0.0);
      vec2 o=i==0?vec2(0.0):vec2(cos(a),sin(a))*vec2(uRes.y/uRes.x,1.0)*(i>6?0.22:0.07);
      float e=texture(uScene,vec2(0.5)+o).a;
      if(e<0.985) rc=min(rc,e/max(1.0-e,1e-3));
    }
    if(rc>1e8) rc=1.0;
    float maxpx=uRes.y*0.03*uBokeh;
    vec4 c0=texture(uScene,uv);
    float cs=clamp(1.0-rc*(1.0-c0.a)/max(c0.a,1e-3),-1.0,1.0)*maxpx, ca=abs(cs);
    // Scatter-as-gather on a golden-angle spiral whose step widens with the
    // radius, about 48 taps out to the largest circle. A sample lands on this
    // pixel when its OWN circle reaches this far, so a blurred foreground spills
    // across the sharp subject behind it, the way a real lens does. A sample
    // behind this pixel may spread over it no further than this pixel's own
    // blur, which keeps a defocused background from bleeding onto a sharp edge.
    // The spiral starts at a per-pixel angle so its pattern dissolves into
    // grain instead of showing as ghost copies.
    vec3 acc=col; float tot=1.0;
    float k=max(maxpx*maxpx/96.0,0.35);
    float r=sqrt(k), ang=fract(52.9829189*fract(dot(gl_FragCoord.xy,vec2(0.06711056,0.00583715))))*6.2831853;
    vec2 px=1.0/uRes;
    for(int i=0;i<64;i++){
      if(r>maxpx) break;
      vec4 sp=texture(uScene,uv+vec2(cos(ang),sin(ang))*r*px);
      float ss=clamp(1.0-rc*(1.0-sp.a)/max(sp.a,1e-3),-1.0,1.0)*maxpx, sa=abs(ss);
      if(ss>cs) sa=min(sa,ca*2.0);
      float m=smoothstep(r-0.5,r+0.5,sa);
      acc+=mix(acc/tot,sp.rgb,m); tot+=1.0;
      ang+=2.39996323; r+=k/r;
    }
    col=acc/tot;
  } else if(uBokeh>0.004 && !terr){
    // No depth (the 2D scenes): focus falls off from frame center, which is
    // where those scenes keep their subject.
    float coc=uBokeh*smoothstep(0.12,0.62,length(cc))*(1.0+uBass*0.5);
    if(coc>0.001){
      // Six taps on the golden-angle spiral, each weighted by its own
      // brightness so a small highlight dominates its circle instead of being
      // diluted into gray.
      // The spiral turns per pixel: with one fixed spiral every pixel took the
      // same six offsets, which printed sharp detail as six faint offset
      // copies (ghost doubles at the edges) instead of blurring it.
      vec3 acc=col; float wsum=1.0, jr=h2(gl_FragCoord.xy)*6.2831853;
      for(int i=0;i<6;i++){
        float fi2=float(i)+0.5;
        float ang=fi2*2.39996323+jr;
        float rad=sqrt(fi2/6.0)*coc*0.035;
        vec4 s=texture(uScene,uv+vec2(cos(ang),sin(ang))*rad*vec2(1.0,uRes.x/uRes.y));
        float lum=dot(s.rgb,vec3(0.2126,0.7152,0.0722));
        float w=1.0+lum*lum*7.0;
        acc+=s.rgb*w; wsum+=w;
      }
      col=mix(col,acc/wsum,clamp(coc,0.0,1.0));
    }
  }
  // Bloom: whatever is near white spills light into its surroundings, a tight
  // halo from a fine mip and a wide one from coarse mips. The coarse levels are
  // sampled four times on a small cross so their texels don't show as blocks.
  if(uBloom>0.001){
    vec2 bp=vec2(1.0,uRes.x/uRes.y)*0.012;
    vec3 b=max(textureLod(uScene,uv,2.0).rgb-0.55,0.0)*0.8;
    for(int i=0;i<4;i++){
      vec2 o=vec2(i==0?1.0:(i==1?-1.0:0.0), i==2?1.0:(i==3?-1.0:0.0))*bp;
      b+=max(textureLod(uScene,uv+o,3.5).rgb-0.42,0.0)*0.28;
      b+=max(textureLod(uScene,uv+o*2.5,5.0).rgb-0.3,0.0)*0.32;
    }
    col+=b*uBloom*(0.8+uLoud*0.6);
  }
  if(uFx>0.01){
    vec3 bl=vec3(0.0);
    float r=(2.0+uBass*4.0);
    for(int i=0;i<8;i++){
      float a=float(i)*0.7854;
      bl+=texture(uScene,uv+vec2(cos(a),sin(a))*r*2.2/uRes).rgb;
    }
    bl*=0.125;
    col+=max(bl-0.5,0.0)*uFx*(0.9+uLoud*1.1);
    col*=1.0-uFx*0.10*(0.5+0.5*sin(gl_FragCoord.y*3.14159));
    col+=(h2(gl_FragCoord.xy+fract(uTime))-0.5)*0.045*uFx;
  }
  o=vec4(col,1.0);
}`;

const PAL_NAMES = ['Triad','Ember','Infra','Mono','Riso','Neon','Ramp','Bloom','Payne','Verdigris','Nocturne','Sienna','Kanagawa','Valley','Meadow','Plume'];

const FRAG = `#version 300 es
precision highp float;
out vec4 fragColor;
uniform vec2 uRes;
uniform float uTime,uBass,uMid,uHigh,uLoud,uBeat,uJump,uHue,uMorph,uDetail,uZoom,uReact,uSpeed;
// Auto-centring offset, in screen widths of the CURRENT frame. The app measures
// where the fractal's mass actually sits and feeds the error back here; the
// shader applies it along the camera's own right/up axes, which is the one place
// those axes exist exactly.
uniform vec2 uCtr3;
uniform int uMode;
uniform sampler2D uTex;
uniform sampler2D uPrev;
uniform float uVidMix,uHasTex,uVidFlip,uVidFlipV,uFeed,uDrift,uCamYaw,uCamPitch,uCamAuto,uCamRoll;
// Ambient rotation multiplier: -1 counter-clockwise, 0 frozen, +1 clockwise.
// Every self-driven spin in the file routes through it so one control stops them all.
uniform float uSpin;
// Noise-reduction master (Smth). Widens sub-pixel filters and relaxes the
// raymarch hit test; 0 = the old razor-thin, fizzy behavior.
uniform float uSmooth;
uniform vec2 uPan;
// Gyro plane tilt for the flat families (x = pitch, y = roll, radians). The
// 2D field is laid on a plane and seen through a pinhole, so tipping the pad
// tips the plane in perspective rather than just sliding the picture.
uniform vec2 uPlane;
// Endless-zoom master. 1 = the zoom slider is the phase of the scale-matched
// layer loop rather than an absolute depth (V on the host). 0 = the old
// absolute slider.
uniform float uZLoop;
// Crossfade endless zoom for 2D scenes with no exact self-similar anchor:
// x on, y loop phase (0..1), z octaves per loop. Two copies of the scene a
// loop apart are drawn and weighted sin^2 / cos^2 of the phase, so each copy
// wraps while its weight is zero and the zoom never stops or cuts.
uniform vec3 uZX;
// Deep zoom (Mandelbrot, host deep-zoom.js): perturbation against a reference
// orbit in uOrb, offsets in float32, center held in BigInt on the host.
uniform float uDeep,uDeepPix,uDeepBase,uDeepShade;
uniform int uDeepMax,uRefLen;
uniform vec2 uDeepOff,uDeepRot;
uniform sampler2D uOrb;
// Camera views on the 3D families (host cam-fly.js). uCamMode 0 orbit, 1 fly,
// 2 surface; the eye and basis come from the host. uRep repeats space with that
// period (0 off). uCamProbe draws the steering probe instead of the frame.
uniform float uCamMode,uCamScale,uRep,uCamProbe;
// Eye clearance push, solved once per frame. It depends only on the camera,
// never on the pixel, but was seven estimator calls in EVERY pixel. The host
// draws one pixel with uClrPass 1, which writes the push's float bits into a
// 1x1 RGBA8 texture, and the frame then reads it with uClrOn 1. Any other draw
// of the program leaves uClrOn at 0 and solves it inline as before.
uniform float uClrPass,uClrOn;
// 1 when uClrTex holds the previous frame's push (the clearance pass smooths
// toward the new value from it), 0 on the first frame of a scene.
uniform float uClrPrev;
uniform sampler2D uClrTex;
// Repeat variation: x = smallest copy (fraction of full size), y = turn amount,
// z = per-copy parameter spread, w = off-center drift of the smaller copies.
uniform vec4 uRepV;
// 3D look: x = fog depth (1 = as designed), y = glow amount (1 = as designed).
uniform vec2 uLook;
uniform vec3 uCamPos,uCamF,uCamR,uCamU,uCamTap;
// Tap target highlight (host cam-fly.js applyTgt). uTgt.w 0 = off.
uniform vec4 uTgt; uniform vec3 uTgtK,uTgtC;
// 1 on the fractal copy that holds the target point (same cell math as map()).
// Without repeats it is the form within the picked radius around the point.
float tgtSel(bool hit,vec3 p,float Rg){ if(!hit) return 0.0; if(uRep<=0.0) return 1.0-smoothstep(Rg*0.85,Rg,length(p-uTgt.xyz));
  vec3 a=floor(p/uRep+0.5), b=floor(uTgt.xyz/uRep+0.5); return all(equal(a,b))?1.0:0.0; }
// Fog / reach length for the inside views (host-smoothed open space).
uniform float uCamFog;
// Shield: radius of a bubble round the flying camera (0 = off). Geometry inside
// it is carved away on screen only — the camera's probe still sees the real
// surface — so a brush with a wall mid-flight opens a hole instead of filling
// the frame. The host raises it while the camera travels and lets it fade after.
uniform float uShield;
// Cave (View Inside, toggled): the distance field is flipped so the fractal's
// solid is open space and the air around it is rock. The value is the wall's
// skin thickness (0 off). Inside a solid most estimators are unsigned (they
// read about 0, not minus the depth), so the flipped field there is only a
// floor: the marches below step at least a fixed share of the corridor scale
// through it and find walls by the sign change, not by the field shrinking.
uniform float uCave;
// Invert (toggled): geometric inversion of the space the fractal is drawn in.
// xyz is the 3D inversion center, w its radius squared; w 0 is off. 2D reads w
// only, as the radius squared about the middle of the frame. A sphere of
// radius a about the origin, inverted about a center 2a out with R^2 = 3a^2,
// lands back on itself, so the inverted 3D fractal keeps the scene's framing.
uniform vec4 uInv;
// Camera views, Cave and Invert are compiled in only while the host has them on
// (setFlag: CAMV, CAVE, INV), like the second video look. Each is a branch in
// map() or the primary march, and every map() call site is a full inlined copy
// under FXC: together they made every 3D program about a third slower to build,
// though plain Orbit with neither toggle uses none of it.
#ifdef CAMV
#define FC_ON (uCamMode>0.5)
#else
#define FC_ON false
#endif
#ifdef CAVE
#define CAVE_ON (uCave>0.0)
#else
#define CAVE_ON false
#endif
#ifdef INV
#define INV_ON (uInv.w>0.0)
#else
#define INV_ON false
#endif
vec4 gProbe=vec4(0.0);
// Probe pixel 25: the target color, so the host's marker ring matches it.
vec4 gProbeC=vec4(0.0);
// The endless-zoom triple, solved on the HOST and passed in rather than derived
// per family in here. Every family that loops needs the same three numbers — a
// point the set is linearly self-similar about, the log2 of the multiplier
// there, and its argument — and computing them in the shader meant a branch
// chain per family in the largest program in the set. As uniforms there is one
// code path, and adding a family costs no shader text at all.
//   uZAnc  anchor, in the same plane the family's p lives in
//   uZRat  octaves per sweep = log2|lambda|, times an integer (see the host)
//   uZRot  radians per sweep = arg(lambda), times the same integer
uniform vec2 uZAnc;
uniform float uZRat;
uniform float uZRot;
// Depth the sweep STARTS at, in octaves. Was a hard 9.0 everywhere, which is
// the right opening magnification for a cascade point but far too deep for a
// dendritic Julia: the branch network there is a few filaments wide at 2^-9
// and the rest of the frame is empty exterior. The sweep still spans exactly
// uZRat octaves whatever this is, so moving the start does not touch the wrap.
uniform float uZBase;
// Whole-figure frame of a field scene, from the host: xy the figure's center,
// z the octave the bounded slider opens at (0 = the scene keeps its own
// framing). Zoom 0 shows the whole figure; turning it up glides the frame
// onto the detail center (uCtr) and down to the same deepest octave as before.
uniform vec3 uFHome;
// True endless zoom (field-loops.js). uZoom is the slider (6.4 octaves a unit,
// floored at 0 = the whole figure). The frame descends from uFHome straight onto
// the anchor uZAnc, which stays put on screen, and from uZBase down runs the
// anchor's similarity as a loop: every uZRat octaves the frame has turned by
// uZRot and is the same picture again. gZOff is the escape count the descent
// added inside the loop (uZCnt per octave), taken back off in the shading so the
// colors repeat too; gZS is the frame's scale against the loop top, for the relief.
uniform float uZCnt;
uniform vec4 uZAux;
float gZOff=0.0, gZS=1.0;
float fhEx(float zt, float e0){ return uFHome.z>0.0 ? uFHome.z+zt*(e0+6.4-uFHome.z) : e0+zt*6.4; }
// No auto pan: the frame zooms about c wherever c sits in the home frame, so
// the detail center holds still on screen while the view closes in on it.
vec2 fhCtr(vec2 c, float ex){ return uFHome.z>0.0 ? c+(uFHome.xy-c)*exp2(-(ex-uFHome.z)) : c; }
// Translucency on the raymarched families. Detail was the slider here and it
// barely moved the picture: on a distance-estimated surface the iteration count
// stops changing the silhouette after about eight, and the march step count
// only cleans up an edge. So Detail's geometry role is pinned to a fixed value
// for these scenes on the host, and the slider drives this instead — a real
// optical property with a visible range from opaque stone to lit wax.
uniform float uIOR;
// Iteration scale across a sweep, evaluated on the host because it depends only
// on the phase. A LINEARIZABLE anchor -- every repelling cycle, so Julia, Sine
// Lambda, the Misiurewicz points -- adds a fixed handful of iterations per
// period, so its budget is flat and this stays 1. A period-doubling cascade
// anchor does not: the structure's period doubles every sweep, so resolving the
// same picture costs twice as many iterations at the bottom of the sweep as at
// the top. Held flat, the deep end starves and its interior blooms a few per
// cent wider, which is what the wrap was showing as a small change of size.
// Ramped by the family's own factor it reads the same at both ends, and since
// the ramp ends at 1.0 the peak is still the plain clamped budget.
uniform float uZIter;
// Probe channel. When set, every fragment traces the CENTER ray instead of its
// own and the shader writes out the world position that ray landed on, packed
// into bytes, so the host can read back the point the viewer is looking AT and
// orbit that instead of the world origin.
uniform float uDepthOut;
// 1 only while drawing a 3D scene INTO the offscreen target that the post pass
// will read. The circle of confusion is written to alpha, and alpha is not a
// free channel on the direct-to-backbuffer path: the context has an alpha
// channel and the compositor honors it, so a frame that ends up on screen with
// alpha 0 is an invisible frame. Flagged by the host for exactly the one draw
// that consumes it, the same way uDepthOut flags the probe pass.
uniform float uCoCOut;
vec3 gPiv=vec3(0.0); float gHit=0.0;
// Background key for the Void video mode: 1 where the ray found no surface,
// soft across the silhouette coverage band. -1 = no geometry info (2D, canvas).
float gVoidK=-1.0;
// Circle of confusion for this pixel, 0..1, published by render3 and written to
// the frame's alpha so the post pass can gather a real defocus.
float gCoC=0.0;
uniform float uTravel;
// Strobe gain, 0..1, ramped host-side. The frame pulse rides on it so the beat
// zoom is part of the strobe rather than a permanent property of the scene.
uniform float uStrobe;
uniform float uCA,uCB,uCC,uIter,uXfade;
uniform float uXfMode;
uniform vec2 uCtr;
// Where the anchor sits on screen (uv units): the golden spiral's eye on the Fields.
uniform vec2 uFocus;
uniform vec3 uOrbit;
uniform int uPalSel;
uniform float uSat,uGam,uSpan,uWarm;
// How strongly the interior is engraved. The attracting region has no escape
// count to color it, so it plots as one dead shape; this is the amount of
// pattern laid into it instead.
uniform float uFill;
// Exterior structure on the escape-time families. 0 off, 1 field grid (external
// rays + flowing equipotential shells), 2 orbit traces, 3 both.
uniform float uField;
// Tiles on the open field (1 on): see esc_shade.
uniform float uTile;
// Line view on the 2D escape-time sets: 0 off, else the outline is drawn as one
// glowing line this many render pixels out from the set (distance estimate
// iso-contour). Small = hugs every filament, large = one smooth single line.
uniform float uLine;
// 2D look on the escape-time families: 0 Relief (lit, hazed field), 1 Jewel —
// each interior component colored by the period of its attracting cycle, a black
// open field with a glowing halo at the boundary, and harder stripes. 2 Glow —
// the field as a dark-to-bright gradient in the accent with feathered stalk
// lines (Pickover's cross trap) and a white-hot edge. 3 Lace — a ring trap drawn
// as nested outlines over complement fills with dark holes. See lookEsc.
uniform float uJewel;
bool isJewel(){ return abs(uJewel-1.0)<0.5; }
float gPx=1e-3;   // world size of one render pixel, set by each escape path
// Set by the escape loops for the shading functions, so neither signature grows:
// gPer is the period of the attracting cycle an interior orbit settled on (0 if
// none was found inside the budget), gStL the final stripe sample, which the
// stripe average needs to interpolate between its last two partial sums.
float gPer=0.0, gStL=0.5;
// Period detection, Brent style: a reference point is re-taken at every power
// of two, and the first return to it gives the cycle length. One compare and a
// subtract per iteration, no transcendentals; the deep-zoom loop skips it.
void perStep(vec2 z, float k, inout vec2 zr, inout float kr, inout float kn){
  vec2 dd=z-zr;
  if(gPer<0.5 && dot(dd,dd)<1e-8*max(1.0,dot(z,z))) gPer=k-kr;
  if(k>=kn){ zr=z; kr=k; kn*=2.0; }
}
// Aperture, 0..1. Zero is the pinhole camera every scene used to be.
uniform float uDOF;
// Rim light on the 3D families, 0..1, from the Depth trim (which shapes the 2D
// scenes). It replaced a bump map there that the fractals' own detail drowned.
uniform float uRim;
// Lights on the 3D families, 0..1, from the Lights dial: lights set into the
// fractal's surfaces, one per recursion level (see render3).
uniform float uLights;
// Phase of the Lights front through the recursion levels, 0..1 per cycle,
// integrated on the host from Flow (parameter 12 on the 3D scenes).
uniform float uLvPh;
// Scene text. The message is baked to a signed distance field on the CPU (R =
// distance, G = letter index) so the shader can treat it as real geometry
// instead of a sprite: extruded in 3D it unions into the raymarch and occludes
// properly, and in 2D its gradient is what bends the pattern around the type.
uniform sampler2D uTxt;
uniform float uTxtOn,uTxtDepth,uTxtScale,uTxtY,uTxtHue,uTxtWeight,uTxtWarp,uTxtInk,uTxtLit,uTxtJit,uTxtAsp;
// Text placement. The message is translated in text space and turned about its
// own center, so the transform is the same one at every sampling site — the 3D
// SDF, the ghost plane, the per-letter lookup and the 2D field all apply
// translate-then-rotate and therefore agree on where a given letter is.
uniform float uTxtX,uTxtRot,uTxtZ,uTxtRx,uTxtRy;
// Harmony inputs. uChroma is the 12-bin pitch class profile (which notes are
// sounding, octave-folded); uTonal is that profile projected onto the circle of
// fifths, so its angle is the key center and its length is tonal clarity.
uniform float uChroma[12];
uniform float uNote,uNoteConf,uChordChg;
// Bar-relative beat position: 0..4 counting up, fractional part is the phase
// within the current beat. Tempo-locked structure (swells, shocks, camera
// drift) reads this instead of the uBeat transient, which only says "now".
uniform float uBeatPh;
uniform vec2 uTonal;
// Iteration budget. Iter is the coarse control; Detail is a second multiplier
// on top, so the Detail slider changes actual fractal depth everywhere rather
// than only shading sharpness. Both feed every DE loop and escape loop.
float fi(){return mix(0.10,2.1,uIter)*mix(0.45,2.0,uDetail);}
// The 2D escape-time loops take their budget from Iterations alone. Detail on
// those scenes is the outline weight (see esc_shade): as a second iteration
// multiplier it hit the 400 cap a third of the way up and did nothing after.
// 1.3 is the old multiplier at Detail 0.55; the presets' Iterations values were
// rescaled so each scene keeps the budget it had.
float fiE(){return mix(0.10,2.1,uIter)*1.3;}
vec2 cmul(vec2 a,vec2 b){return vec2(a.x*b.x-a.y*b.y,a.x*b.y+a.y*b.x);}
vec2 cdiv(vec2 a,vec2 b){float d=dot(b,b);return vec2(a.x*b.x+a.y*b.y,a.y*b.x-a.x*b.y)/max(d,1e-12);}
vec2 cpow_d(vec2 z,float e){float r=pow(max(length(z),1e-9),e),a=atan(z.y,z.x)*e;return r*vec2(cos(a),sin(a));}
uniform int uVidMode;
uniform int uVidMode2;   // second stacked look, as id+1; 0 is none
// 1 = draw no scene, only the video effect over black (vector-only views).
uniform float uSceneOff;
uniform sampler2D uSpec;
float specAt(float x){ return texture(uSpec, vec2(clamp(x,0.0,1.0),0.25)).r; }
// The video block is appended after the geometry blocks, but surface projection
// has to sample the frame from inside the raymarch shading — hence prototypes.
vec3 sampleVid(vec2 t);
vec3 surfVid(vec3 p, vec3 n);
// Surface and Emit project onto the 3D surface while it is shaded, so only
// one of them can run; the first look wins when both slots ask for one.
int vidSurfMode(){ if(uVidMode==11 || uVidMode==12) return uVidMode; if(uVidMode2==12 || uVidMode2==13) return uVidMode2-1; return -1; }
bool vidSurfOn(){ return uHasTex>0.5 && uVidMix>0.001 && vidSurfMode()>=0; }
vec2 wvLR(float x){ return texture(uSpec, vec2(clamp(x,0.0,1.0),0.75)).rg*2.0-1.0; }
float wvL(float x){ return wvLR(x).x; }

mat2 rot(float a){float c=cos(a),s=sin(a);return mat2(c,-s,s,c);}
float zlFrame(out float rt, out vec2 ctr){
  float o=max(uZoom,0.0)*6.4;
  float D=max(uZBase-uFHome.z,0.0);
  float ol= o<D ? o : D+mod(o-D,uZRat);
  rt=-ol/uZRat*uZRot;
  // No auto pan: the anchor stays where it sits in the home frame and the
  // descent zooms straight in on it. The offset scales and turns with the
  // sweep, so the frame is a pure similarity about the anchor and the wrap
  // stays exact.
  ctr=uZAnc+((uFHome.xy-uZAnc)*rot(rt))*exp2(-ol);
  // Counted from the top of the loop: only the loop has to repeat, and an
  // offset from home would push the fast-escaping exterior below zero.
  float lo=max(ol-D,0.0);
  gZS=exp2(-lo);
  gZOff=lo*uZCnt;
  return uFHome.z+ol;
}

// Repeat on the 2D families: the frame tiled into an even wall of whole copies.
// uRep is the cell height in screen units (2/n for n rows, 0 off), uRepV.w the
// drift. Each cell has the frame's own shape and shows the entire frame scaled
// down, and n rows by n columns fill the screen exactly, so no copy is cut at
// the screen edge (an even count shifts the grid half a cell so a seam, not a
// copy, sits at the center). Alternate cells are mirrored, so neighbors meet
// edge to edge as one seamless pattern. No per-copy border, turn or variety:
// those broke the illusion of a tiled wall.
float gRepH=0.0, gRepB=1.0;
// Invert: the plane turned inside out about the middle of the frame. Infinity
// sits at the center, the set's outside wraps it as a ring and its inside fills
// the edges. Applied before zoom, so the endless zoom still runs inward.
vec2 inv2(vec2 uv){
  if(!INV_ON) return uv;
  return uv*(uInv.w/max(dot(uv,uv),1e-6));
}
vec2 rep2(vec2 uv){
  gRepH=0.0; gRepB=1.0;
  if(uRep<=0.0) return uv;
  float asp=uRes.x/max(uRes.y,1.0), n=floor(2.0/uRep+0.5);
  vec2 cell=vec2(uRep*asp,uRep);
  vec2 q=uv+(mod(n,2.0)<0.5 ? cell*0.5 : vec2(0.0))+vec2(1.0,0.618)*uTime*0.04*uRepV.w;
  vec2 id=floor(q/cell+0.5), lp=q-id*cell;
  if(mod(id.x,2.0)>0.5) lp.x=-lp.x;
  if(mod(id.y,2.0)>0.5) lp.y=-lp.y;
  return lp/(uRep*0.5);
}
// Rotate a color's hue about the gray axis by a radians.
vec3 hueRot(vec3 c,float a){
  float co=cos(a), si=sin(a), k=(1.0-co)/3.0, q=0.57735027*si;
  vec3 m=vec3(co+k, k-q, k+q);
  return max(vec3(dot(c,m.xyz), dot(c,m.zxy), dot(c,m.yzx)), 0.0);
}
// Principal complex square root. Only the endless zoom needs it, to solve for
// the repelling fixed point a Julia set is self-similar about.
vec2 csqrt(vec2 w){
  float r=length(w);
  return vec2(sqrt(max(r+w.x,0.0)*0.5), sign(w.y+1e-9)*sqrt(max(r-w.x,0.0)*0.5));
}
// Multi-stop gradient ramp. Unlike the cosine palettes, which sweep hue at a
// constant rate, a stop list can hold a color across several shells and then
// turn hard — that uneven pacing is what makes deep zooms read as gold cores
// cooling out through plum into teal, instead of an even rainbow.
vec3 ramp(float x, vec3 a, vec3 b, vec3 c, vec3 d, vec3 e, vec3 f){
  x=fract(x)*6.0;
  float i=floor(x), u=smoothstep(0.0,1.0,fract(x));
  if(i<1.0) return mix(a,b,u);
  if(i<2.0) return mix(b,c,u);
  if(i<3.0) return mix(c,d,u);
  if(i<4.0) return mix(d,e,u);
  if(i<5.0) return mix(e,f,u);
  return mix(f,a,u);
}
vec3 rampM(float x, vec3 a, vec3 b, vec3 c, vec3 d, vec3 e){
  float t=abs(fract(x*0.5)*2.0-1.0)*4.0;
  float i=floor(t), u=smoothstep(0.0,1.0,fract(t));
  if(i<1.0) return mix(a,b,u);
  if(i<2.0) return mix(b,c,u);
  if(i<3.0) return mix(c,d,u);
  return mix(d,e,u);
}
// Palette setup, once per pixel at the top of main(). pal() used to be a
// sixteen-way branch over constant stop lists, and ANGLE's D3D compiler
// inlines the whole of it, ten ramp copies included, at every call site: a
// scene with thirty palette reads spent most of its link there. The branch
// only depends on the uniform, so it is taken here once and pal() is left with
// four small shapes: cosine, two-color sine, fire, and one stop ramp.
int gPk;                 // 0 cosine, 1 sine between two colors, 2 fire, 3 stops
vec3 gPS[7];             // stops; a cyclic ramp repeats the first at the end
vec3 gPh; float gPm;     // cosine phase and rate
int gPn;                 // last stop a segment may start from: 5 cyclic, 3 mirrored
void pS2(int k, vec3 a, vec3 b){ gPk=k; gPS[0]=a; gPS[1]=b; }
void pS6(vec3 a, vec3 b, vec3 c, vec3 d, vec3 e, vec3 f){ gPk=3; gPn=5; gPS[0]=a; gPS[1]=b; gPS[2]=c; gPS[3]=d; gPS[4]=e; gPS[5]=f; gPS[6]=a; }
void pS5(vec3 a, vec3 b, vec3 c, vec3 d, vec3 e){ gPk=3; gPn=3; gPS[0]=a; gPS[1]=b; gPS[2]=c; gPS[3]=d; gPS[4]=e; }
// Global color trim, applied to every palette (and to the audio rigs' register
// colors). Saturation pivots on Rec.709 luma so 0 is a true grayscale and >1
// pushes past the palette's own range; warmth is a complementary R/B tilt;
// gamma shapes the ramp's midtones.
vec3 palTrim(vec3 c){
  float lum=dot(c,vec3(0.2126,0.7152,0.0722));
  c=mix(vec3(lum),c,uSat);
  c*=vec3(1.0+uWarm*0.34,1.0+abs(uWarm)*-0.05,1.0-uWarm*0.34);
  return pow(max(c,0.0),vec3(uGam));
}
void palSetup(){
  gPk=0; gPh=vec3(0.0,0.33,0.67); gPm=1.0; gPn=5;
  if(uPalSel==1){ pS2(1,vec3(0.03,0.04,0.09),vec3(0.95,0.42,0.12)); }
  else if(uPalSel==2){ pS2(2,vec3(0.85,0.09,0.04),vec3(1.0,0.93,0.55)); }
  else if(uPalSel==3){ gPh=vec3(0.0,0.07,0.14); }
  else if(uPalSel==4){ pS2(1,vec3(0.07,0.28,0.92),vec3(0.98,0.2,0.55)); }
  else if(uPalSel==5){ gPh=vec3(0.0,0.52,0.78); gPm=1.35; }
  else if(uPalSel==6){ pS6(vec3(0.99,0.86,0.44), vec3(0.94,0.49,0.22), vec3(0.55,0.13,0.30),
        vec3(0.25,0.13,0.48), vec3(0.13,0.62,0.60), vec3(0.55,0.93,0.87)); }
  else if(uPalSel==7){ pS6(vec3(0.06,0.10,0.22), vec3(0.35,0.72,0.72), vec3(0.86,0.94,0.82),
        vec3(0.95,0.55,0.34), vec3(0.72,0.20,0.42), vec3(0.32,0.14,0.40)); }
  else if(uPalSel==8){ pS5(vec3(0.04,0.05,0.10), vec3(0.17,0.24,0.42), vec3(0.42,0.50,0.60),
        vec3(0.80,0.78,0.72), vec3(0.78,0.47,0.22)); }
  else if(uPalSel==9){ pS5(vec3(0.05,0.06,0.06), vec3(0.08,0.22,0.24), vec3(0.16,0.48,0.42),
        vec3(0.51,0.76,0.63), vec3(0.90,0.88,0.78)); }
  else if(uPalSel==10){ pS5(vec3(0.03,0.04,0.09), vec3(0.20,0.13,0.33), vec3(0.52,0.28,0.40),
        vec3(0.82,0.50,0.38), vec3(0.98,0.80,0.45)); }
  else if(uPalSel==11){ pS5(vec3(0.07,0.06,0.06), vec3(0.28,0.14,0.09), vec3(0.60,0.30,0.15),
        vec3(0.83,0.60,0.30), vec3(0.95,0.90,0.78)); }
  else if(uPalSel==12){ pS5(vec3(0.024,0.075,0.145), vec3(0.055,0.195,0.335), vec3(0.165,0.375,0.545),
        vec3(0.560,0.715,0.790), vec3(0.945,0.915,0.845)); }
  else if(uPalSel==13){ pS6(vec3(0.039,0.055,0.149), vec3(0.071,0.337,0.408), vec3(0.337,0.769,0.698),
        vec3(0.969,0.910,0.745), vec3(0.769,0.376,0.227), vec3(0.216,0.110,0.278)); }
  else if(uPalSel==14){ pS6(vec3(0.945,0.960,0.855), vec3(0.720,0.855,0.545), vec3(0.435,0.635,0.345),
        vec3(0.360,0.455,0.780), vec3(0.910,0.450,0.300), vec3(0.820,0.880,0.960)); }
  // Plume: pastel feathers over a deep teal lattice — cream, peach, rose, sky,
  // mint, then the dark teal that carries the filaments between the fronds.
  else if(uPalSel==15){ pS6(vec3(0.99,0.95,0.86), vec3(0.98,0.76,0.62), vec3(0.95,0.64,0.72),
        vec3(0.62,0.80,0.92), vec3(0.62,0.88,0.80), vec3(0.10,0.40,0.43)); }
  else { gPh=vec3(0.0,0.33,0.67); }
}
// Hue as a real turn of the color wheel, for the 3D scenes (uHueRot = 1, set
// by the host). On the fixed-color palettes (Ember, Sienna, Payne...) the Hue
// offset alone only slides along the palette's own few colors, so most of the
// wheel was out of reach; turning the result about the gray axis as well puts
// every hue on the dial. Both moves complete one cycle over the dial, so Hue 0
// and Hue 1 are the palette as designed. The cosine palettes already sweep the
// whole wheel and are left alone.
uniform float uHueRot;
vec3 hueTurn(vec3 c, float a){
  const vec3 k=vec3(0.57735027);
  float co=cos(a);
  return max(c*co+cross(k,c)*sin(a)+k*dot(k,c)*(1.0-co), 0.0);
}
vec3 pal(float t){
  float tt=t*uSpan+uHue;
  vec3 base;
  if(gPk==0) base=0.5+0.5*cos(6.28318*(gPh+tt*gPm));
  else if(gPk==1) base=mix(gPS[0],gPS[1],0.5+0.5*sin(tt*6.28318));
  else if(gPk==2){ float x=fract(tt); base=mix(mix(vec3(0.0),gPS[0],smoothstep(0.0,0.5,x)),gPS[1],smoothstep(0.5,1.0,x)); }
  else {
    // Same pacing as ramp() (cyclic, six stops) and rampM() (mirrored, five).
    float x=gPn==5 ? fract(tt)*6.0 : abs(fract(tt*0.5)*2.0-1.0)*4.0;
    int i=int(min(floor(x),float(gPn)));
    base=mix(gPS[i],gPS[i+1],smoothstep(0.0,1.0,fract(x)));
  }
  if(uHueRot>0.5 && gPk!=0) base=hueTurn(base, uHue*6.2831853);
  vec3 duo=0.5+0.5*cos(6.28318*(vec3(0.0,0.12,0.24)+tt*0.7));
  return palTrim(mix(base,duo,clamp(uCC,0.0,1.0)*(uPalSel==0?1.0:0.0)));
}
// Hue complement at the same luma-ish level: a half turn about the gray axis,
// which for any RGB is just 2*mean - c. The 2D shading uses it so shadow light,
// haze and the set interior sit opposite the accent on the color wheel instead
// of on another arbitrary point of the ramp — arbitrary taps summed together
// were most of what turned the Fields brown.
vec3 comp(vec3 c){ return max(vec3(dot(c,vec3(0.6667)))-c, 0.0); }
// One Tiles cell drawn as a scale (shared by the open field and the bulb
// interiors). cu is the cell coordinate, x across, y toward the root edge at
// y = 1; the scale is a dome anchored there whose rounded free edge hangs
// over the next row, with a dark gap beyond it. ew is the edge width in cell
// units (antialiasing), tb the cell's base color, wave a band of light passing
// through. Color plan: lit side to the accent, shade and gaps to the complement.
vec3 scaleTile(vec2 cu, float ew, vec3 tb, vec3 acc, vec3 cpl, float wave){
  vec2 q=vec2((cu.x-0.5)/0.56, cu.y-1.0);
  float d=length(q);
  float body=1.0-smoothstep(1.0-ew,1.0,d);
  float h=sqrt(max(1.0-d*d,0.0));
  vec3 n=normalize(vec3(q.x/0.56, q.y, h*0.9+0.08));
  vec3 L=normalize(vec3(-0.35,-0.65,0.68));
  float dif=max(dot(n,L),0.0);
  float glint=pow(max(dot(reflect(-L,n),vec3(0.0,0.0,1.0)),0.0),22.0);
  vec3 scl=mix(cpl*0.05,tb,0.25+0.85*dif)+acc*(glint*0.55+wave*0.22*dif);
  float rim=1.0-smoothstep(0.0,ew*1.5,abs(d-1.0+ew*0.5));
  scl+=acc*rim*0.35*(0.7+uBeat*0.9);
  vec3 gap=cpl*0.04+tb*0.10*smoothstep(1.0,1.6,d);
  return mix(gap,scl,body);
}
float hash(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453);}
float noise(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.0-2.0*f);
  float a=hash(i),b=hash(i+vec2(1,0)),c=hash(i+vec2(0,1)),d=hash(i+vec2(1,1));
  return mix(mix(a,b,f.x),mix(c,d,f.x),f.y);}
float fbm(vec2 p){float v=0.0,a=0.5;for(int i=0;i<6;i++){if(a<0.02)break;v+=a*noise(p);p=p*2.03*rot(0.5);a*=0.47;}return mix(v,smoothstep(0.12,0.88,v),uSmooth*0.85);}
// Orbit trap geometry, per family. One shared trap across every 2D scene was
// most of why they read alike — the trap is what textures the inside of the
// bands, so giving each family its own makes them distinguishable at a glance.
// Trap selection resolved ONCE per pixel, not once per iteration. The first
// version ran a six-way uniform compare inside the escape loop — up to 900
// iterations per pixel — which is what made the 2D scenes crawl. Here the
// family picks a set of term weights up front and the loop evaluates a single
// branchless expression.
// Three terms, no transcendentals: a ring at r0 plus the two axis rails. The
// earlier version added a sin() spoke term and a second length() to the escape
// loop, which on a 920-iteration unrolled shader cost enough compile time that
// the boot queue looked stalled. Families stay distinguishable through the
// ring radius and which rails are enabled, backed by the per-family stripe
// rate — the sin is not needed to tell them apart.
// w = (ring, |re| rail, |im| rail); r0 = ring radius.
void trapCfg(out vec3 w, out float r0){
  w=vec3(0.0,0.0,0.0); r0=1.0;
  if(uMode==7)       { w.x=1.0; }                       // Julia: unit shell
  else if(uMode==8)  { w.z=1.0; }                       // Sine Lambda: rulings
  else if(uMode==17) { w.x=1.0; w.y=1.0; r0=0.35; }     // Magnet: tight ring + rail
  else if(uMode==18) { w.y=1.0; }                       // Phoenix: vertical rails
  else if(uMode==20) { w.x=1.0; w.z=1.0; r0=0.5; }      // Ship: waterline + ring
  else if(uMode==21) { w.x=1.0; r0=0.8; }               // Celtic: wide ring
  else               { w.y=1.0; w.z=1.0; }              // Mandelbrot: cross
  // The Glow and Lace looks are built on one trap each, whatever the family:
  // the cross draws the stalks, the ring draws the lace.
  if(uJewel>1.5 && uJewel<2.5){ w=vec3(0.0,1.0,1.0); r0=1.0; }
  else if(uJewel>2.5){ w=vec3(1.0,0.0,0.0); r0=0.75; }
}
float trapD(vec2 z, float lz, vec3 w, float r0){
  const float OFF=1e6;
  float d=min(mix(OFF,abs(lz-r0),w.x), mix(OFF,abs(z.x),w.y));
  return min(d, mix(OFF,abs(z.y),w.z));
}
// Stripe rate per family, so the banding frequency is not shared either.
float sfScale(){
  if(uMode==7)  return 0.55;
  if(uMode==8)  return 1.85;
  if(uMode==18) return 1.35;
  if(uMode==20) return 0.80;
  if(uMode==21) return 0.70;
  return 1.0;
}
// Stripe frequency, rounded to a whole number. sin(k*arg z) only joins up
// across the branch cut of atan when k is an integer; at 0.55x or 1.85x it left
// a seam along the negative real axis of every orbit point.
float sfreq(float sc){ return max(1.0, floor((4.0+uCC*10.0)*sc+0.5)); }
// Orbit length. On the families whose Morph used to be a fold (Mandelbrot,
// Sine Lambda, Ship Julia) it now sets how much of the orbit history colors
// the pixel: near 0 only the last few points count, so the texture is crisp
// and local; at 1 the whole orbit averages, so the bands run long and smooth.
float orbitKeep(){
  if(uMode==6||uMode==8||uMode==20) return mix(0.24,1.0,clamp(uMorph,0.0,1.0));
  return 1.0;
}

// One-pixel antialiased line on a periodic scalar, fading out once the spacing
// drops below a few pixels so dense regions go quiet instead of moire.
float fLine(float x,float w){float f=fract(x);float d=min(f,1.0-f);return (1.0-smoothstep(0.0,1.0,d/max(w,1e-5)))*clamp(1.0-w*2.5,0.0,1.0);}
float fSeg(vec2 p,vec2 a,vec2 b){vec2 pa=p-a,ba=b-a;float h=clamp(dot(pa,ba)/max(dot(ba,ba),1e-12),0.0,1.0);return length(pa-ba*h);}
// Glow and Lace looks (uJewel 2 and 3). Each replaces the whole shading chain
// rather than threading another weight through the relief: the references
// they follow are flat graphic plots, with no lighting to share.
// Color plan holds: one accent and its complement, with value steps.
//   Glow  the open field is the accent from near black far out to full value
//         at the set, crossed by the cross-trap stalks (each a pale core in a
//         soft glow of the accent); the boundary is a white-hot line with a
//         pale fringe of the complement. Detail sets the fringe width, Stripe
//         (Cst C) how fine the stalks are.
//   Lace  the ring trap's distance, sliced: the closest pass is a bright
//         outline in the accent, nested rings echo it, the cells between are
//         filled in the complement and fall to black where the orbit never
//         came near the ring. The accent drifts a little along the ramp down
//         the frame, which gives the warm-to-cool sweep of the reference.
vec3 satC(vec3 c, float k){ float l=dot(c,vec3(0.3333)); return max(vec3(l)+(c-l)*k,0.0); }
vec3 laceCol(float tr, float sm, bool inside){
  float yg=gl_FragCoord.y/max(uRes.y,1.0);
  vec3 acc=satC(pal(0.50+0.20*(yg-0.5)+uBass*0.15),1.3);
  vec3 cpl=satC(comp(acc),1.6);
  float tw=max(fwidth(tr),1e-6);
  float N=floor(mix(3.0,12.0,uCC)+0.5);
  float rings=fLine(tr*N, tw*N);
  float ow=max(tw*1.3,0.006);
  float line=1.0-smoothstep(ow*0.5,ow*2.0,tr);
  float fill=exp(-tr*2.2);
  float hole=smoothstep(0.30,1.10,tr);
  vec3 col=cpl*(0.10+0.62*fill)*(1.0-0.92*hole);
  // Value step per escape band, faded once the bands go under a pixel.
  float bw=fwidth(sm);
  col*=mix(1.0, 0.78+0.22*cos(6.2831853*sm*0.5), clamp(1.0-bw*2.0,0.0,1.0));
  col+=acc*rings*0.55*(1.0-hole*0.6);
  col+=mix(acc,vec3(1.0),0.30)*line*1.25*(1.0+uHigh*0.5);
  if(inside) col*=0.55;
  return col;
}
vec3 lookEsc(float sm, float dePx, float tr){
  vec3 col=vec3(0.0);
  float ew=mix(3.0,40.0,clamp(uDetail,0.0,1.0));
  if(uJewel<2.5){
    vec3 acc=satC(pal(0.55+uBass*0.3),1.4), cpl=comp(acc);
    float near=1.0-clamp(log2(max(dePx,1.0))/9.0,0.0,1.0);
    col=acc*(0.035+0.85*pow(near,1.7));
    float trw=max(fwidth(tr),1e-6);
    float k=mix(35.0,140.0,uCC);
    float res=1.0/(1.0+trw*k*0.9);
    float stalk=exp(-tr*k), soft=exp(-tr*k*0.16);
    col+=(mix(acc,vec3(1.0),0.55)*stalk*1.25+acc*soft*0.32)*res*(0.40+0.60*near)*(1.0+uHigh*0.6);
    // Where the stalks crowd under a pixel near the set they average to a glow.
    col+=acc*(1.0-res)*0.22*near;
    vec3 fringe=mix(satC(cpl,1.5),vec3(1.0),0.45);
    col+=fringe*exp(-dePx/ew)*0.55*(1.0+uMid*0.5);
    col+=vec3(1.0)*exp(-dePx/(ew*0.15+0.8))*0.85;
  } else {
    col=laceCol(tr,sm,false);
    // The set's own edge: a dark contact band with the accent drawn on it.
    float yg=gl_FragCoord.y/max(uRes.y,1.0);
    vec3 acc=satC(pal(0.50+0.20*(yg-0.5)),1.3);
    col*=1.0-0.75*exp(-dePx/(ew*0.6));
    col+=acc*exp(-dePx/(ew*0.12+0.6))*0.9;
  }
  col+=uBeat*0.10;
  return col*(1.0+col*0.22)/(1.0+col*0.62);
}
vec3 lookIn(float tr, vec2 dz, float maxi){
  if(uJewel>2.5) return laceCol(tr,0.0,true);
  // Glow interior: the accent a step paler, lit at the rim of each lobe and
  // falling off to its center, with the stalks cut into it as dark grooves
  // and a pale line along each groove's spine.
  vec3 acc=satC(pal(0.55+uBass*0.3),1.4);
  vec3 lc=mix(acc,vec3(1.0),0.22);
  float mlt=log(max(length(dz),1e-30))/max(maxi,1.0);
  float dome=clamp(-mlt*3.0,0.0,1.0);
  float k=mix(35.0,140.0,uCC);
  float trw=max(fwidth(tr),1e-6), res=1.0/(1.0+trw*k*0.9);
  vec3 ic=lc*(0.16+0.62*pow(1.0-dome,1.6));
  ic*=1.0-0.60*exp(-tr*k*0.35)*res;
  ic+=mix(lc,vec3(1.0),0.5)*exp(-tr*k*1.5)*0.5*res;
  return ic+uBass*0.03;
}

// Shared shading for the 2D escape-time families. Beyond smooth iteration
// count this uses the orbit derivative (analytic distance estimate + a fake
// surface normal for relief lighting), a stripe-average term, and an orbit
// trap — the three things that give 2D fractals the depth the 3D ones get
// from raymarched normals.
vec3 esc_shade(float i,float maxi,float m,vec2 z,vec2 dz,float st,float sn,float tr){
  float sm=i-gZOff-log2(max(log2(max(m,2.0)),1.0))+4.0;
  float tt=sm/max(maxi-gZOff,1.0);
  float lz=sqrt(max(m,1.0001));
  float de=lz*log(lz)/max(length(dz),1e-8);
  if(uLine>0.5){
    float dp=de/max(gPx,1e-12)-uLine;
    float core=exp(-dp*dp*0.45);
    float glow=exp(-abs(dp)/(2.5+uLine*0.25))*0.30;
    float ea=atan(z.y,z.x)/6.2831853;
    vec3 lc=pal(0.5+ea*0.35+uHigh*0.15);
    return lc*(core*1.5+glow)*(1.0+uBeat*0.35);
  }
  if(uJewel>1.5) return lookEsc(sm, de/max(gPx,1e-12), tr);

  // Relief. The analytic normal (cdiv(z,dz)) only describes the boundary's own
  // slope; treating the smooth iteration count as a height field and taking its
  // screen-space gradient instead lights the whole exterior, so every shell and
  // filament is sculpted rather than a flat color band. This is what separates
  // the reference's embossed ropes from a plain escape-time plot.
  float hgt=log(max(de/gZS,1e-7));
  vec2 gr=vec2(dFdx(hgt),dFdy(hgt));
  // Where the height field is stepping by a lot per pixel the gradient is a
  // difference of unrelated samples, not a slope — lighting it produces the
  // salt-and-pepper grain. Flatten the relief exactly as fast as it stops
  // meaning anything, and the shading goes smooth without losing the shells
  // that are still resolved.
  float grr=1.0/(1.0+length(gr)*mix(0.35,1.6,uSmooth));
  // Steeper normals than before: at 0.6-2.6 the relief was a suggestion, and
  // on the flat plate regions the surface read as paper. The reference gets its
  // rope-like boundary from a normal that actually turns through most of a
  // hemisphere, so the gradient gain runs to 4.4 and the z term drops to 0.75,
  // which is the same slope expressed as a shallower surface.
  vec3 n3=normalize(vec3(-gr*2.9*grr, 0.75));
  vec2 nn=normalize(cdiv(z,dz)+vec2(1e-9));
  n3=normalize(mix(n3, normalize(vec3(nn,0.62)), 0.3));

  vec3 L=normalize(vec3(0.62,0.74,0.80));
  float dif=clamp(dot(n3,L),0.0,1.0);
  float bak=clamp(dot(n3,normalize(vec3(-0.7,-0.5,0.4))),0.0,1.0);
  float spec=pow(clamp(dot(reflect(-L,n3),vec3(0.0,0.0,1.0)),0.0,1.0),34.0);
  float rim=pow(1.0-clamp(n3.z,0.0,1.0),2.4);
  float ao=clamp(0.35+0.65*smoothstep(0.0,2.2,hgt+7.0),0.0,1.0);

  float stripe = sn>0.5 ? st/sn : 0.0;
  // Interpolated stripe average. The plain average steps at every escape band,
  // because the last orbit point jumps in or out of the sum there; the AA pass
  // below then read those steps as aliasing and faded the stripe to flat 0.5.
  // Blending the averages with and without the last point by the smooth
  // iteration fraction makes it continuous across bands. The decay in
  // orbitKeep cancels out of the previous average, so this holds there too.
  if(sn>1.5){
    float sPrev=(st-gStL)/(sn-1.0);
    float dg=uMode==39 ? 4.0 : 2.0;
    float fr=clamp(1.0-log(log(max(lz,16.0001))/log(16.0))/log(dg),0.0,1.0);
    stripe=mix(sPrev,stripe,fr);
  }
  // Jewel look weight. Held back on the Julia fill, whose whole subject is the
  // bands across the open field — blacking that field out would remove it.
  float jw=(isJewel() ? 1.0 : 0.0)*(uMode==7 ? 0.4 : 1.0);
  // Sub-pixel filtering. At depth the stripe average, the palette band edge and
  // the 34-power specular all cycle faster than one pixel, which is what makes
  // the boundary crawl and fizz as the frame drifts. Fading each toward its own
  // mean once fwidth says it is unresolvable is proper analytic AA: the coarse
  // structure is untouched, only the aliasing goes.
  float hfw = fwidth(hgt);
  float fadeHF = 1.0/(1.0+hfw*mix(1.2,7.0,uSmooth));
  stripe = mix(stripe, 0.5, clamp(fwidth(stripe)*mix(0.8,4.5,uSmooth),0.0,1.0));
  spec *= fadeHF;
  // Depth ramp. The shell index alone cycles the palette at a constant rate; the
  // second term is a slow non-linear drift with depth, so near-boundary shells
  // land on a different part of the ramp than the open field. That is what gives
  // a hot core cooling outward, rather than the same band repeating forever.
  float dpx = 1.0/max(hfw,1e-4);
  float ldp = log2(max(dpx,1.0));
  float prox = 1.0-smoothstep(0.0, 7.2, ldp);
  float fil  = exp(-ldp*1.33);

  float phRate=mix(1.0,0.62,uSmooth);
  // Julia renders as a continuous-POTENTIAL FILL rather than a lit relief in a
  // dark field. The shading chain below is built for a boundary read: the open
  // exterior is pushed to a fourteenth of its value by the prox term, hazed, and
  // desaturated, which is correct when the subject is the filigree but leaves
  // most of the frame black. The classic escape-time plot does the opposite —
  // every pixel outside the set carries a saturated band, the bands crowd toward
  // the boundary and open out into broad sweeps in the far field, and there is
  // no black anywhere. Mode 7 takes that reading; every other family is
  // untouched, so this stays one flag threaded through the existing terms
  // instead of a second shading function.
  float fillw = uMode==7 ? 1.0 : 0.0;
  float ph=(pow(tt,0.42)*3.2+pow(tt,1.7)*1.15*mix(0.3,1.7,uCA))*phRate;
  // Flatter leading exponent, stronger tail: bands stay tight where the escape
  // count is climbing fast near the set and stretch into wide plates out in the
  // open field, which is the band rhythm the plot is recognized by.
  ph=mix(ph,(pow(tt,0.26)*1.75+pow(tt,1.30)*1.65*mix(0.3,1.7,uCA))*phRate,fillw);
  // The speckle left after the earlier AA pass was never the stripe or the
  // specular — it is the palette phase itself. Deep in the shell stack ph moves
  // by more than a whole cycle between neighboring pixels, so pal() returns an
  // essentially random point on the ramp per pixel and the field reads as
  // dithered noise. No amount of softening a band EDGE fixes that; the cycle is
  // simply not resolvable. pfw is how many ramp cycles one pixel spans, and
  // where that passes 1 the only correct color is the ramp's own average.
  float pfw=fwidth(ph);
  float res=1.0/(1.0+pfw*mix(1.6,5.0,uSmooth));
  float bw=clamp(pfw*mix(0.5,1.8,uSmooth),0.0,0.30);
  float stAmt=uCC*mix(1.0,0.38,uSmooth)*res*mix(1.0,1.7,jw);
  float band=fract(ph+stripe*stAmt*0.55);
  // Where the cycle is unresolvable the color falls back to a SLOW depth ramp,
  // not the cycle's mean. The mean of a hue ramp is gray — two antipodal taps
  // averaged is a color and its complement mixed — and that gray was most of
  // the frame on a deep view, which is what read as dull. The slow ramp moves
  // a fraction of a cycle across the whole depth range, so it is always
  // resolvable and keeps full chroma.
  vec3 pA=pal(ph+uHigh*0.3+stripe*stAmt*1.1);
  vec3 pB=pal(pow(tt,0.42)*0.85+uHigh*0.3);
  vec3 col=mix(pB, pA, res);
  // Stripes in value, not hue: blending toward a second hue desaturates, a
  // darker step of the same hue keeps the band clean and reads as a groove.
  col*=1.0-smoothstep(0.42-bw,0.58+bw,band)*mix(0.38,0.34,jw)*stAmt;
  // Value rhythm along the cycle. A cosine ramp holds nearly even luma round
  // its loop, so neighboring shells only differ in hue and the eye cannot sort
  // them into forms. A light-to-dark swing per cycle, as a hand-made gradient
  // has, gives every shell a lit crest and a shaded trough. Faded with res so
  // it never aliases.
  col*=mix(1.0, 0.58+0.42*(0.5+0.5*cos(6.2831853*(ph+0.15))), res*mix(0.85,0.40,fillw));

  // Harmony scene: each escape shell is assigned one of the twelve pitch
  // classes, so a ring lights only while its note is actually sounding. The
  // shells already march outward in order, which makes the reading legible
  // rather than a wash — Morph sets how many notes fit across the frame.
  if(uMode==39){
    float pc=mod(floor(sm*mix(0.25,1.4,uMorph)),12.0);
    float en=clamp(uChroma[int(pc)],0.0,1.0);
    col=mix(col,pal(pc/12.0*1.2),0.45)*(0.34+1.70*en);
    col+=pal(pc/12.0*1.2+0.5)*pow(en,2.5)*0.50;
  }

  // Golden Wave: a woodblock print has one carved block per color, so the ramp
  // is quantized to a handful of flat plates rather than a continuous gradient.
  // Quantizing the palette coordinate (not the final RGB) keeps every plate on
  // palette, and the fwidth term keeps each plate edge one pixel soft so the
  // quantization does not reintroduce the aliasing the AA pass just removed.
  // Relief is damped at the same time: the print reads as flat inked areas with
  // gradation only where the block was wiped, not as a lit surface.
  if(uMode==40){
    float plates=floor(mix(3.0,7.0,uDetail)+0.5);
    float q=ph*plates;
    float qe=clamp(fwidth(q)*0.9,0.002,0.5);
    col=pal((floor(q)+smoothstep(0.5-qe,0.5+qe,fract(q)))/plates);
    dif=mix(dif,0.80,0.62); ao=mix(ao,1.0,0.55);
  }

  vec3 shTint=vec3(0.72,0.86,1.12), liTint=vec3(1.10,1.00,0.86);
  // Wider light-to-shadow throw. 0.16 ambient with a 1.05 diffuse term is a
  // nearly flat surface once ao has lifted the darks; pulling ambient down and
  // diffuse up is what turns the shells into a lit relief rather than a tinted
  // plot, and the ao exponent deepens the crevices between them.
  // Lit-relief exposure vs. fill exposure. The fill keeps a shallow amount of
  // the same light so the bands still have some roll across them, but it never
  // multiplies down to black, and ao is nearly lifted out so the crevices do
  // not punch holes in the field.
  col*=mix(shTint,liTint,dif)*mix(0.07+1.45*dif, 0.62+0.30*dif, fillw)
      *pow(ao,mix(1.35,0.40,fillw));
  // Two color roles, not five. Every additive term used to tap the ramp at its
  // own arbitrary offset, so on a rainbow the light, rim, trap and haze landed
  // on unrelated hues and summed to brown. Now there is one accent — the light
  // the boundary emits — and its complement, which carries everything on the
  // shadow side. Warm light against a complementary shadow is the oldest
  // separation there is, and it holds on any palette.
  vec3 acc=pal(0.55+uBass*0.3);
  vec3 cpl=comp(acc);
  col+=cpl*bak*0.22*ao;
  // Edge from the distance estimate, measured in pixels. A dark contact band
  // a few pixels wide lies just outside the boundary, so the set and its
  // filaments stand off the field as a drawn line does, instead of melting
  // into the shells around them — the classic DEM look. Damped on the fill,
  // whose subject is the bands rather than the outline.
  // Detail is the outline: band width runs from under a pixel to eight, and the
  // ink from none at the bottom of the dial to near-black at the top. At 0.55 it
  // matches the fixed band this used to be. The band stays a little lighter on
  // the fill so it reads as a line drawn on the bands, not a hole in them.
  float dePx=de/max(gPx,1e-12);
  float eD=uMode==40 ? 0.55 : clamp(uDetail,0.0,1.0);
  float ew=mix(0.6,8.0,eD);
  float ek=smoothstep(0.0,0.25,eD)*mix(0.55,0.95,eD);
  col*=1.0-ek*(1.0-smoothstep(ew*0.15,ew,dePx))*mix(1.0,0.6,fillw);
  // The additive boundary terms were tuned against the lit-relief exposure,
  // where the field under them sits near 0.1 and they read as highlights. On the
  // fill the field is already near 1.0, so the same terms push the bands past
  // the tone map's knee and the crowded boundary clips to flat white — losing
  // exactly the yellow-into-red sweep the fill exists for. Damped here, not
  // removed: a trace keeps the boundary from going dead.
  float addf=mix(1.0,0.22,fillw);
  col+=spec*0.55*(0.4+uHigh)*addf;
  col+=mix(acc,vec3(1.0),0.25+uMid*0.25)*rim*0.32*(0.5+uCB)*addf;
  // This is the term that made the far field black: prox goes to zero as soon
  // as the shells stop being resolvable, leaving a 0.14 multiplier over most of
  // the frame. The fill holds it near one.
  col*=mix(0.14+1.25*prox, 0.94+0.16*prox, fillw);
  // Jewel: the open field goes to black, and the band stack around the set
  // glows instead — a halo in the accent that is brightest where the shells
  // crowd the boundary. prox is smooth (built from fwidth of the height), so the
  // halo cannot alias the way a per-shell term would.
  col*=mix(1.0, 0.22+0.78*prox, jw);
  col+=acc*prox*prox*0.42*jw*addf;
  col+=acc*fil*2.1*fadeHF*res*addf;   // boundary filament
  // Filigree is the accent a step paler — the same hue at a higher value, so it
  // reads as a highlight on the filament rather than a third color.
  col+=mix(acc,vec3(1.0),0.35+uMid*0.2)*exp(-tr*16.0)*0.75*fadeHF*res*addf;   // orbit-trap filigree
  // Depth haze. Aerial perspective is what tells the eye that one part of an
  // image is further away than another, and an escape-time plot has a perfect
  // depth channel sitting unused: the smooth iteration count. Shells the orbit
  // took a long time to leave are the far field, so they wash toward a cool
  // tint and lose contrast, while the boundary filaments stay full strength in
  // front of them. prox keeps the near structure out of the fog.
  float fogd=clamp(pow(tt,0.70),0.0,1.0)*(1.0-prox*0.55);
  // The haze is the shadow color, cooled: distance in a painting goes toward
  // the complement and toward blue, never toward a mid gray, which is what
  // the old ramp tap at 0.60 amounted to once the palette cycled past it.
  // Deep and saturated rather than light and gray: on a wide view most of the
  // frame IS far field, and a pale haze over all of it is a gray screen. A dark
  // jewel tone behind a bright accent is the figure-ground contrast wanted.
  float cl=dot(cpl,vec3(0.3333));
  vec3 fogc=mix(vec3(cl)+(cpl-cl)*1.7, vec3(cl)*vec3(0.70,0.88,1.30), 0.25+uCB*0.2);
  fogc=max(fogc,0.0)*0.17*mix(1.0,0.15,jw);
  col=mix(col,fogc,fogd*mix(0.12,0.36,uSpan)*mix(1.0,0.14,fillw));
  float lm=dot(col,vec3(0.2126,0.7152,0.0722));
  // Aerial desaturation is a depth cue for the relief read. A fill plot is flat
  // by intention and wants full chroma edge to edge, so the fill skips it and
  // instead pushes chroma slightly PAST the palette to get the saturated
  // yellow-into-red sweeps rather than a pastel wash.
  // Held to a light touch: at 0.55 the far field lost almost half its chroma,
  // which with the fog on top left it gray-olive whatever the palette.
  col=mix(vec3(lm)*vec3(0.86,0.92,1.06),col,mix(0.80+0.20*prox,1.0,max(fillw,jw)));
  // Saturate BEFORE the tone map has anything to clip: pulling the luma down as
  // chroma goes up keeps the band inside the knee, so a hot band turns redder
  // instead of turning white.
  col=mix(col,clamp(lm*0.90,0.0,1.0)+(col-lm)*1.26,max(fillw,jw*0.8));
  // Tiles. The open field far from the set is where the bands stretch into
  // flat washes, and it carries two coordinates of its own: the escape band
  // (the smooth count) and the external angle of the escaped orbit, which
  // doubles from one band to the next. Cut every band into angle sectors and
  // the field becomes the hyperbolic mosaic those two draw: tiles that halve
  // as they near the set. Each tile is drawn as a scale: a dome anchored on
  // the tile's inner edge whose rounded free edge hangs outward over the band
  // beyond, so the field reads as overlapping shingles shrinking into the
  // set, with dark gaps between the free edges. The scales are lit as domes
  // with a glint, alternate scales step in value by the binary digit of the
  // external angle (the classic binary decomposition, so the mosaic still
  // shows the tree of field lines), and a band of light rolls inward through
  // the shingles, lifted by the bass. Faded out where tiles shrink under a
  // few pixels, so the filigree at the boundary is left as it was. (The flat
  // bevelled plates with a ring in each read as clutter, not structure.)
  if(uTile>0.5){
    const float TN=8.0;
    float ea=atan(z.y,z.x)/6.2831853+0.5;
    float aw=min(fwidth(ea),fwidth(fract(ea+0.5)))*TN, vw=fwidth(sm);
    vec2 cu=vec2(fract(ea*TN),fract(sm)), cid=vec2(floor(ea*TN),floor(sm));
    float mw=(1.0-smoothstep(0.07,0.28,max(aw,vw)))*fadeHF;
    float ew=max(max(aw,vw)*1.4,0.02);
    float bit=mod(cid.x,2.0);
    float wave=pow(1.0-fract(sm*0.125-uTime*0.22*uSpeed),5.0)*(0.6+uBass*uReact*1.4);
    vec3 tb=mix(col,pal(ph*0.5+uHigh*0.2)*0.55,0.45)*mix(0.62,1.08,bit);
    vec3 tcol=scaleTile(cu,ew,tb,acc,cpl,wave);
    col=mix(col,tcol,mw);
  }
  // Field grid. The escaped orbit's final angle is the external argument, so
  // slicing it draws the field lines that fan out from every bulb; slicing the
  // smooth count draws equipotential shells that echo the outline outward. The
  // shells flow away from the set, pushed by the bass. Both are faded in only
  // where the frame is resolved, so they live in the open field and leave the
  // filament alone.
  if(uField>0.5 && (uField<1.5 || uField>2.5)){
    float ea=atan(z.y,z.x)/6.2831853+0.5;
    float aw=min(fwidth(ea),fwidth(fract(ea+0.5)));
    float rays=fLine(ea*16.0,aw*16.0);
    float sh=sm*0.5-uTime*0.30*uSpeed-uBass*uReact*0.35;
    float shl=fLine(sh,fwidth(sm)*0.5);
    float gm=smoothstep(0.8,2.6,ldp)*mix(1.0,0.45,fillw)*fadeHF;
    col+=(pal(0.55+uHigh*0.2)*rays*0.42+pal(0.82+uMid*0.2)*shl*0.40*(1.0+uBass*uReact*0.6))*gm;
  }
  col+=uBeat*0.12;
  return col*(1.0+col*0.22)/(1.0+col*0.62);
}

// Interior points get trap structure instead of flat black.
vec3 esc_in(float tr,float st,float sn,vec2 dz,float maxi){
  if(uLine>0.5) return vec3(0.0);
  if(uJewel>1.5) return lookIn(tr,dz,maxi);
  float stripe = sn>0.5 ? st/sn : 0.0;
  // Jewel: every interior component is its own color. All the points of one
  // bulb settle on the same attracting cycle, so its period is constant across
  // the bulb and changes from one bulb to the next — the golden-ratio step puts
  // neighboring periods far apart on the ramp. Brightness follows the cycle's
  // multiplier (the same dome the Relief look lights): full at the bulb's rim,
  // falling to near black at its center, so each bulb reads as a lit bead with
  // a dark core. No screen derivatives here — this sits behind the inside test.
  if(isJewel() && gPer>0.5){
    float mlj=log(max(length(dz),1e-30))/max(maxi,1.0);
    float dmj=clamp(-mlj*3.0,0.0,1.0);
    vec3 bc=pal(gPer*0.381966+0.07+uHigh*0.2);
    float bl=dot(bc,vec3(0.3333)); bc=max(vec3(bl)+(bc-bl)*1.35,0.0);
    float v=pow(1.0-dmj,1.3);
    vec3 jc=bc*(0.05+1.05*v)+mix(bc,vec3(1.0),0.45)*pow(v,7.0)*0.40;
    jc+=mix(bc,vec3(1.0),0.35)*exp(-tr*16.0)*0.22+uBass*0.03;
    return jc;
  }
  if(uMode==8){
    // Rulings, not a void. Stripe (Cst C) sweeps from a smooth wash at 0 to hard
    // banding at 1, and the level floor keeps the interior legible either way.
    float k = 0.5+0.5*sin(stripe*6.2832 + uTime*0.05*uSpeed);
    float band = mix(k, smoothstep(0.35,0.65,k), clamp(uCC*1.4,0.0,1.0));
    float lum = 0.16 + band*(0.30+uCC*0.62) + exp(-tr*2.2)*0.22;
    vec3 rc = pal(0.62 + stripe*0.30 + tr*0.18)*lum
         + pal(0.40)*pow(band,6.0)*(0.10+uCC*0.30) + uBass*0.03;
    return rc;
  }
  // A 0.035 floor left the set as a hole punched in the frame — on a wall the
  // interior was simply a black shape. The orbit trap and the stripe average are
  // both defined in there and both carry structure, so the inside gets its own
  // banding, its own hue walk and a lit floor. Still darker than the exterior,
  // so the boundary still reads as the boundary.
  float k = 0.5+0.5*sin(stripe*6.2832 + tr*2.6 + uTime*0.04*uSpeed);
  float band = mix(k, smoothstep(0.28,0.72,k), clamp(uCC*1.2,0.0,1.0));
  // Interior depth. The orbit trap is a distance, so it doubles as a height:
  // points whose orbits pass close to the trap sit at the rim, points that
  // never do sit at the bottom. Shading against it turns the interior from a
  // flat plate into a basin that falls away from the boundary, and taking the
  // trap's screen gradient lights that basin from the same direction as the
  // exterior relief so the two read as one surface.
  float deep = smoothstep(0.0, 1.1, tr);
  // The trap basin above describes the interior only while the trap still
  // varies. Inside a large attracting lobe it does not: every orbit in there
  // ends on the same cycle, so tr saturates, its gradient is zero and the
  // region lights as one flat plate however steeply it is shaded. That plate is
  // most of what reads as the dead part of these scenes.
  //
  // The cycle's MULTIPLIER is the missing channel. The orbit derivative decays
  // like |lambda|^n toward an attracting cycle, so log|dz| divided by the
  // iteration count recovers log|lambda| -- zero on the lobe's own boundary,
  // most negative at its center. It is a smooth dome over exactly the ground
  // the trap cannot describe, and it costs nothing: dz is already accumulated
  // by every escape loop in the set and was simply thrown away on interior hits.
  float mlt  = log(max(length(dz),1e-30))/max(maxi,1.0);
  float dome = clamp(-mlt*3.0,0.0,1.0);
  vec2 dg = vec2(dFdx(dome),dFdy(dome));
  vec3 dn = normalize(vec3(-dg*170.0/(1.0+length(dg)*60.0), 1.0));
  float ddif = clamp(dot(dn, normalize(vec3(0.62,0.74,0.80))),0.0,1.0);
  // Lit from the same direction as the exterior relief, so a lobe reads as a
  // swelling of the same surface rather than a separate flat shape pasted in.
  float drim = pow(1.0-dome,3.0);
  vec2 tg = vec2(dFdx(tr),dFdy(tr));
  vec3 tn = normalize(vec3(-tg*90.0/(1.0+length(tg)*40.0), 1.0));
  float tdif = clamp(dot(tn, normalize(vec3(0.62,0.74,0.80))),0.0,1.0);
  float lum = 0.10 + band*(0.16+uCC*0.26) + exp(-tr*3.0)*0.34;
  lum *= (1.0-0.42*deep)*(0.55+0.75*tdif);
  // Net gain under one. The dome is there to give the lobe form, not to make
  // it the brightest thing in the frame — lit any harder it out-competes the
  // filigree it sits behind, which is the opposite of the depth cue wanted.
  lum *= (0.52+0.46*ddif)*(0.70+0.28*(1.0-dome));
  vec3 ic = pal(0.70+tr*0.5+stripe*uCC*0.5)*lum
       + pal(0.28+band*0.30)*pow(band,5.0)*0.15
       + pal(0.44)*exp(-tr*11.0)*0.20 + uBass*0.03;
  // A lobe edge catches the light the way a shoulder does. This is the one
  // place the interior is allowed to be brighter than the field around it.
  ic += pal(0.10+uMid*0.25)*drim*0.10*(0.45+uCB);
  // Same aerial perspective the exterior gets, so the basin recedes instead of
  // sitting forward of the boundary that encloses it. The dome adds light the
  // flat plate never had, so the whole interior is held back a further notch:
  // form, but still behind the boundary in the reading order.
  ic *= 0.86;
  ic = mix(ic, pal(0.60+uCB*0.12)*0.24, deep*mix(0.18,0.50,uSpan));
  // Engraving. Brightening the interior only ever made it a paler dead shape —
  // what it lacks is not light but incident. Both fields that describe the
  // inside are continuous scalars, so slicing them at regular intervals draws
  // contour lines, exactly as a map contours a hill: the dome gives the lobe's
  // own level curves, the trap gives the orbit's. Dividing by the screen-space
  // derivative keeps every line one pixel wide however deep it is zoomed, so
  // the pattern neither aliases at the center of a lobe nor smears at its rim.
  if(uFill>0.001){
    float dk=mix(14.0,46.0,uCC), tk=mix(9.0,26.0,uCC);
    float dl=1.0-smoothstep(0.0,1.0,abs(fract(dome*dk-0.5)-0.5)/max(fwidth(dome)*dk,1e-5));
    float tl=1.0-smoothstep(0.0,1.0,abs(fract(tr*tk-0.5)-0.5)/max(fwidth(tr)*tk,1e-5));
    // Hatching runs across the contours rather than along them, which is what
    // keeps the two line sets from collapsing into one moire. It is laid out
    // perpendicular to the dome's own gradient, so the strokes wrap the form
    // the way shading does on an etching.
    vec2 hd=normalize(dg+vec2(1e-6));
    float hl=(0.5+0.5*sin(dot(gl_FragCoord.xy,vec2(hd.y,-hd.x))*0.85))*smoothstep(0.12,0.70,dome);
    // The lines carry the palette, so the fill is the picture's own color
    // rather than a gray screen over it, and they are densest where the basin
    // is deepest — precisely where the flat plate used to be.
    float amt=uFill*(0.35+0.65*deep);
    ic += pal(0.16+dome*0.42+uCB*0.10)*(dl*0.30+tl*0.20+hl*0.14)*amt;
    ic *= 1.0-0.22*amt*(1.0-dl)*(1.0-tl);
  }
  // Figure and ground by hue as well as value. The interior drew from the same
  // ramp as the exterior at similar brightness, so the set's silhouette — the
  // one shape everyone knows — dissolved into the field. Pulling it toward the
  // complement of the exterior's accent, a step darker, keeps the shape legible
  // at a glance while the contour work above still reads inside it.
  float il=dot(ic,vec3(0.2126,0.7152,0.0722));
  // The complement is saturated up before use, since the complement of a
  // pastel is itself near gray, and the whole body sits low in value: a deep
  // jewel-toned silhouette the lit boundary glows against, not a pale plate.
  // Opposite the color the exterior takes AT the boundary — its slow depth
  // ramp at full depth, pal(0.85) — since that is the color the body touches,
  // and the edge between them is where the contrast has to be.
  vec3 ik=comp(pal(0.85+uHigh*0.3)); float ikl=dot(ik,vec3(0.3333));
  ik=max(vec3(ikl)+(ik-ikl)*1.8, 0.0);
  ic=mix(ic, ik*il*1.7, 0.55)*0.58;
  return ic;
}

// Endless travel by TILING. The fractal coordinate is wrapped into one cell of
// a lattice, so the plane repeats in every direction and travel can run forever
// without leaving the set. A MIRRORED fold was tried first and is what made
// panning bounce: at a fold line the image reflects, so the frame reverses and
// retraces ground it just crossed. A plain wrap always moves the same way — the
// copies scroll past continuously and travel never turns around. The cell is
// several frame widths, so the view at rest sits well inside one tile and the
// scenes look exactly as they did until you travel. Nothing extra is drawn:
// each pixel resolves to exactly one tile, so only on-screen copies are ever
// evaluated.

// Signed distance to the message in text space: y spans [-1,1], x spans
// [-uTxtAsp,uTxtAsp]. Outside the baked rectangle the field continues as the
// distance to the rectangle itself, so it stays a usable SDF everywhere rather
// than a flat plateau the raymarch would tunnel straight through.
float txtSD(vec2 q){
  vec2 h=vec2(uTxtAsp,1.0);
  vec2 dd=abs(q)-h;
  float outside=length(max(dd,0.0))+min(max(dd.x,dd.y),0.0);
  vec2 tc=clamp(q/(2.0*h)+0.5,vec2(0.002),vec2(0.998));
  float s=(texture(uTxt,tc).r-0.5)*1.6-uTxtWeight;
  return max(s,outside);
}
float txtLetter(vec2 q){
  vec2 h=vec2(uTxtAsp,1.0);
  vec2 tc=clamp(q/(2.0*h)+0.5,vec2(0.002),vec2(0.998));
  return texture(uTxt,tc).g*48.0;
}
// The letters as a solid: the 2D field extruded along z. Billboarded to the
// camera's own yaw so the message stays readable while the camera orbits, but
// still a genuine solid in the scene — the march finds it, so the fractal can
// pass in front and hide it, and it takes the same light.
// Apparent-size normalizer for the 3D message. The scenes are framed at wildly
// different camera distances — a fifth of a unit on the Mandelbulb, several
// units on Spudsville and Mandelbox, since a bigger fractal simply sits further
// back — and type measured in world units therefore changed size by a factor of
// ten from one scene to the next. Scaling the letters by the camera distance
// makes Size a SCREEN size: the same setting reads the same on every scene, at
// any zoom depth. Set once per pixel in render3, before the first map() call.
float gTxtK=1.0;
float sdText3(vec3 p){
  // The tesseract draws its message through the flat 2D path instead: it is the
  // one scene the camera flies into, so an extruded solid in the middle of it
  // was a second copy of the type sitting inside the cube.
  if(uTxtOn<0.5) return 1e9;
  float ay=uTime*uSpeed*0.16*uCamAuto*uSpin+uJump+uCamYaw;
  vec3 q=p;
  q.xz*=rot(-ay);
  q.y-=uTxtY*gTxtK; q.x-=uTxtX*gTxtK;
  // Depth. The letters used to sit on the plane through the origin, which is
  // exactly where the fractal is, so the type was always half-buried in it.
  // uTxtZ slides them along the billboard normal — out in front of the object,
  // or back behind it — and because the offset is applied after the yaw
  // rotation it stays "toward the camera" as the scene turns.
  q.z-=uTxtZ*gTxtK;
  // Turn about the message's own center: yaw, then pitch, then the roll below.
  q.xz*=rot(uTxtRy); q.yz*=rot(uTxtRx);
  float sc=max(uTxtScale,0.02)*gTxtK;
  q/=sc;
  q.xy*=rot(uTxtRot);
  float s=txtSD(q.xy);
  float dz=abs(q.z)-max(uTxtDepth,0.01);
  // Rounded union of face and side wall: a hard max() gives the letters a razor
  // edge that aliases badly against fractal detail.
  float k=0.06;
  float d=length(max(vec2(s,dz)+k,0.0))-k;
  return d*sc;
}

// Recursion level of the surface map() last looked at, for the Lights: gLv is
// the level, gLvN how many the estimator ran (0 when it has no notion of one).
// Carving fractals report the iteration whose cut made the face; escape-time
// and fold families the iteration where the orbit came closest in, the usual
// way their nested structure is read. Reset at the top of map().
float gLv=0.0, gLvN=0.0;
float sdBox(vec3 p,vec3 b){vec3 d=abs(p)-b;return min(max(d.x,max(d.y,d.z)),0.0)+length(max(d,0.0));}

float bulb(vec3 p,float power,out float trap){
  vec3 z=p;float dr=1.0,r=0.0;trap=1.0;
  // Cst B walks the Mandelbulb onto a JULIABULB. The only difference between the
  // two is what gets added back each iteration — the sample point, or a fixed
  // constant — so blending between them is the honest continuum, and it is a
  // shape change nothing else on the strip can make: the solid opens out of its
  // single mass into the symmetric bulb form. At 0.5 the blend is zero and this
  // is exactly the Mandelbulb it always was, so no preset shifts.
  float jm=clamp((uCB-0.5)*2.0,0.0,1.0);
  vec3 jc=vec3(0.36,0.06,-0.22);
  vec3 addc=mix(p,jc,jm);
  int iters=int(clamp((9.0+uZoom*9.0)*fi(),4.0,46.0));
  for(int i=0;i<48;i++){
    if(i>=iters) break;
    r=length(z); if(r>2.2) break;
    float th=acos(clamp(z.z/max(r,1e-6),-1.0,1.0)), ph=atan(z.y,z.x);
    dr=pow(r,power-1.0)*power*dr+1.0;
    float zr=pow(r,power); th*=power; ph*=power;
    z=zr*vec3(sin(th)*cos(ph),sin(th)*sin(ph),cos(th))+addc;
    trap=min(trap,r);
  }
  // Level from how close the orbit came to the origin. A bulb's nesting has
  // no clean step count — the escape count leaves nearly the whole visible
  // surface on one or two values — but the closest approach bands it into the
  // shells and lobes-on-lobes it is made of, inner structure lowest.
  gLvN=6.0; gLv=floor(clamp((trap-0.62)/0.45,0.0,0.999)*gLvN);
  return 0.5*log(max(r,1e-6))*r/dr;
}
float menger(vec3 p){
  float d=sdBox(p,vec3(1.0)); float s=1.0;
  // Cst B is the cross-section: how wide the square hole cut at each level is
  // relative to the cell. It is the sponge's one defining constant — 3 is
  // Menger's own, below it the struts thicken until the holes close, above it
  // they thin to a cage. Centered so 0.5 is the classical sponge.
  float xw=3.0+(uCB-0.5)*0.9;
  int mi=int(clamp((4.0+uZoom*3.0)*fi(),2.0,12.0));
  gLv=-1.0;   // the outer hull, which no cut made
  for(int m=0;m<12;m++){
    if(m>=mi) break;
    vec3 a=mod(p*s,2.0)-1.0; s*=3.0;
    vec3 r=abs(1.0-xw*abs(a));
    float da=max(r.x,r.y),db=max(r.y,r.z),dc=max(r.z,r.x);
    float c=(min(da,min(db,dc))-1.0)/s;
    if(c>d){ d=c; gLv=float(m); }
  }
  gLvN=float(mi);
  return d;
}
// Closest approach of the last ifs() orbit, for the color: the caller's old
// trap was distance from the center, which sits past its clamp everywhere the
// surface is, so the scene drew in one flat color.
float gIfsT=0.0;
float ifs(vec3 z,float ang,float scale){
  vec3 off=vec3(1.0,0.92,1.08); mat2 R=rot(ang); float tq=1e9;
  int ii=int(clamp((10.0+uZoom*5.0)*fi(),3.0,24.0));
  float sum=0.0;
  for(int i=0;i<24;i++){
    if(i>=ii) break;
    z=abs(z);
    if(z.x<z.y) z.xy=z.yx;
    if(z.x<z.z) z.xz=z.zx;
    if(z.y<z.z) z.yz=z.zy;
    z.xz*=R;
    z=z*scale-off*(scale-1.0);
    sum+=1.0;
    tq=min(tq,dot(z,z));
    if(dot(z,z)>4096.0) break;
  }
  gIfsT=sqrt(tq);
  return length(z)*pow(scale,-sum);
}
float apollonian(vec3 p,out float trap){
  float scale=1.0;
  // Cst A is the inversion radius — the size of the sphere every point is
  // reflected through, which sets how tightly the packing nests. Cst B is the
  // lattice period the fold wraps into, so it changes how many spheres a cell
  // holds rather than their scale. Both centered on the classical values.
  float kk=1.05+uMorph*0.5+(uCA-0.5)*0.42;
  float per=0.5+(uCB-0.5)*0.14;
  int N=int(clamp(fi()*5.0,2.0,12.0));
  float ab=1e9;
  for(int i=0;i<12;i++){
    if(i>=N) break;
    p=-1.0+2.0*fract(per*p+0.5);
    float r2=dot(p,p);
    if(r2<ab){ ab=r2; gLv=float(i); }
    float k=kk/max(r2,0.0001);
    p*=k; scale*=k;
  }
  gLvN=float(N);
  trap=clamp(log(max(scale,1.0001))*0.09,0.0,1.0);
  return 0.25*abs(p.y)/scale;
}
float qjulia(vec3 pos,out float trap){
  vec4 z=vec4(pos,0.0);
  // The quaternion Julia constant, all four components. Two were animated off
  // Morph and the clock; the other two sat at fixed literals, which is why the
  // scene had one shape however hard you pushed it. Cst A and Cst B now own
  // them — c is the whole of what a Julia set IS, so this is the parameter that
  // makes the family explorable instead of decorative. Centered on the values
  // that were hard-coded.
  vec4 c=vec4(-0.65+uMorph*0.4+sin(uTime*0.13*uSpeed)*0.18,
              0.55+cos(uTime*0.11*uSpeed)*0.16,
              0.2+(uCA-0.5)*0.85, 0.12+(uCB-0.5)*0.62);
  float md2=1.0, mz2=dot(z,z);
  trap=1.0;
  int N=int(clamp(fi()*8.0,3.0,16.0));
  for(int i=0;i<16;i++){
    if(i>=N) break;
    md2*=4.0*mz2;
    z=vec4(z.x*z.x-dot(z.yzw,z.yzw), 2.0*z.x*z.yzw)+c;
    mz2=dot(z,z);
    trap=min(trap,mz2);
    gLv=float(i);
    if(mz2>4.0) break;
  }
  // Escape count, counted inward-first as the Mandelbulb.
  gLvN=float(N-1); gLv=max(gLvN-1.0-(gLv-1.0),0.0);
  return 0.25*sqrt(mz2/max(md2,1e-8))*log(max(mz2,1.0001));
}
float sierp(vec3 z,float ang){
  vec3 a1=vec3(1.0,1.0,1.0),a2=vec3(-1.0,-1.0,1.0),a3=vec3(1.0,-1.0,-1.0),a4=vec3(-1.0,1.0,-1.0);
  // Cst B is the contraction ratio. 2 is the classical tetrahedron, where the
  // four children exactly touch; under it they separate into loose debris and
  // over it they overlap and the solid fills in — so the useful window is
  // narrow and this stays inside it.
  float scale=2.0+(uCB-0.5)*0.42;
  int mi=int(clamp(12.0*fi(),4.0,26.0));
  float sum=0.0, gb=1e9;
  for(int i=0;i<26;i++){
    if(i>=mi) break;
    z.xz*=rot(ang*0.12);
    float gd=abs(abs(z.x)+abs(z.y)+abs(z.z)-1.0)*pow(scale,-float(i));
    if(gd<gb){ gb=gd; gLv=float(i); }
    vec3 c=a1; float dist=length(z-a1);
    float d=length(z-a2); if(d<dist){c=a2;dist=d;}
    d=length(z-a3); if(d<dist){c=a3;dist=d;}
    d=length(z-a4); if(d<dist){c=a4;dist=d;}
    z=scale*z-c*(scale-1.0);
    sum+=1.0;
    if(dot(z,z)>4096.0) break;
  }
  gLvN=float(mi);
  return length(z)*pow(scale,-sum);
}
float mandelbox(vec3 p,out float trap){
  float s=2.0+(uCA-0.5)*1.5;
  vec3 off=p, z=p; float dr=1.0; trap=1.0;
  float mr=0.25+uCB*0.35;
  float fold=0.85+uCC*0.5;
  int mi=int(clamp(16.0*fi(),3.0,28.0));
  for(int i=0;i<30;i++){
    if(i>=mi) break;
    z=clamp(z,-fold,fold)*2.0-z;
    float r2=dot(z,z);
    if(r2<trap){ trap=r2; gLv=float(i); }
    if(r2<mr){ z*=1.0/mr; dr/=mr; }
    else if(r2<1.0){ z/=r2; dr/=r2; }
    z=z*s+off; dr=dr*abs(s)+1.0;
  }
  gLvN=float(mi);
  return length(z)/abs(dr);
}
// Cathedral (45). The Mandelbox at NEGATIVE scale. A negative scale flips
// each level as it nests, so the box fold's flat faces become arcades of
// arches and ogee windows edged with beaded ornament, the look of the classic
// Mandelbox interiors. The camera's zoom range runs deep (see zr), so the
// scene opens on the ornament close up and can dive into the arcades.
//   morph  scale -1.5 .. -2.0      ca  inner (sphere) radius
//   cb     fold limit              cc  twist per level (breaks the mirror)
float cathedral(vec3 p,out float trap){
  float s=mix(-1.5,-2.0,clamp(uMorph,0.0,1.0));
  float mr=mix(0.12,0.42,clamp(uCA,0.0,1.0));
  float fold=mix(0.85,1.15,clamp(uCB,0.0,1.0));
  float tw=(uCC-0.3)*0.35;
  vec3 off=p, z=p; float dr=1.0; trap=1.0;
  int mi=int(clamp(14.0*fi(),4.0,24.0));
  for(int i=0;i<24;i++){
    if(i>=mi) break;
    z=clamp(z,-fold,fold)*2.0-z;
    float r2=dot(z,z);
    float tq=r2*0.6+abs(z.y)*0.25;
    if(tq<trap){ trap=tq; gLv=float(i); }
    if(r2<mr){ z*=1.0/mr; dr/=mr; }
    else if(r2<1.0){ z/=r2; dr/=r2; }
    z.xz*=rot(tw);
    z=z*s+off; dr=dr*abs(s)+1.0;
  }
  gLvN=float(mi);
  return length(z)/abs(dr);
}
float kleinian(vec3 p,out float trap){
  vec3 cs=vec3(0.9+(uCA-0.5)*0.3, 0.9+(uCB-0.5)*0.3, 1.15+(uCC-0.5)*0.4);
  float scale=1.0; trap=1.0;
  int mi=int(clamp(9.0*fi(),2.0,22.0));
  for(int i=0;i<22;i++){
    if(i>=mi) break;
    p=2.0*clamp(p,-cs,cs)-p;
    float r2=dot(p,p);
    if(r2<trap){ trap=r2; gLv=float(i); }
    float k=max(0.72/max(r2,1e-6),1.0);
    p*=k; scale*=k;
  }
  gLvN=float(mi);
  float l=length(p.xy);
  return 0.7*max(l-3.6,-(l*p.z)/4.0)/scale;
}
float juliabulb(vec3 p,out float trap){
  // Closest approach started at 1e9, not 1.0: the orbit never comes inside the
  // unit ball where the surface is, so from 1.0 it never moved (one flat color).
  vec3 z=p; float dr=1.0,r=0.0; trap=1e9;
  float power=8.0+uMid*uReact*2.0;
  vec3 c=vec3((uCA-0.5)*1.4,(uCB-0.5)*1.4,(uCC-0.5)*1.0);
  int iters=int(clamp((9.0+uZoom*7.0)*fi(),3.0,38.0));
  for(int i=0;i<40;i++){
    if(i>=iters) break;
    r=length(z); if(r>2.2) break;
    float th=acos(clamp(z.z/max(r,1e-6),-1.0,1.0)), ph=atan(z.y,z.x);
    dr=pow(r,power-1.0)*power*dr+1.0;
    float zr=pow(r,power); th*=power; ph*=power;
    z=zr*vec3(sin(th)*cos(ph),sin(th)*sin(ph),cos(th))+c;
    trap=min(trap,r);
  }
  // Level from how close the orbit came to the origin. A bulb's nesting has
  // no clean step count — the escape count leaves nearly the whole visible
  // surface on one or two values — but the closest approach bands it into the
  // shells and lobes-on-lobes it is made of, inner structure lowest.
  gLvN=6.0; gLv=floor(clamp((trap-0.62)/0.45,0.0,0.999)*gLvN);
  return 0.5*log(max(r,1e-6))*r/dr;
}
float octa(vec3 z,float ang){
  float scale=1.9+(uCA-0.5)*0.5;
  vec3 off=vec3(1.0,0.0,0.0);
  mat2 R=rot(ang+uCB*2.0+(uCC-0.5)*1.6);
  int mi=int(clamp(11.0*fi(),2.0,24.0));
  float sum=0.0;
  for(int i=0;i<24;i++){
    if(i>=mi) break;
    z=abs(z);
    if(z.x<z.y) z.xy=z.yx;
    if(z.x<z.z) z.xz=z.zx;
    z.yz*=R;
    z=z*scale-off*(scale-1.0);
    sum+=1.0;
    if(dot(z,z)>4096.0) break;
  }
  return length(z)*pow(scale,-sum);
}
float hybrid(vec3 p,out float trap){
  float s=-1.7-(uCA-0.5)*0.9;
  vec3 z=p; float dr=1.0; trap=1.0;
  float mr=0.35+uCB*0.5;
  int mi=int(clamp(11.0*fi(),2.0,22.0));
  for(int i=0;i<22;i++){
    if(i>=mi) break;
    z.xz*=rot(0.35);
    z=clamp(z,-1.0,1.0)*2.0-z;
    float r2=dot(z,z);
    if(r2<trap){ trap=r2; gLv=float(i); }
    if(r2<mr){ float k=1.0/mr; z*=k; dr*=k; }
    else if(r2<1.0){ float k=1.0/r2; z*=k; dr*=k; }
    z=z*s+p;
    dr=dr*abs(s)+1.0;
  }
  gLvN=float(mi);
  return length(z)/abs(dr);
}

// Tesseract (41). The real hypercube: its 16 vertices are the corners
// (±1,±1,±1,±1) of 4-space, two vertices are joined by an edge when they differ
// in exactly one coordinate (32 edges), and four vertices span a square face
// when they differ in exactly two (24 faces). The whole object is turned by a
// true 4D rotation — a product of plane rotations, each a cos/sin block in two
// of the four axes — and then projected to 3D the way a camera projects 3D to
// 2D, with w in place of depth: x' = x·d/(d−w). A straight 4D edge projects to
// a straight 3D line and a flat face to a flat quad, so the projection is exact
// geometry, not an impression of it. Rotation in the xw, yw and zw planes is
// what carries the far cell (small, inside) out through the near one (large,
// outside) and back: the "turning inside out" is the w-perspective at work,
// and no cube in the projection ever scales on its own.
//   morph  perspective (d: weak → strong, i.e. how small the far cell gets)
//   ca     4D phase      cb  glaze (how many face orientations carry glass)
//   cc     edge radius   iter rotation: xw only → xw+yz double rotation → all six planes
// Edges are tapered by the same d/(d−w) factor as their endpoints, so a tube of
// fixed 4D thickness reads thicker on the near cell and thinner on the far one,
// and trap carries the w depth of the nearest feature into the palette.
float tessSeg(vec3 p,vec3 a,vec3 b,float ra,float rb,out float h){
  vec3 pa=p-a, ba=b-a;
  h=clamp(dot(pa,ba)/dot(ba,ba),0.0,1.0);
  return length(pa-ba*h)-mix(ra,rb,h);
}
// Unsigned distance to a planar quad a-b-c-d (iq's udQuad).
float tessQuad(vec3 p,vec3 a,vec3 b,vec3 c,vec3 d){
  vec3 ba=b-a, pa=p-a, cb=c-b, pb=p-b, dc=d-c, pc=p-c, ad=a-d, pd=p-d;
  vec3 nor=cross(ba,ad);
  if(sign(dot(cross(ba,nor),pa))+sign(dot(cross(cb,nor),pb))+sign(dot(cross(dc,nor),pc))+sign(dot(cross(ad,nor),pd))<3.0){
    vec3 e0=ba*clamp(dot(ba,pa)/dot(ba,ba),0.0,1.0)-pa;
    vec3 e1=cb*clamp(dot(cb,pb)/dot(cb,cb),0.0,1.0)-pb;
    vec3 e2=dc*clamp(dot(dc,pc)/dot(dc,dc),0.0,1.0)-pc;
    vec3 e3=ad*clamp(dot(ad,pd)/dot(ad,ad),0.0,1.0)-pd;
    return sqrt(min(min(dot(e0,e0),dot(e1,e1)),min(dot(e2,e2),dot(e3,e3))));
  }
  return abs(dot(nor,pa))/length(nor);
}
// One corner of the rotated hypercube: corner i is ±c0 ±c1 ±c2 ±c3 by its bits.
// Returns the projected position in xyz and the 4D depth in w; s is the
// perspective scale the edge radius tapers by.
vec4 tessV(int i,vec4 c0,vec4 c1,vec4 c2,vec4 c3,float D,float N,out float s){
  vec4 v=c0*float((i&1)*2-1)+c1*float(((i>>1)&1)*2-1)+c2*float(((i>>2)&1)*2-1)+c3*float(((i>>3)&1)*2-1);
  s=D/(D-v.w)*N;
  return vec4(v.xyz*s,v.w);
}
float tessFrac(vec3 p,out float trap){
  float ph=uTime*0.11*uSpeed*uSpin+(uCA-0.5)*6.28318;
  // Projection distance from the 4D eye to the hypercube's center. Must stay
  // above the largest |w| a vertex can reach (2, the vertex radius) or a corner
  // passes behind the eye.
  float D=mix(4.6,2.45,clamp(uMorph,0.0,1.0));
  // Size normalizer: the largest projected radius any vertex can take at this
  // d, over w in [0,2) with |xyz|²+w²=4. Dividing by it keeps the object the
  // same size as Perspective is turned, rather than ballooning as d shrinks.
  float rmax=0.0;
  for(int i=0;i<8;i++){
    float w=float(i)*0.25;
    rmax=max(rmax,sqrt(4.0-w*w)*D/(D-w));
  }
  float N=1.55/rmax;
  float e=(0.014+uCC*0.05)*(1.0+uMid*uReact*0.25);
  // Cheap reject: nothing lies outside the bounding sphere.
  float bs=length(p)-1.55-e*3.0;
  if(bs>0.3){ trap=0.5; return bs; }
  // The rotation, applied to the four basis vectors: the rotated vertex is then
  // just ±c0 ±c1 ±c2 ±c3, sixteen sums instead of sixteen matrix products.
  // xw is always on; yz at the golden ratio of it is the classic double
  // rotation (two orthogonal planes at incommensurate rates, so the motion never
  // repeats); the remaining four planes come in at the top of the dial.
  float k1=smoothstep(0.2,0.5,uIter), k2=smoothstep(0.55,0.95,uIter);
  vec4 c0=vec4(1.0,0.0,0.0,0.0), c1=vec4(0.0,1.0,0.0,0.0), c2=vec4(0.0,0.0,1.0,0.0), c3=vec4(0.0,0.0,0.0,1.0);
  mat2 r;
  r=rot(ph);                      c0.xw*=r; c1.xw*=r; c2.xw*=r; c3.xw*=r;
  r=rot(ph*0.618034*k1);          c0.yz*=r; c1.yz*=r; c2.yz*=r; c3.yz*=r;
  r=rot((ph*0.414+0.7)*k2);       c0.yw*=r; c1.yw*=r; c2.yw*=r; c3.yw*=r;
  r=rot((ph*0.293+1.9)*k2);       c0.zw*=r; c1.zw*=r; c2.zw*=r; c3.zw*=r;
  r=rot((ph*0.237)*k2);           c0.xy*=r; c1.xy*=r; c2.xy*=r; c3.xy*=r;
  // No vertex arrays. ANGLE guards every array index with a float clamp, so even
  // a fully unrolled loop indexes P[] at run time, and six inlined copies ran
  // FXC out of indexable registers (internal error, then two retries: ~70s).
  // Each corner is rebuilt where it is used instead, and the loops start at z0
  // so each compiles once rather than being unrolled at every map() site.
  int z0=min(0,int(abs(uTime)));
  float d=1e9, tw=0.0, h, si, sk;
  for(int i=z0;i<16;i++){
    vec4 vi=tessV(i,c0,c1,c2,c3,D,N,si);
    for(int j=z0;j<4;j++){
      int b=1<<j;
      if((i&b)!=0) continue;
      vec4 vk=tessV(i|b,c0,c1,c2,c3,D,N,sk);
      float de=tessSeg(p,vi.xyz,vk.xyz,e*si,e*sk,h);
      if(de<d){ d=de; tw=mix(vi.w,vk.w,h); }
    }
  }
  // Glaze. The 24 faces come in six orientations, one per pair of axes, four
  // faces each. Glaze adds orientations one at a time, starting with the three
  // that contain w — the frustum walls joining the inner cell to the outer one —
  // so the cells themselves stay open and the eye can still get inside.
  float gz=clamp(uCB,0.0,1.0);
  int nOr=int(ceil(gz*6.0-0.1));
  float t=e*0.30*(0.55+gz*0.45);
  for(int o=z0;o<6;o++){
    if(o>=nOr) break;
    // The two axes of orientation o, packed two bits each: (x,w) (y,w) (z,w)
    // (x,y) (x,z) (y,z). Shifts instead of a ?: chain, which ANGLE expands into
    // a ladder of branches.
    int A = 1<<((0x424>>(o*2))&3);
    int B = 1<<((0xA7F>>(o*2))&3);
    int m=15&~(A|B), lo=m&(-m), hi=m^lo;
    for(int q=z0;q<4;q++){
      int base = (q&1)*lo + (q>>1)*hi;
      vec4 v0=tessV(base,c0,c1,c2,c3,D,N,si), v1=tessV(base|A,c0,c1,c2,c3,D,N,si),
           v2=tessV(base|A|B,c0,c1,c2,c3,D,N,si), v3=tessV(base|B,c0,c1,c2,c3,D,N,si);
      float dq=tessQuad(p,v0.xyz,v1.xyz,v2.xyz,v3.xyz)-t;
      if(dq<d){ d=dq; tw=0.25*(v0.w+v1.w+v2.w+v3.w); }
    }
  }
  // w runs -2..2: far cell at one end of the palette, near cell at the other.
  trap=clamp(0.5+0.25*tw,0.0,1.0);
  return d*0.9;
}

// DNA (43). An endless field of double helices to fly through, like the
// Apollonian's space. Each helix is untwisted about its own axis (rotate xz by
// -k*y) so both backbones become straight round rods and every base pair a
// straight rod joining them; the twist stretches distances by sqrt(1+(kR)^2),
// so the result is divided by that to stay a safe bound. The helices run the
// full height of space on a staggered grid (alternate rows shifted half a
// cell), so one stands at the center and the line the camera looks down stays
// clear; each has its own phase and drift. Only the nearest helix is ever
// evaluated, one per step, which is what keeps the field affordable.
//
// Supercoiled: the way real DNA packs, each column of the field is the double
// helix coiled round an axis, that coil coiled again, and so on — a helix whose
// axis is a helix, Levels deep. See dnaCoil.
//   tw  pitch of every level (loose -> tight)  ca  groove (strand phase offset)
//   cb  field spacing (dense -> open)          cc  rod thickness
//   uIter supercoil levels (0..3)  ten base pairs a turn, as in B-DNA   bass: swell
//   high: base pairs light up                 beat: twist ripple down the strands
float dnaHash(float n){ return fract(sin(n*12.9898)*43758.5453); }
float dnaSeg(vec2 p, vec2 a, vec2 b){ vec2 pa=p-a, ba=b-a; float h=clamp(dot(pa,ba)/dot(ba,ba),0.0,1.0); return length(pa-ba*h); }
float dnaOne(vec3 p, float ph, float seed, out float trap, float tw, float ca, float cc){
  float pitch=mix(2.6,0.95,tw);
  float k=6.2831853/pitch;
  float R=0.52;
  float ripple=uBeat*uReact*0.55*sin(p.y*3.0-uTime*7.0+seed*6.0);
  vec3 q=p; q.xz*=rot(-k*p.y-ripple+ph);
  float stretch=sqrt(1.0+k*k*R*R);
  float ph2=3.14159265-(ca-0.5)*1.7;
  vec2 c1=vec2(R,0.0), c2=R*vec2(cos(ph2),sin(ph2));
  float rb=(0.075+clamp(cc,0.0,1.0)*0.07)*(1.0+uBass*uReact*0.25);
  float d=min(length(q.xz-c1),length(q.xz-c2))-rb; trap=0.12;
  // Base pairs: a rod from one backbone to the other at each step, sunk into
  // both, so every rung is joined at both ends. Its two halves take two
  // colors, the way a base pair is drawn.
  float npp=10.0;
  float sp=pitch/npp;
  float slot=floor(p.y/sp+0.5), y0=slot*sp;
  float rr=rb*0.42;
  float dr=length(vec2(dnaSeg(q.xz,c1,c2), p.y-y0))-rr;
  if(dr<d){
    d=dr;
    float pair=dnaHash(slot*1.7+seed*13.1);
    vec2 m=(c1+c2)*0.5; float side=dot(q.xz-m,c2-c1);
    trap=(pair<0.5?0.55:0.85)+(side<0.0?0.06:0.0);
    trap+=uHigh*uReact*0.3*step(0.6,dnaHash(slot+seed+floor(uTime*8.0)));
  }
  // Grain: the ridged texture of the reference, carried in the color index
  // only. Moving the surface itself cost six sines per step on every helix.
  { vec3 g=p*vec3(23.0,19.0,23.0); trap+=0.0275*sin(g.x+g.y*0.7)*sin(g.z-g.y*0.9); }
  return d/stretch;
}
// One column: Levels of supercoil round the y axis, the double helix at the
// bottom. Every level works in a frame where the structure below it runs up y
// with an outer radius of 0.65 — the double helix's own size — so the levels
// nest by one rule:
//  - untwist about y (rotate xz by -k*y), which straightens the coiled strand
//    into the line x=R, z=0;
//  - step into that strand's own frame. The untwist makes the metric
//    dx^2 + dy^2 + (dz + a*dy)^2 with a = kR, so the orthonormal frame at the
//    strand is (x-R, (s^2*y + a*z)/s, z/s), s = sqrt(1+a^2): exact at the
//    strand, a linear map everywhere, so the bound stays a bound;
//  - scale by 1/F so the child is again 0.65 across.
// R + 0.65F = 0.65 keeps every level inside its parent's envelope, and a point
// further than a margin outside it gets the plain cylinder distance and no
// deeper levels, so the cost is only paid near the surface. Each level gives
// up 30% of its step to cover the untwist's stretch off the strand. F is kept
// small next to the coil's bend (radius ~0.9 here against a strand 0.2 thick):
// the frame is exact only on the strand, and at 0.38 the inside of each bend
// squashed the rungs into ribbons.
float dnaCoil(vec3 p, float seed, out float trap, float tw, float ca, float cc){
  const float F=0.30, R=0.65*(1.0-F);
  int L=int(floor(clamp(uIter,0.0,1.0)*3.99));
  float P=mix(3.4,1.9,clamp(tw,0.0,1.0)), k=6.2831853/P, a=k*R, s=sqrt(1.0+a*a);
  float m=1.0, turn=0.0;
  for(int i=0;i<3;i++){
    if(i>=L) break;
    float env=length(p.xz)-0.65;
    if(env>0.2){ trap=0.3; return env*m; }
    float ph=seed*6.2831853+float(i)*1.7+uTime*0.07*uSpeed*float(i+1);
    vec3 q=p; q.xz*=rot(-k*p.y+ph);
    if(i==0) turn=floor(p.y/P);
    p=vec3(q.x-R, (s*s*p.y+a*q.z)/s, q.z/s)/F;
    m*=F*0.7;
  }
  float d=dnaOne(p, seed*6.2831853, seed, trap, tw, ca, cc)*m;
  // Successive turns of the outermost coil step through the palette a little,
  // so the coil reads as a coil from a distance.
  if(L>0) trap+=0.05*sin(turn*1.3);
  return d;
}
float dna(vec3 p, out float trap, float tw, float ca, float cb, float cc){
  p.xz*=rot(uTime*0.18*uSpeed*uSpin);
  p.y+=uTime*0.12*uSpeed;
  float C=mix(3.0,5.0,cb);
  float row=floor(p.z/C+0.5), off=mod(row,2.0)*C*0.5;
  vec2 cell=vec2(floor((p.x-off)/C+0.5), row);
  vec2 ctr=vec2(cell.x*C+off, row*C);
  // The center helix keeps phase 0, so the scene opens on the same strand.
  float h=(cell.x==0.0 && row==0.0) ? 0.0 : dnaHash(dot(cell,vec2(7.13,3.71))+1.3);
  vec3 lp=vec3(p.x-ctr.x, p.y+h*9.0, p.z-ctr.y);
  float d=dnaCoil(lp, h, trap, tw, ca, cc), df=d;
  // Only this cell's helix is evaluated. A neighbor's is at least as far as
  // the cell edge plus the clear gap on its side (half a cell less the helix
  // radius), so the step never exceeds that and cannot jump past one.
  vec2 e=abs(p.xz-ctr)-vec2(C*0.5);
  return min(df, -max(e.x,e.y)+C*0.5-0.75);
}

// World size of one pixel at the current march distance, set by render3 just
// before each map() call (0 = no limit). Scenes use it to stop iterating once
// the next level of detail would be smaller than a pixel.
float gLod=0.0;
// Romanesco (44): a head made only of florets, each floret the whole head
// again. The cone (base radius R, height H) is just the envelope the florets
// sit on; it is never drawn above the last level.
// Florets lie on a logarithmic spiral running into the apex: floret n stands
// at distance t_n = exp(-n/D) (as a fraction of the slant) from the tip, turned
// n * golden angle, with size c*t_n. Size shrinks in step with spacing, so they
// pack all the way up to the tip, and one step along the spiral is the head
// scaled by exp(-1/D): exactly self-similar, like the real plant. c is set so
// the florets overlap (fill 1.6 of the face).
// Nearest floret: in (log t, angle) the florets are the lattice n*(1, golden
// angle). Its shortest steps are two consecutive Fibonacci numbers, here fixed
// by D and the cone's slope, and they form a basis: the point is located in it
// and the four corners of its cell are the candidates.
// Florets are bulbs (a sphere tapering to a rounded point, iq's round cone), so
// no flat bases show. The head is mirrored at its base into a closed double
// head, so no base disc shows underneath either. Below the last level each head keeps only a core cone set
// in under its florets.
//   morph  floret size (fewer, bigger)   ca  head height   cb  droop
//   cc     growth: florets pour out of the apex
//   uIter  levels 1..3 (Detail is Fog on 3D)   bass: florets swell   beat: a pulse down the levels
float romCone(vec3 p, float R, float H){
  // Exact solid cone, base disc at y=0, tip at y=H (iq's capped cone, r2=0).
  float h=H*0.5;
  vec2 q=vec2(length(p.xz), p.y-h);
  vec2 k1=vec2(0.0,h), k2=vec2(-R,H);
  vec2 ca=vec2(q.x-min(q.x,(q.y<0.0)?R:0.0), abs(q.y)-h);
  vec2 cb=q-k1+k2*clamp(dot(k1-q,k2)/dot(k2,k2),0.0,1.0);
  float s=(cb.x<0.0 && ca.y<0.0)?-1.0:1.0;
  return s*sqrt(min(dot(ca,ca),dot(cb,cb)));
}
float romBulb(vec3 p, float r1, float r2, float y0, float y1){
  // Round cone: sphere r1 at y0 tapering to sphere r2 at y1.
  float h=y1-y0, b=min((r1-r2)/h,0.95), a=sqrt(1.0-b*b);
  vec2 q=vec2(length(p.xz), p.y-y0);
  float k=dot(q,vec2(-b,a));
  if(k<0.0) return length(q)-r1;
  if(k>a*h) return length(q-vec2(0.0,h))-r2;
  return dot(q,vec2(a,b))-r1;
}
float romanesco(vec3 p, out float trap){
  p.xz*=rot(uTime*0.06*uSpeed*uSpin);
  const float R=1.5, GA=2.3999632, LPHI=0.48121183, TAU=6.2831853;
  float H=mix(1.3,2.6,clamp(uCA,0.0,1.0));
  float Ls=sqrt(R*R+H*H), sa=R/Ls, LL=R*R+H*H;
  float D=mix(44.0,18.0,clamp(uMorph,0.0,1.0));
  float c=sqrt(3.2/(sa*D))*(1.0+uBass*uReact*0.1);
  float tilt=atan(R/H)+mix(0.0,0.3,clamp(uCB,0.0,1.0));
  float ct=cos(tilt), st=sin(tilt);
  float grow=fract(uTime*uSpeed*clamp(uCC,0.0,1.0)*0.15);
  int lv=1+int(floor(clamp(uIter,0.0,1.0)*2.99));
  // How far a floret and everything on it can stand off the envelope.
  float reach=c*(H+R)*1.2;
  // Lattice basis: the Fibonacci pair nearest 1.676*sqrt(D*sin(slope)).
  float k=max(floor(log(2.236068*1.676*sqrt(D*sa))/LPHI-0.5),2.0);
  float Fa=floor(exp(k*LPHI)/2.2360680+0.5), Fb=floor(exp((k+1.0)*LPHI)/2.2360680+0.5);
  float da=Fa*GA-TAU*floor(Fa*GA/TAU+0.5), db=Fb*GA-TAU*floor(Fb*GA/TAU+0.5);
  float det=Fa*db-Fb*da;
  // Mirrored at its base, so the underside is a second face of florets
  // instead of the cone's flat base disc: a closed head, centered.
  vec3 q=p; q.y=abs(q.y);
  float sc=1.0, d=1e9; trap=0.2;
  for(int L=0;L<4;L++){
    // The last level: a bulb.
    if(L>=lv){ d=min(d,romBulb(q,0.62*R,0.09*R,0.22*H,H-0.09*R)*sc); break; }
    float dc=romCone(q,R,H);
    // Well clear of the envelope no floret can be nearer than dc-reach. Only
    // taken with a margin: right at dc=reach that bound reaches zero, and the
    // march stopped on it as if it were a surface.
    if(dc>reach*1.5){ d=min(d,(dc-reach)*sc); break; }
    // The core, set in under the florets so it only shows down in the gaps.
    d=min(d,romCone(q,R*(1.0-0.25*c),H)*sc);
    // The nearest point on the envelope, as a (continuous) index along the spiral.
    float rho=length(q.xz), th=atan(q.z,q.x);
    float rf=clamp((rho*R-(q.y-H)*H)*R/LL,0.0,R);
    float u=-log(max(rf/R,1e-6))*D+grow, tg=th+grow*GA;
    vec2 ij0=floor(vec2(u*db-Fb*tg, Fa*tg-u*da)/det);
    float best=1e9; vec3 bq=q; float bs=1.0, bn=0.0;
    for(int m=0;m<4;m++){
      vec2 ij=ij0+vec2(float(m&1),float(m>>1));
      float n=ij.x*Fa+ij.y*Fb-grow;
      if(n<=-2.0) continue;
      float tn=exp(-n/D);
      // Growing, the outermost florets shrink away past the rim.
      float s=c*tn*clamp((n+2.0)*0.5,0.0,1.0)*(1.0+uBeat*uReact*0.15*sin(float(L)*2.0-uTime*6.0));
      // Up at the apex they get smaller than a pixel: the core stands in.
      if(s*sc*Ls<gLod*1.5) continue;
      float rn=R*tn, an=n*GA;
      float ca_=cos(an), sa_=sin(an);
      vec3 A=vec3(st*ca_,ct,st*sa_), Bx=vec3(ct*ca_,-st,ct*sa_), Bz=vec3(-sa_,0.0,ca_);
      vec3 dl=(q-vec3(rn*ca_,H*(1.0-tn),rn*sa_))/s;
      // Sunk into the parent so the bases stay hidden.
      vec3 ql=vec3(dot(dl,Bx),dot(dl,A)+0.3*H,dot(dl,Bz));
      float dd=romCone(ql,R,H)*s;
      if(dd<best){ best=dd; bq=ql; bs=s; bn=n; }
    }
    if(best>=1e8) break;
    trap=0.18+0.17*float(L+1)+0.08*fract(bn*0.618);
    q=bq; sc*=bs;
  }
  // Only the nearest floret is followed down a level; its neighbours' own
  // florets are left out, so the estimate is eased.
  return d*0.85;
}

// CubeKochMosely (42). A Menger cube lattice colored by the march itself. At
// every subdivision the cell the point falls in is recorded, and the trap is
// that CELL CENTER projected onto a sweep axis — not the hit point. So every
// face of a given cube receives one single trap value and the gradient lands on
// the lattice a cube at a time, in steps, instead of smearing continuously
// across each surface. Animating a phase against it then wipes the gradient
// through the whole structure, cube by cube.
// Hexagonal version: a hex prism subdivided by 3, with a hex tube bored down
// each cell and three slots cut across it along the hex edge directions.
float sdHex2(vec2 p,float r){
  const vec3 k=vec3(-0.8660254,0.5,0.5773503);
  p=abs(p.yx);
  p-=2.0*min(dot(k.xy,p),0.0)*k.xy;
  p-=vec2(clamp(p.x,-k.z*r,k.z*r),r);
  return length(p)*sign(p.y);
}
float cubeKM(vec3 p,out float trap){
  // Outer solid reads as a hexagon from every side: the vertical hex prism is
  // intersected with three horizontal hex prisms (one per pair of opposite
  // faces), so the side profile is a pointed hexagon rather than a rectangle.
  // Scaled by 0.86 so the points (y=±1.33) stay inside the standard 3D box.
  p/=0.86;
  const vec2 v1=vec2(0.0,1.0), v2=vec2(0.8660254,0.5), v3=vec2(-0.8660254,0.5);
  float d=sdHex2(p.xz,1.0);
  d=max(d,sdHex2(vec2(dot(p.xz,v1),p.y),1.1547));
  d=max(d,sdHex2(vec2(dot(p.xz,v2),p.y),1.1547));
  d=max(d,sdHex2(vec2(dot(p.xz,v3),p.y),1.1547));
  vec3 cen=vec3(0.0);
  float hole=clamp(1.0+uMorph*0.6+(uCA-0.5)*0.4,1.0,1.6);
  int lvl=int(clamp(3.0*fi()+clamp(uZoom,0.0,1.0)*1.8,1.0,6.0));
  const vec2 R=vec2(1.0,1.7320508), H=vec2(0.5,0.8660254);
  const vec2 n1=vec2(0.0,1.0), n2=vec2(0.8660254,0.5), n3=vec2(-0.8660254,0.5);
  float s=0.5;
  gLv=-1.0;
  for(int i=0;i<6;i++){
    if(i>=lvl) break;
    vec2 q=p.xz*s;
    vec2 ga=mod(q,R)-H, gb=mod(q-H,R)-H;
    vec2 g=dot(ga,ga)<dot(gb,gb)?ga:gb;
    float yc=floor(p.y*s+0.5), ly=p.y*s-yc;
    vec2 cxz=(q-g)/s;
    cen=vec3(cxz.x,yc/s,cxz.y);
    float hr=0.5/3.0*hole;
    float tube=sdHex2(g,hr);
    // Cross slots are hex tubes too: each one's cross-section, in the plane of
    // the slot's normal and the vertical, is a hexagon. They were square slabs
    // (|n·g| and |y| bounded separately), which cut square windows into every
    // side face.
    float sl=min(min(sdHex2(vec2(dot(g,n1),ly),hr),sdHex2(vec2(dot(g,n2),ly),hr)),sdHex2(vec2(dot(g,n3),ly),hr));
    float c=-min(tube,sl)/s;
    if(c>d){ d=c; gLv=float(i); }
    s*=3.0;
  }
  gLvN=float(lvl);
  vec3 ax=normalize(vec3(cos(uCC*6.28318),0.55,sin(uCC*6.28318)));
  trap=clamp(0.5+0.5*dot(cen,ax),0.0,1.0);
  return d*0.86;
}

// Amazing Surf wrapped onto an icosahedron (31). The fractal is a slab:
// structure spreads through its xy plane and has finite thickness in z. The
// slab is laid round the solid the way it was laid round a sphere: the two
// plane axes become the sphere's angles, so the surf keeps its organic cells,
// which grow and shrink as they flow over the surface. Only the thickness axis
// changed: it is no longer distance from a sphere but from the icosahedron
// (sdIco), so the shell lies flat on 20 triangular faces and creases at the
// edges.
//
//   model x = azimuth * k,   model y = (polar - PI/2) * k,   model z = sdIco
//
// k is chosen so a full turn of azimuth spans a whole number of the fold's
// own period (the xy fold at +-fo repeats every 4*fo). The angular remap
// stretches space: one world unit along the azimuth covers k/(r*sin(polar))
// of model space, so the estimate is divided by the largest local stretch;
// sin() is floored so the poles, where the mapping is singular, do not stall
// the march. sdIco is itself a distance bound, so the z axis adds no stretch.
//
// GDF icosahedron: abs(p) against four normals gives all 20 faces. Inradius R
// is set so the solid spans the Mandelbulb's 2.06 box.
float sdIco(vec3 p, float R){
  vec3 a=abs(p);
  float d=dot(a,vec3(0.57735027));
  d=max(d,dot(a,vec3(0.0,0.35682209,0.93417236)));
  d=max(d,dot(a,vec3(0.35682209,0.93417236,0.0)));
  d=max(d,dot(a,vec3(0.93417236,0.0,0.35682209)));
  return d-R;
}
// pa sets the angles (the surf pattern), z is the depth below the solid.
float surfShell(vec3 pa, float z, float sc, float fo, float mr, int N, out float lbo, out float lvo){
  float kk=3.0*(4.0*fo)/6.2831853;
  float rr=max(length(pa),1e-4);
  // Azimuth mirror-folded into thirds of a turn. Past about a quarter turn
  // from the seam the surf's orbit escapes and the sheet vanishes (the open
  // side the sphere hid with its inner shell); folded, the surf only ever
  // sees the third where the sheet exists. The surf is mirror-symmetric in x,
  // so the fold leaves no seam.
  float th=atan(pa.z,pa.x);
  const float TP=2.0943951;   // a third of a turn
  th=abs(mod(th+TP*0.5,TP)-TP*0.5);
  float sph=clamp(pa.y/rr,-1.0,1.0);
  float phi=acos(sph);
  vec3 q=vec3(th*kk, (phi-1.5707963)*kk, z);
  float dr=1.0, lb=1e9; lvo=0.0;
  for(int i=0;i<22;i++){
    if(i>=N) break;
    q.xy=2.0*clamp(q.xy,-fo,fo)-q.xy;          // plane fold on xy only
    float r2=dot(q,q);
    if(r2<lb){ lb=r2; lvo=float(i); }
    if(r2<mr){ float s=1.0/mr; q*=s; dr*=s; }   // conditional sphere fold
    else if(r2<1.0){ float s=1.0/r2; q*=s; dr*=s; }
    q=q*sc+vec3(0.0,0.0,(uCC-0.5)*0.3); dr=dr*sc+1.0;
  }
  lbo=lb;
  float dm=length(q)/abs(dr);
  float stretch=max(1.0, kk/(rr*max(sin(phi),0.30)));
  return dm/stretch*0.8;
}

// Sky Island (53). A disc of fBm terrain floating in the void: a height field
// on top, a jagged rock cone underneath, clipped to a ragged rim. Peaks
// (Morph) scales the relief, Ridges (Cst A) blends smooth noise into ridged
// noise (1-|2n-1|)^2, the knife-edge crests of eroded ranges; Water (Cst B)
// floods the hollows as flat lakes; Erosion (Cst C) warps the domain so the
// ranges bend and braid. Octaves stop at the pixel (gLod), so distant slopes
// render smooth instead of as speckle. The field is not a true distance (a
// height field's slope can be steep), so the step is scaled to stay safe.
float island(vec3 p,out float trap){
  vec2 x=p.xz;
  float r=length(x);
  vec2 wv=vec2(noise(x*1.7+3.1),noise(x*1.7-5.3))-0.5;
  x+=wv*uCC*0.8;
  float f=3.1, a=0.5, h=0.0, an=0.0;
  int N=int(clamp(2.6*fi()+1.0,3.0,7.0));
  mat2 m2=mat2(0.8,-0.6,0.6,0.8);
  vec2 q=x*f+vec2(4.7,1.3);
  for(int i=0;i<7;i++){
    if(i>=N) break;
    if(gLod>0.0 && i>1 && gLod*f>0.3) break;
    float n=noise(q);
    float rn=1.0-abs(n*2.0-1.0); rn*=rn;
    h+=a*mix(n,rn,uCA); an+=a;
    q=m2*q*2.03+vec2(1.7,9.2); f*=2.03; a*=0.5;
  }
  h/=max(an,1e-4);
  // Raised to a power: sharp peaks over broad flat valleys, where lakes pool.
  h=pow(clamp(h,0.0,1.0),1.7);
  float rim=0.86+0.14*noise(x*2.6+7.0);
  float fall=clamp(1.0-r/rim,0.0,1.0);
  float shape=smoothstep(0.0,0.32,fall);
  float peaks=mix(0.18,0.8,uMorph)*(1.0+uBass*uReact*0.12);
  float top=0.02+(h-0.22)*peaks*shape-(1.0-shape)*0.08;
  // Lakes only inside the rim, so water never sheets off the edge.
  // The water line is a terrain height (h below hw floods), on the full-height
  // plateau only: past the shoulder the ground falls away to the rim and a
  // level set there would be a moat, not lakes.
  float inl=step(0.4,fall);
  float wl=0.02+(mix(0.03,0.3,uCB)-0.22)*peaks;
  float lake=inl*step(top,wl);
  top=max(top,mix(top,wl,inl));
  float bot=-0.1-0.9*pow(fall,0.75)*(0.75+0.5*noise(x*4.3))-0.08*noise(x*11.0)*fall;
  float d=max(p.y-top,bot-p.y);
  d=max(d,r-rim);
  // Value steps on one hue: underside darkest, rock and grass climbing toward
  // the accent with height, lakes half a palette period off as the complement.
  float ht=clamp((p.y+0.25)/0.9,0.0,1.0);
  trap=p.y<bot+0.02 ? 0.02*fall : 0.04+0.12*ht;
  if(lake>0.5 && p.y>wl-0.03) trap=0.19;
  gLv=floor(ht*4.0); gLvN=4.0;
  return d*0.42;
}
// Uncapped distance from the last map() call. With Repeat on, map() caps the
// step at each cell wall; glow measured on the capped value lit every wall and
// drew the cell grid into the fog.
float gDR=1e9;
float map(vec3 p,out float trap){
  trap=0.0; gLv=0.0; gLvN=0.0;
  if(uMode==0){
    return bulb(p, mix(3.0,11.0,uMorph)+(uCA-0.5)*4.0+uMid*uReact*2.4, trap);
  } else if(uMode==12){
    p.xz*=rot(uTime*0.05*uSpeed*uSpin);
    return mandelbox(p,trap);
  } else if(uMode==13){
    p.xy*=rot(uTime*0.04*uSpeed*uSpin);
    return kleinian(p,trap);
  } else if(uMode==14){
    p.xz*=rot(uTime*0.08*uSpeed*uSpin);
    return juliabulb(p,trap);
  } else if(uMode==15){
    trap=clamp(length(p)*0.4,0.0,1.0);
    return octa(p, uTime*0.07*uSpeed*uSpin+uMid*uReact*0.5);
  } else if(uMode==16){
    p.yz*=rot(uTime*0.06*uSpeed*uSpin);
    return hybrid(p,trap);
  } else if(uMode==30){
    p.xz*=rot(uTime*0.04*uSpeed*uSpin);
    vec3 cs=vec3(0.92,0.92,1.1)+(uCA-0.5)*vec3(0.12,0.12,0.24);
    float kk=0.24+(uCB-0.5)*0.2, df=1.0, r2=1.0, lb=1e9;
    int N=int(clamp(7.0*fi(),2.0,16.0));
    for(int i=0;i<16;i++){
      if(i>=N) break;
      p=2.0*clamp(p,-cs,cs)-p;
      r2=dot(p,p);
      if(r2<lb){ lb=r2; gLv=float(i); }
      float s=max(kk/max(r2,1e-4),1.0);
      p*=s; df*=s;
    }
    gLvN=float(N);
    float rxy=length(p.xy);
    trap=clamp(r2*0.22,0.0,1.0);
    return max(rxy-0.92, abs(rxy*p.z)/max(length(p),1e-4))/df;
  } else if(uMode==31){
    // Amazing Surf on an icosahedron (see surfShell). The sphere fold cuts
    // windows through the shell, so a second shell of the same surf sits just
    // inside it, its pattern turned so its poles lie on the outer shell's
    // equator and shifted half a fold, so its structure falls where the outer
    // one has windows. Both take their depth from the same icosahedron, so
    // the solid keeps one clean outline.
    p.xz*=rot(uTime*0.03*uSpeed*uSpin);
    float sc=1.5+uMorph*0.6+(uCA-0.5)*0.4;
    float fo=1.0+(uCB-0.5)*0.5;
    float mr=0.5+(uCC-0.5)*0.4;
    int N=int(clamp(9.0*fi(),2.0,22.0));
    gLvN=float(N);
    float lbA, lvA, lbB, lvB;
    float dA=surfShell(p, sdIco(p,0.963), sc,fo,mr,N,lbA,lvA);
    vec3 p2=vec3(p.x,p.z,-p.y);
    p2.xz*=rot(1.0471976);   // half a fold: the period is a third of a turn
    float dB=surfShell(p2, sdIco(p,0.853), sc,fo,mr,N,lbB,lvB);
    // Closest approach of the orbit (lb), of whichever shell is nearer.
    if(dA<=dB){ trap=sqrt(lbA); gLv=lvA; return dA; }
    trap=sqrt(lbB); gLv=lvB; return dB;
  } else if(uMode==32){
    float sc=1.85+(uCA-0.5)*0.35;
    float a=uTime*0.05*uSpeed+(uCB-0.5)*3.0+uMid*uReact*0.8;
    float r=1.0; int it=0; float tq=1e9;
    int N=int(clamp(10.0*fi(),2.0,24.0));
    for(int i=0;i<24;i++){
      if(i>=N) break;
      p.xz*=rot(a*0.12);
      if(p.x+p.y<0.0) p.xy=-p.yx;
      if(p.x+p.z<0.0) p.xz=-p.zx;
      if(p.y+p.z<0.0) p.zy=-p.yz;
      p=p*sc-vec3(sc-1.0);
      r*=sc; it=i;
      tq=min(tq,dot(p,p));
    }
    // Closest approach of the orbit. The iteration count it used before is the
    // same at every point, so the scene was one flat color.
    trap=sqrt(tq);
    return (length(p)-1.1)/r;
  } else if(uMode==33){
    float a=uTime*0.05*uSpeed+(uCB-0.5)*2.5;
    float sz=(1.25+(uCC-0.5)*0.3)*(1.0+clamp(uZoom,0.0,1.0)*1.6);   // outer cube grows with zoom, so its face is never the frame edge
    float d=max(abs(p.x),max(abs(p.y),abs(p.z)))-sz;
    float s=1.0, sc=3.0+(uCA-0.5)*0.5;
    int N=int(clamp(4.5*fi(),1.0,10.0));
    gLv=-1.0;
    for(int i=0;i<10;i++){
      if(i>=N) break;
      p.xz*=rot(a*0.17); p.xy*=rot(a*0.11);
      vec3 q=mod(p*s,2.0)-1.0;
      s*=sc;
      vec3 rr=abs(1.0-3.0*abs(q));
      float c=(min(min(max(rr.x,rr.y),max(rr.y,rr.z)),max(rr.z,rr.x))-1.0)/s;
      if(c>d){ d=c; gLv=float(i); }
    }
    gLvN=float(N);
    trap=clamp(length(p)*0.3,0.0,1.0);
    return d;
  } else if(uMode==34){
    p.xz*=rot(uTime*0.06*uSpeed*uSpin);
    p.yz*=rot(uTime*0.04*uSpeed*uSpin);
    // Gyroid: sin x cos y + sin y cos z + sin z cos x = t. A minimal surface,
    // infinitely periodic, hollowed into a shell of finite thickness and
    // clipped to a ball so the raymarcher has something bounded to hit.
    float sf=1.7+uCA*2.6;
    vec3 q=p*sf;
    float g=sin(q.x)*cos(q.y)+sin(q.y)*cos(q.z)+sin(q.z)*cos(q.x);
    float t=(uMorph-0.5)*1.5+uBass*uReact*0.35;
    float thick=0.10+uCB*0.45;
    float shell=(abs(g-t)-thick)/(sf*1.9);
    trap=clamp(0.5+0.5*g,0.0,1.0);
    // Ball grows with zoom. Fixed, it was the silhouette you saw rather than the
    // surface: a black-edged disc cutting the frame the moment the framing was
    // wide enough to contain it. Scaled by zoom the bound stays outside the
    // view at every depth.
    return max(shell, length(p)-(1.5+uCC*1.4)*(1.0+clamp(uZoom,0.0,1.0)*2.2));
  } else if(uMode==35){
    p.xz*=rot(uTime*0.045*uSpeed*uSpin);
    float sc=2.0+uMorph*0.7+(uCA-0.5)*0.5;
    // Closest approach (min r2), started high: started at 1.0 it never moved,
    // since the folded orbit stays outside the unit ball. One flat color.
    float dr=1.0; trap=1e9;
    // Spudsville: base iteration count lowered (8 -> 6), and detail stops at the
    // pixel: once a fold's features (about 1/dr) fall below one pixel the loop
    // ends, so distant structure renders smooth instead of as speckle.
    // Scene parameters are global (not per preset), so the calm look is set
    // here: mid Iter gives 3 folds (was 11), top of the slider 7 and mid Cst B gives the softer
    // inversion that used to sit at a quarter.
    int N=int(clamp(2.6*fi(),2.0,18.0));
    for(int i=0;i<18;i++){
      if(i>=N) break;
      if(gLod>0.0 && i>1 && dr*gLod>0.45) break;
      p=clamp(p,-1.0,1.0)*2.0-p;
      float r2=max(dot(p,p),1e-6);
      float k=clamp((1.1+(uCB*0.5-0.5)*0.4)/r2, 0.55, 1.7);
      p*=k; dr*=k;
      p=p*sc+vec3(0.6,0.35,0.4)*(uCC-0.3);
      dr=dr*abs(sc)+1.0;
      if(r2<trap){ trap=r2; gLv=float(i); }
    }
    gLvN=float(N);
    trap=sqrt(trap);
    return (length(p)-2.0)/abs(dr);
  } else if(uMode==36){
    p.xy*=rot(uTime*0.05*uSpeed*uSpin);
    vec4 z=vec4(0.0), qc=vec4(p,(uCA-0.5)*0.7);
    // The 4D slice. p fills three components and the fourth is the constant that
    // chooses WHICH 3D slice of the quaternion Mandelbrot you are looking at —
    // Cst A moved it, and Cst B had nothing at all on this scene. Giving w a
    // second term is the honest place for it: the pair together sweep the slice
    // through the 4D body, and small changes in w reshape the solid in a way no
    // amount of pre-transform mimics. Centered so 0.5 is the old single-term value.
    qc.w += (uCB-0.5)*0.5;
    // z starts at the origin for a Mandelbrot; leaving that alone keeps the
    // family what it is.
    float dr=1.0, r=0.0; trap=1e9;
    int N=int(clamp((10.0+uZoom*6.0)*fi(),3.0,34.0));
    for(int i=0;i<36;i++){
      if(i>=N) break;
      r=length(z); gLv=float(i); if(r>3.2) break;
      dr=2.0*r*dr+1.0;
      z=vec4(z.x*z.x-dot(z.yzw,z.yzw), 2.0*z.x*z.yzw)+qc;
      // From the second point on: z starts at the origin, so counting it made
      // the closest approach 0 everywhere and the scene one flat color.
      if(i>0) trap=min(trap,r);
    }
    if(trap>1e8) trap=r;
    // Escape count, counted inward-first as the Mandelbulb.
    gLvN=float(N-2); gLv=max(gLvN-1.0-(gLv-2.0),0.0);
    return 0.5*log(max(r,1e-6))*r/max(dr,1e-6);
  } else if(uMode==1){
    p.xz*=rot(uTime*0.12*uSpeed*uSpin); p.yz*=rot(uTime*0.07*uSpeed*uSpin);
    trap=clamp(length(p)*0.42,0.0,1.0);
    float sc=0.85+uMorph*0.35+(uCA-0.5)*0.3;
    return menger(p/sc)*sc;
  } else if(uMode==2){
    float dI=ifs(p+vec3(1.0,0.92,1.08)*(1.0+(uCB-0.5)*0.55), 0.2+sin(uTime*0.09*uSpeed*uSpin)*0.18+(uCA-0.5)*0.3, 1.6+uMorph*0.45+(uCC-0.5)*0.3);
    trap=gIfsT;
    return dI;
  } else if(uMode==3){
    p.xz*=rot(uTime*0.05*uSpeed*uSpin);
    return apollonian(p,trap);
  } else if(uMode==4){
    p.xy*=rot(uTime*0.07*uSpeed*uSpin);
    float d=qjulia(p,trap);
    trap=clamp(sqrt(trap)*0.9,0.0,1.0);
    return d;
  } else if(uMode==41){
    p.xz*=rot(uTime*0.03*uSpeed*uSpin);
    p.yz*=rot(uTime*0.02*uSpeed*uSpin);
    return tessFrac(p,trap);
  } else if(uMode==43){
    return dna(p,trap,uMorph,uCA,uCB,uCC);
  } else if(uMode==44){
    return romanesco(p,trap);
  } else if(uMode==45){
    // A corner of the box toward the camera: the middle of a face is a hollow
    // recess, the arcades and ornament gather on the edges and corners.
    p.xz*=rot(uTime*0.03*uSpeed*uSpin);
    p.yz*=rot(0.6155); p.xz*=rot(0.7854);
    return cathedral(p,trap);
  } else if(uMode==53){
    // Tipped a little toward the camera so the default orbit looks down
    // across the ranges rather than edge-on at the rim.
    p.xz*=rot(uTime*0.035*uSpeed*uSpin);
    p.yz*=rot(0.34);
    p.y+=0.02;
    return island(p,trap);
  } else if(uMode==42){
    p.xz*=rot(uTime*0.035*uSpeed*uSpin);
    p.yz*=rot(uTime*0.022*uSpeed*uSpin);
    return cubeKM(p,trap);
  } else {
    trap=clamp(length(p)*0.36,0.0,1.0);
    return sierp(p, uTime*uSpeed+uMid*uReact*3.0+(uCA-0.5)*8.0);
  }
}
// Normals as a loop the compiler cannot unroll (NZERO is 0 at run time but not
// provably so), so map() is inlined ONCE here instead of six times. On Windows'
// D3D11 compiler every inlined copy of the estimator multiplied link time.
vec3 nrm(vec3 p){float t;float h=max(0.0012*exp2(-clamp(uZoom,0.0,1.0)*6.0), 2.5e-5);
#define NZERO min(0,int(abs(uTime)))
  vec3 n=vec3(0.0);
  for(int i=NZERO;i<4;i++){
    vec3 e=0.5773*(2.0*vec3(float(((i+3)>>1)&1),float((i>>1)&1),float(i&1))-1.0);
    n+=e*map(p+e*h,t);
  }
  return normalize(n);}

// Studio environment for the glass material: a dark room with two soft light
// bars and a floor bounce, sampled by reflected and refracted rays. Nothing
// reads as mirror without something to mirror, and a lattice reflecting only
// itself goes black — so the room is what the surfaces actually show.
// Palette values that depend only on uniforms, evaluated ONCE per pixel in a
// single loop. pal() is a 16-way branch with ramps, and every call site is a
// full inlined copy of it: the glass/IOR path alone had 21 of them through
// envCol(), which was most of a 3D program's compile time. Same values, one copy.
vec3 gP[13];
void palPre(){
  // One pal() call site in a loop (one inlined copy); the per-slot argument is
  // picked by a select chain instead of an array, which some drivers reject.
  for(int k=min(0,int(abs(uTime)));k<13;k++){
    // gP[13] terms: 0=0.10+uHigh*0.18 1=0.62+uBass*0.12 2=0.48 3=0.42 4=uTxtHue 5=uTxtHue+0.12 6=0.30+uHigh*0.3 7=0.55+uHigh*0.25 8=0.4+uHigh*0.4 9=0.55+uHigh*0.2 10=0.62+uBass*0.1 11=0.15+uBass*0.3 12=0.6
    gP[k]=pal(k==0?(0.10+uHigh*0.18):k==1?(0.62+uBass*0.12):k==2?(0.48):k==3?(0.42):k==4?(uTxtHue):k==5?(uTxtHue+0.12):k==6?(0.30+uHigh*0.3):k==7?(0.55+uHigh*0.25):k==8?(0.4+uHigh*0.4):k==9?(0.55+uHigh*0.2):k==10?(0.62+uBass*0.1):k==11?(0.15+uBass*0.3):0.6);
  }
}
vec3 envCol(vec3 d){
  float up=clamp(d.y*0.5+0.5,0.0,1.0);
  vec3 c=mix(vec3(0.014,0.017,0.028), vec3(0.062,0.080,0.120), up);
  c+=gP[0]*pow(clamp(dot(d,normalize(vec3(0.6,0.75,-0.5))),0.0,1.0),22.0)*2.4;
  c+=gP[1]*pow(clamp(dot(d,normalize(vec3(-0.7,0.35,0.6))),0.0,1.0),11.0)*1.2;
  c+=gP[2]*pow(clamp(-d.y,0.0,1.0),6.0)*0.22;
  return c;
}
// Secondary ray for the glass pass. Same estimator, short budget, fixed eps:
// the frames seen through and reflected in the outer frames are a real second
// hit on the same lattice, which is what gives the depth a fake cannot.
vec3 rayCol(vec3 ro,vec3 rd,float far,int budget){
  float d=0.02, tr=0.0; bool h=false; vec3 p=ro;
  for(int i=NZERO;i<30;i++){
    if(i>=budget) break;
    p=ro+rd*d;
    float hh=map(p,tr);
    // Inside the glass. The refracted ray starts under the surface it just
    // crossed, so it has to be walked out of the solid before anything counts
    // as a hit — without this every pane returned its own back face and read as
    // an opaque sheet.
    if(hh<0.0){ d+=max(-hh,0.006)+0.004; continue; }
    if(hh<0.0018){ h=true; break; }
    d+=hh*0.8;
    if(d>far) break;
  }
  if(!h) return envCol(rd);
  vec3 n2=nrm(p);
  vec3 l=normalize(vec3(0.7,0.9,-0.6));
  float df=clamp(dot(n2,l),0.0,1.0);
  float fr2=pow(1.0-clamp(dot(n2,-rd),0.0,1.0),3.0);
  vec3 b2=pal(tr*2.6+d*0.14+uHigh*0.2);
  return (b2*(0.10+0.85*df)+fr2*gP[3]*0.8)*exp(-d*0.28);
}

// Tap target color, taken from the scene's own palette (the slot its glow
// uses) at full brightness, so the highlight reads as part of the scene.
vec3 tgtCol(){ vec3 c=pal(0.15); c=c/max(max(c.r,c.g),max(c.b,0.05)); return mix(c,vec3(1.0),0.15); }
vec3 render3(vec2 uv){
  if(uCamProbe>0.5){
    if(int(gl_FragCoord.x)==25){ gProbeC=vec4(tgtCol(),1.0); return vec3(0.0); }
    // One map() call site for both probe kinds: every call site is a full
    // inlined copy of the estimator, and compile time scales with the count.
    int px=int(gl_FragCoord.x); float tq=0.0, v=0.0;
    vec3 po=uCamPos, dv=uCamF; bool pt=px<7, cav=CAVE_ON, rk=false;
    vec3 o=vec3(0.0);
    if(pt){
      o=px==0?vec3(0.0):px==1?vec3(1,0,0):px==2?vec3(-1,0,0):px==3?vec3(0,1,0):px==4?vec3(0,-1,0):px==5?vec3(0,0,1):vec3(0,0,-1);
      // Cave: the flipped field says nothing about distance in the open, so
      // the axis pixels march rays along the axes instead (the host takes the
      // nearest wall and its side from them). Eye in rock: they fall back to
      // field samples one offset away, for the gradient that leads out.
      if(cav) dv=o; else po=uCamPos+o*uCamScale*0.15;
    } else {
      int k=px-7;
      // pixel 24: the tapped ray, for travel-to-point. length(uCamTap)-1 is
      // where this round starts along it; the host chains rounds.
      if(k==17) dv=normalize(uCamTap);
      else if(k>0){ int j=k-1; float ang=j<8?0.45:0.95; float a=float(j<8?j:j-8)*0.7853982;
        vec3 ax=normalize(-sin(a)*uCamR+cos(a)*uCamU); dv=uCamF*cos(ang)+cross(ax,uCamF)*sin(ang); }
    }
    // Same 40-step loop as before for every pixel: a longer constant bound is
    // unrolled by some Windows drivers and multiplied the compile time.
    bool tp=px==24; float maxL=uCamScale*(tp?400.0:40.0), t=tp?max(length(uCamTap)-1.0,0.0):0.0; bool cv=false;
    for(int s=NZERO;s<40;s++){ float h=map(po+dv*t,tq);
      if(pt&&cav&&px>0){ if(rk){ t=h; cv=true; break; } if(s==0&&h<0.0){ rk=true; po+=o*uCamScale*0.15; continue; } }
      else if(pt){ t=h; cv=true; break; }
      if(cav){ if(h<0.0){ cv=true; break; } t+=max(h,t*0.05+uCamScale*0.15); if(t>maxL){t=maxL;cv=true;break;} continue; }
      if(h<(tp?max(t,uCamScale)*0.0015:maxL*0.003)){ cv=true; break; } t+=h*(tp?0.9:0.8); if(t>maxL){t=maxL;cv=true;break;} }
    v=(tp&&!cv)?-max(t,1e-9):t;
    gProbe=vec4(v,0.0,0.0,0.0); return vec3(0.0);
  }
  palPre();
  bool fc=FC_ON;
  // Blend weight into the flying views, 0..1, carried in uCamMode's fraction
  // above 1 (host ramps it). At 0 every fly-specific scale below equals the
  // orbit's, so entering or leaving Fly/Surface never changes the frame.
  float cw=fc?clamp(uCamMode-1.0,0.0,1.0):0.0;
  float t=uTime*uSpeed;
  float ex=clamp(uZoom,0.0,1.0)*9.0;
  // Framing. Every scene used to carry its own near AND far distance, tuned by
  // eye, and the RATIO between them ran from 2.9 to 9 — so the same move of the
  // zoom slider filled the frame in one scene and barely changed another, and
  // no two scenes occupied the same share of the screen at the same setting.
  //
  // Now each scene declares one number only: dFar, the framing distance for its
  // own size (a bigger fractal simply sits further back). The near end is that
  // distance divided by ONE shared zoom range, so screen coverage tracks the
  // slider identically everywhere and the scenes are directly comparable.
  //
  // These numbers are measured, not judged by eye. Each scene was rendered at
  // ITS OWN shipped defaults — its own zoom, morph, detail and c-parameters,
  // with audio and camera drift zeroed — and the share of the frame carrying
  // the object rather than the backdrop was counted off the rendered pixels.
  // That share ran from 0.08 to 0.77, a factor of nine, which is why some
  // scenes arrived as a speck and others overflowed the frame.
  //
  // Apparent area falls off as the square of distance, so each distance is
  // scaled by sqrt(measured / target) to bring every scene to the same share
  // (0.48 — the Mandelbulb's own share, so that scene is the ruler and every
  // other one is brought to it rather than all of them to a median). One guard
  // on that: no scene moves closer than 0.40x its old distance, which only the
  // sparsest (Pseudo-Klein) now reaches.
  //
  // Mandelbulb and Menger had no entry at all and were sharing the fallback,
  // which is most of why those two never matched anything.
  // Each scene's distance is scaled by ITS OWN error, not by a constant:
  // dfar_new = dfar_old * (share_measured / 0.48). A single multiplier applied
  // to the whole table — which is what this was — zooms the set uniformly and
  // leaves every scene exactly as mismatched as before.
  //
  // Mandelbulb is the ruler and keeps its original 4.85 untouched.
  //
  // FLOOR at 0.45x the old distance, and it bites on four scenes. The sparse
  // ones (Pseudo-Klein 0.08, Gyroid 0.12, mode 4 at 0.13, mode 14 at 0.14)
  // would need the eye at a third of its current distance or nearer to fill
  // the same share, which parks the camera inside the geometry — the fractal
  // stops reading as an object and becomes a wall. Those four are knowingly
  // left smaller than the reference; matching them properly means rescaling
  // their distance estimators, not moving the camera, and that changes what
  // the scenes look like rather than just how they are framed.
  float dfar;
  if(uMode==0){dfar=4.85;}        // 0.48 — the reference, unchanged
  else if(uMode==1){dfar=2.78;}   // 0.33 -> 0.48
  else if(uMode==2){dfar=7.38;}   // 0.52, was slightly too big
  else if(uMode==3){dfar=3.28;}   // 0.49, already almost right
  else if(uMode==4){dfar=1.05;}   // 0.13, floored
  else if(uMode==5){dfar=12.01;}  // 0.77, the largest — pushed well back
  else if(uMode==12){dfar=3.09;}  // 0.31
  else if(uMode==13){dfar=1.68;}  // 0.24
  else if(uMode==14){dfar=1.15;}  // 0.14, floored
  else if(uMode==15){dfar=8.15;}  // 0.64
  else if(uMode==16){dfar=7.17;}  // 0.43
  else if(uMode==30){dfar=1.24;}  // 0.08, floored — stays undersized
  else if(uMode==31){dfar=6.64;}  // 0.56
  else if(uMode==32){dfar=8.61;}  // 0.63
  else if(uMode==33){dfar=3.03;}  // 0.33
  else if(uMode==34){dfar=1.09;}  // 0.12, floored — stays undersized
  else if(uMode==35){dfar=5.89;}  // 0.53
  else if(uMode==36){dfar=1.42;}  // 0.20, floored
  else if(uMode==41){dfar=9.11;}  // 0.69
  else if(uMode==42){dfar=4.29;}  // 0.42
  else if(uMode==43){dfar=7.2;}   // DNA field: the center helix whole, the field behind it
  else if(uMode==44){dfar=9.6;}   // Romanesco: the whole head in frame
  else if(uMode==45){dfar=9.0;}   // Cathedral: the whole box at zoom 0, the arcades by default
  else if(uMode==53){dfar=5.2;}   // Sky Island: the whole disc, rim to rim
  else {dfar=4.85;}
#ifdef NORM3D
  // Every bounded object is normalized to the Mandelbulb's box (see _NORM), so
  // they all take the Mandelbulb's framing distance.
  dfar=4.85;
#endif
  const float ZRANGE=10.0;                // far distance / near distance
  // No low-end term on the camera distance. Pulling the eye in on every kick
  // and letting it fall back out is the "everything pulsates" the whole set had
  // Camera breath on the low end, gated on the strobe: with strobe on the frame
  // pumps with the kick, with strobe killed the geometry sits still and the beat
  // reads only through color and bloom.
  // The tesseract is the one scene you can fly INTO: the shared range stops at
  // a fifth of the framing distance, which parks the eye just outside the outer
  // cube. A much longer range lets the zoom carry the camera through the panes
  // and down into the corner cells, which is where the nesting reads.
  float zr = (uMode==41)?52.0:((uMode==45)?40.0:ZRANGE);
  float dist=dfar*(1.0/zr+(1.0-1.0/zr)*exp2(-ex))-uBass*uReact*uStrobe*0.06;
  // The Mandelbulb's framing distance at its default zoom, so Size keeps the
  // value it always had there and every other scene is brought to match it.
  // Tracks that scene's dfar, which is back at its original 4.85.
  gTxtK=max(dist,0.05)/0.80;
  vec3 ro=vec3(0.0,0.0,-dist);
  float ay=t*0.16*uCamAuto*uSpin+uJump+uCamYaw, ax=sin(t*0.11)*0.55*uCamAuto*abs(uSpin)+uCamPitch;
  // Viewer-relative orbit. Pitch is applied FIRST, about the camera's own right
  // axis, and yaw second — and the up vector is carried through both rotations
  // instead of being pinned to world +y. Pinning it had two consequences the
  // pad made obvious: yawing after a pitch rotated the eye in the world y-z
  // plane, so once the view had turned a quarter of the way round the up/down
  // stick rolled the image instead of tipping it; and at the poles
  // cross(worldUp,f) collapsed, taking the frame's basis and the subject with
  // it. Carrying the up vector keeps the basis well conditioned through the
  // pole, so a vertical spin passes over the top and comes back the far side.
  vec3 cup=vec3(0.0,1.0,0.0);
  ro.yz*=rot(ax); cup.yz*=rot(ax);
  ro.xz*=rot(ay); cup.xz*=rot(ay);
  // Roll: the third axis. Yaw and pitch alone can only tumble the object about
  // axes that lie in the screen plane's horizontal and vertical; spinning the up
  // vector about the view direction adds the missing one, and combined with a
  // little pitch or yaw it puts the tumble axis on either diagonal.
  if(abs(uCamRoll)>1e-5){
    vec3 fw=normalize(-ro);
    vec3 rt=normalize(cross(cup,fw));
    cup=normalize(cup*cos(uCamRoll)+rt*sin(uCamRoll));
  }
  vec3 f=normalize(-ro), r=normalize(cross(cup,f)), u=cross(f,r);
  ro+=uOrbit;
  // Camera pan. Translating the eye along its own right/up axes without
  // touching the look direction is a true dolly across the subject, so the 3D
  // families get the same travel the 2D and canvas scenes have.
  // Containment: the dolly is limited so the subject's center projects inside an
  // ellipse at 85% of the frame. A center inside the frame keeps over half of a
  // roughly round subject on screen, so stick, drag and gyro together can never
  // push it out. Done here because only the shader knows dist.
  {
    vec2 po=uPan*1.6;
    vec2 sp=po*1.7/max(dist,0.05);
    vec2 lim=vec2(uRes.x/uRes.y,1.0)*0.85;
    float e=length(sp/lim);
    if(e>1.0) po/=e;
    ro+=r*po.x+u*po.y;
  }
  // Auto-centring. A distance estimator has no notion of its own center, and
  // almost none of these fractals are symmetric about the world origin — the
  // Mandelbulb's mass sits off-axis, the box folds drift with their constants.
  // Orbiting the origin therefore swung the subject out of frame, which is what
  // made stick rotation feel like it "stopped": the framing guard was hauling
  // the camera back as fast as the thumb pushed it. Scaled by dist so the
  // correction is the same angular amount at any zoom depth.
  ro+=(r*uCtr3.x+u*uCtr3.y)*dist;
  float dist0=dist;
  if(fc){ ro=uCamPos; f=uCamF; r=uCamR; u=uCamU; dist=mix(dist0,uCamScale*6.0,cw); }
  // Zoom on the inside views narrows the lens: the camera position is the
  // flight's, so zoom has to act on the field of view instead.
  // Orbit narrows it too over the top of the range. The distance has all but
  // reached its floor (dfar/ZRANGE) by the middle of the slider and the
  // clearance rule holds the eye off the surface, so the upper half used to do
  // almost nothing; the lens carries on to 4x so the object can fill the frame.
  // The flying views start from the same lens (cw 0) so entry does not jump.
  float lensO=exp2(smoothstep(0.45,1.0,clamp(uZoom,0.0,1.0))*2.0);
  vec3 rd=normalize(uv.x*r+uv.y*u+1.7*(fc?mix(lensO,exp2(clamp(uZoom,0.0,1.0)*2.6),cw):lensO)*f);
  // Clearance rule, smoothed. The eye backs off along the view axis when the
  // surface is close, but the push is a continuous function of a distance
  // averaged over a small shell around the eye, not the raw distance at one
  // point. On angular sets (Sierpinski, Menger) the raw distance jumps every
  // time the eye passes a face or corner, and a hard push on it jerked the
  // camera back and forth; the shell average and the soft curve remove that.
  float push;
  if(uClrOn>0.5){
    highp uvec4 cb=uvec4(texelFetch(uClrTex,ivec2(0),0)*255.0+0.5);
    push=uintBitsToFloat(cb.r|(cb.g<<8)|(cb.b<<16)|(cb.a<<24));
  } else {
    float clr=fc?mix(dfar*0.14,uCamScale*0.35,cw):dfar*0.14;
    float tqc, hs=0.0, hm=1e9;
    for(int i=NZERO;i<7;i++){
      vec3 o=i==0?vec3(0.0):(i<3?vec3(float(i*2-3),0,0):(i<5?vec3(0,float(i*2-7),0):vec3(0,0,float(i*2-11))));
      float h=map(ro+o*clr*0.6,tqc);
      hs+=h; hm=min(hm,h);
    }
    float hav=mix(hs/7.0, hm, 0.35);
    float k=1.0-smoothstep(0.0, clr*1.6, hav);
    // The flying views keep their own stand-off on the host; a second push here
    // along the view axis fought it and read as the camera bobbing.
    push=clr*1.4*k*k*(3.0-2.0*k)*(1.0-cw);
    // Smoothed over time. The shell average still jumps as the form turns past
    // the eye, and taken raw every frame the camera distance twitched with it,
    // which read as the rotation stuttering. The pass reads last frame's push
    // and moves part of the way: quickly when the surface comes closer (the eye
    // must not end up inside it), slowly when it backs off.
    if(uClrPass>0.5 && uClrPrev>0.5){
      highp uvec4 pb=uvec4(texelFetch(uClrTex,ivec2(0),0)*255.0+0.5);
      float pp=uintBitsToFloat(pb.r|(pb.g<<8)|(pb.b<<16)|(pb.a<<24));
      if(!(abs(pp)<1e6)) pp=push;
      push=pp+(push-pp)*(push>pp?0.35:0.08);
    }
    if(uClrPass>0.5){ gProbe=vec4(push,0.0,0.0,0.0); return vec3(0.0); }
  }
  ro-=f*push;
  float d=0.0,trap=0.0,glow=0.0; bool hit=false; vec3 p=ro;
  // The tesseract's thin tubes cost steps on every near miss, so it keeps a low
  // cap — raised under Repeat, where the copies sit behind the home cell.
  int steps=int(clamp(mix(64.0,236.0,uDetail)+ex*13.0, 56.0, (uMode==41)?((uRep>0.0)?210.0:110.0):252.0));
  // The spherical wrap's estimate is a bounded approximation, not exact, so it
  // marches with the same caution as the Apollonian.
  // Inside views see far down corridors, which takes more steps than a framed
  // orbit; short of them the far walls ran out of budget and dropped out.
  if(fc) steps=max(steps,150);
  float relax = (uMode==3||uMode==31)?0.62:((uMode==41)?0.78:0.9);
  // Hit threshold from the pixel footprint, not an exponential shrink. The old
  // 0.0009*exp2(-ex*0.85) reached ~5e-6 at deep zoom, far below what a float
  // distance estimate can resolve, so rays randomly overshot and the surface
  // fizzed. Cone-tracing keeps eps at roughly one pixel at any depth.
  float pxw = 2.0/max(uRes.y,1.0)/1.7;
  float epsK = mix(0.16,0.95,uSmooth);
  float minr = 1e9, mind = 0.0;
  // The first surface the ray meets is the one that gets shaded — refraction
  // bends at that interface and samples the environment, so the march has no
  // reason to continue into the body the way the old thickness walk did.
  vec3 hp = ro; float htrap = 0.0, hd = 0.0, mtrap = 0.0, hlv = 0.0, hlvN = 0.0;
  float R0=dfar/4.85;
  // Interior look (Fly/Surface, weighted by cw). Gathered on the primary march
  // so it adds no map() call site:
  //  - mist: haze hanging in the open space, strongest near the walls, colored
  //    by the orbit trap the ray passes through;
  //  - band: a sheet of light on the world's y=0 plane (the box folds' mirror
  //    plane, so it sits on the fractal's own symmetry), seen through gaps;
  //  - hst: steps taken to the hit, the occlusion for crevices.
  // Both are attenuated by the same fog the surfaces get, so far haze and near
  // haze sit at the right depth.
  float mist=0.0, mistT=0.0, band=0.0, hst=0.0;
  // Fog dial: 0 clears the atmosphere entirely (lit fog, mist and the band);
  // 1 is as designed. The reach the mist is gathered over no longer grows as
  // the dial drops — at 0.05 it was twenty times the corridor, so turning Fog
  // down gathered more haze, not less.
  float fogK=clamp(uLook.x,0.0,1.0);
  float iFog=max(uCamScale,uCamFog)*14.0/clamp(uLook.x,0.5,4.0);
  // Shield state at the step that hit: shF the fractal's own distance there
  // (negative = inside rock, so the face is a cut), shK the blend width.
  bool shOn=fc&&uShield>0.0, shHit=false; float shF=0.0, shK=max(uShield,1e-6)*0.28;
  // Thin sheet, and only counted a few corridor widths out from the eye: with
  // the eye on the plane every ray started inside it and the frame filled.
  // Now only rays near level stay in it that far, which draws the horizon line.
  float iBw=max(uCamScale,1e-5)*0.22;
  // Cave march state: the last step, and the bracket round a wall crossing
  // (cLo in the open, cHi in rock) once one is found.
  bool cav=fc&&CAVE_ON; float cStp=0.0, cLo=-1.0, cHi=0.0, cMin=max(uCamScale,1e-5)*0.2;
  for(int i=NZERO;i<256;i++){
    if(i>=steps) break;
    p=ro+rd*d;
    gLod=max(d,1e-3)*2.0/(uRes.y*1.7);
    float h=map(p,trap);
    // Distance to the fractal itself for the atmosphere. Under Repeat map()
    // also stops at every cell wall (the min with bnd), and counted as "near a
    // surface" every wall crossing added mist and band light — down a long
    // repeated corridor that summed to a solid wash of fog.
    float hA=uRep>0.0?min(gDR,1e3):h;
    // Shield: carve the bubble out of whatever the ray meets inside it.
    // A smooth max, not a hard one: within shK of the bubble the fractal's
    // surface is drawn in toward it and meets it in a fillet, so the field
    // reads as pressing on the rock rather than slicing a clean ball out.
    // The smooth max overshoots the true distance by at most shK/4, which the
    // march's relax covers.
    if(shOn){
      float sb=uShield-length(p-uCamPos), hf=h;
      float q=clamp(0.5+0.5*(sb-h)/shK,0.0,1.0);
      h=mix(h,sb,q)+shK*q*(1.0-q);
      shHit=sb>hf-shK; shF=hf; hA=max(hA,sb);
    }
    // Eye starting inside the surface: back it out along the ray. This was a
    // separate map() before the loop (a whole extra copy of the estimator).
    if(i==0 && h<0.001 && !fc){ ro-=rd*(abs(h)+0.6); continue; }
    // Glow is an OUTSIDE-the-surface measure — proximity to the boundary along
    // the approach. Once the march continues through the body h sits at zero,
    // so leaving this unguarded added a twelfth of a unit per interior step and
    // the object went to white. It only accumulates before the first hit.
    // Glow, mist and band add a share per march step, tuned for steps the size
    // of the gap to the fractal. Under Repeat the march also crawls in short
    // steps across every cell wall, and at a full share each, the walls lit up
    // as a grid. wk is the fraction of a full step actually taken, so the light
    // follows distance travelled, not the number of steps.
    float wk=uRep>0.0?clamp(max(h,0.0)/max(hA,1e-6),0.0,1.0):1.0;
    if(!hit&&!cav) glow+=exp(-hA*22.0/(fc?mix(1.0,uCamScale*3.0,cw):1.0))*0.012*wk;
    if(fc){
      float tr=exp(-d/iFog), ah=cav?max(hA,cMin):abs(hA);
      // One sheet of light on the home plane. Repeated into every cell it drew
      // a stack of horizontal sheets — the grid's other half.
      band+=ah*relax*wk*exp(-abs(p.y)/iBw)*tr*smoothstep(iBw*6.0,iBw*20.0,d)/iBw;
      float gw=exp(-ah*6.0/max(uCamScale,1e-5))*tr*wk;
      mist+=gw; mistT+=gw*trap;
      hst=float(i);
    }
    float eps = max(pxw*d*epsK, fc?max(uCamScale*2e-3,1e-6):2.0e-5);
    if(cav){
      // Walls by sign change: step through the open at no less than cMin, and
      // once a step lands in rock, halve the bracket until it is within eps.
      if(cLo>=0.0){ if(h<0.0) cHi=d; else cLo=d; }
      else if(h<0.0){ if(i==0){ hit=true; hp=p; htrap=trap; hd=d; break; } cLo=d-cStp; cHi=d; }
      if(cLo>=0.0){
        if(cHi-cLo<eps*2.0){ hit=true; hp=ro+rd*cHi; htrap=trap; hd=cHi; hlv=gLv; hlvN=gLvN; break; }
        d=(cLo+cHi)*0.5; continue;
      }
      cStp=max(h*relax,cMin+d*0.004); d+=cStp;
      if(d>max(uCamScale*60.0,uCamFog*40.0)) break;
      continue;
    }
    float rt = h/eps;
    if(rt<minr){ minr=rt; mind=d; mtrap=trap; }
    // Under Repeat map() is capped by the distance to the cell wall, and far
    // off eps (a pixel's width) grows past that cap: the invisible wall then
    // passed as a hit and the far field drew the cell grid. A hit has to be
    // on the fractal itself (gDR) or the shield; a wall just gets stepped over.
    if(h<eps && uRep>0.0 && !shHit && gDR>eps){ d+=max(h*relax,eps); continue; }
    if(h<eps){ hit=true; hp=p; htrap=trap; hd=d; hlv=gLv; hlvN=gLvN; break; }
    // Repeat: map() only sees this cell's copy, so it caps every step at the
    // cell wall and each wall cost several short steps. Far off, rays that ran
    // near the cell edges crossed the most walls, spent their budget first and
    // never reached the copies behind — the dark grid in the distance. Inside
    // the cell only its own copy can be met before the ray leaves it, so the
    // ray may go straight to whichever comes first: that copy (gDR) or the far
    // wall of the cell (tEx), plus a hair to land in the next cell.
    float stp=h*relax;
    if(uRep>0.0 && !shHit && gDR>0.0){
      vec3 lp=p-floor(p/uRep+0.5)*uRep;
      vec3 sg=vec3(rd.x<0.0?-1.0:1.0, rd.y<0.0?-1.0:1.0, rd.z<0.0?-1.0:1.0);
      vec3 tv=(sg*uRep*0.5-lp)/max(abs(rd),vec3(1e-6))*sg;
      float tEx=max(min(tv.x,min(tv.y,tv.z)),0.0);
      stp=max(stp, min(gDR*relax, tEx+uRep*0.002));
    }
    d+=stp;
    // Orbit stops 7 units past the camera. The tesseract's camera sits inside
    // the home cell, so under Repeat that cut off every neighbor.
    if(d>(fc?mix(dist0+7.0,max(uCamScale*60.0,uCamFog*40.0),cw):dist+((uMode==41)?max(7.0,uRep*2.5):7.0))) break;
  }
  // Shade the FIRST surface the ray met, not wherever the walk ended up.
  if(hit){ p=hp; trap=htrap; d=hd; }
#ifdef VEC_OUT
  // Vector render: stop after the march. Everything below (lighting, glass,
  // AO) is dead code in this build, so it compiles in a fraction of the time,
  // and the camera, repeat and fly-through are exactly the scene's.
  //
  // Everything drawn is anchored to the object, the way the contours are:
  //  - a smoothed surface normal, so the post pass finds creases as places
  //    where the normal turns sharply between neighboring pixels (thin,
  //    stable lines, judged on the broad form rather than every bump);
  //  - points where two world-space grid planes cross the surface, so each
  //    dot is a fixed spot on the geometry and rides it exactly.
  float kE=uVEdge>0.0?uVEdge:1.0;
  vec3 nN=vec3(0.0,0.0,1.0);
  if(hit){
    // Wide-baseline normal: the step is several pixels (more at sparser
    // densities), which averages away surface noise. One map() call site.
    float ne=max(pxw*d*3.0*kE, fc?uCamScale*2e-3:2e-4), t_;
    vec3 acc=vec3(0.0);
    for(int k=NZERO;k<4;k++){
      vec3 e=0.5773*(2.0*vec3(float(((k+3)>>1)&1),float((k>>1)&1),float(k&1))-1.0);
      acc+=e*map(p+e*ne,t_);
    }
    nN=normalize(acc+1e-9);
  }
  float fdn=fc?mix(smoothstep(dfar*0.45,dfar*1.5,d),smoothstep(0.0,uCamScale*14.0,d),cw):smoothstep(dfar*0.45,dfar*1.5,d);
  float dfade=1.0-0.8*fdn;
  // Point lattice: the two grid axes least aligned with the normal, so the
  // crossings are well defined on any face orientation.
  float psp=(fc?mix(0.12,uCamScale*0.12,cw):0.12)*kE;
  vec3 gq=p/psp, fw=fwidth(gq), an=abs(nN);
  vec2 g2, f2;
  if(an.x>an.y && an.x>an.z){ g2=gq.yz; f2=fw.yz; }
  else if(an.y>an.z){ g2=gq.xz; f2=fw.xz; }
  else { g2=gq.xy; f2=fw.xy; }
  vec2 dd=abs(fract(g2+0.5)-0.5)/max(f2,vec2(1e-5));
  float R=1.5*mix(0.55,1.0,dfade);
  float pcov=(1.0-smoothstep(R-0.6,R+0.6,length(dd)))*(1.0-smoothstep(0.25,0.5,max(f2.x,f2.y)))*mix(0.35,1.0,dfade);
  float loc=fract(length(p)*0.42+dot(p,vec3(0.13,0.21,0.08)));
  gVec=vec4(hit?1.0:0.0, d, hit?pcov:0.0, glow);
  gNrm=vec4(nN*0.5+0.5, 1.0);
  gPts=vec4(hit?loc:0.0, 0.0, 0.0, hit?dfade:0.0);
  // Contours anchored to the object: lines of constant world height (a topo
  // map that turns with the fractal), plus concentric shells for depth. The
  // derivative needs uniform control flow, so it is taken outside the branch.
  float csp=fc?mix(0.07,uCamScale*0.18,cw):0.07;
  float cy=p.y/csp + uTime*0.05, cr=length(p)/(csp*1.6);
  float fy=fwidth(cy), fr=fwidth(cr);
  float ly=(1.0-smoothstep(fy*0.6,fy*1.6,abs(fract(cy+0.5)-0.5)))*(1.0-smoothstep(0.2,0.45,fy));
  float lr=(1.0-smoothstep(fr*0.6,fr*1.6,abs(fract(cr+0.5)-0.5)))*(1.0-smoothstep(0.2,0.45,fr));
  if(hit) gPts.y=max(ly,lr*0.6);
  // Tap target for the line views, in gPts.z (unused otherwise): the same
  // marks as the shaded view reduced to ink - point, outline and sweep on the
  // surface in Surface view; volume, outline and framing rim in Fly.
  if(fc && uTgt.w>0.0){
    float R=uTgt.w, k=uTgtK.x, sw=uTgtK.z, tq=0.0;
    if(uTgtK.y<0.5){
      float Rg=max(-uTgtK.y,0.0);
      if(Rg>0.0){ float sel=tgtSel(hit,p,Rg); tq+=sel*0.16+clamp(fwidth(sel),0.0,1.0)*0.9; }
      if(hit){ float dd=length(p-uTgt.xyz);
        tq+=exp(-pow(dd/(R*0.12),2.0))*1.2+exp(-pow((dd-R*0.55)/(R*0.05),2.0))
          +exp(-pow((dd-R*(0.15+1.3*sw))/(R*0.07),2.0))*(1.0-sw)+(1.0-smoothstep(R*0.5,R*0.6,dd))*0.18; }
    } else {
      vec3 w=uTgt.xyz-ro; float ta=clamp(dot(w,rd),0.0,hit?d:1e9), rr=length(w-rd*ta)/R;
      tq=exp(-rr*rr*1.6)*0.35*(0.75+0.25*sin(uTime*5.0))+exp(-pow((rr-1.0)/0.06,2.0))*0.8
        +exp(-pow((rr-(0.2+1.3*sw))/0.08,2.0))*(1.0-sw);
      if(hit){ float dd=length(p-uTgt.xyz)/R; tq+=exp(-pow((dd-1.25)/0.3,2.0))*0.6; }
    }
    gPts.z=clamp(tq*k,0.0,1.0);
  }
  return vec3(0.0);
#endif
  // Silhouette coverage: a ray that passed within a few pixel widths shades at
  // partial alpha instead of snapping to background, so edges stop crawling.
  float cov=1.0;
  float covR = mix(1.6,4.0,uSmooth);
  if(!hit && minr<covR){
    hit=true; d=mind; p=ro+rd*mind;
    trap=mtrap;
    cov=1.0-smoothstep(1.0,covR,minr);
  }
  // Publish where this ray ended, for the pivot probe.
  gPiv=p; gHit=hit?1.0:0.0; gVoidK=hit?1.0-cov:1.0;
  // X-ray pass, computed BEFORE shading so it can be blended over whatever the
  // march found. The text is a billboarded slab through the origin, so instead
  // of tracking it through the march (two texture fetches per step) the ray is
  // intersected with its plane analytically: one solve, one fetch, exact
  // footprint. Where the fractal wins the depth test the letters would vanish
  // entirely, which makes a message unusable on a dense scene — so they come
  // back as a translucent ghost instead, readable but clearly behind.
  float txtGhost=0.0;
  float txtLetterId=0.0;
  if(uTxtOn>0.5){
    float ayx=uTime*uSpeed*0.16*uCamAuto*uSpin+uJump+uCamYaw;
    mat2 rx=rot(-ayx);
    vec3 rot0=vec3(ro.x,ro.y,ro.z); rot0.xz*=rx; rot0.y-=uTxtY*gTxtK; rot0.x-=uTxtX*gTxtK; rot0.z-=uTxtZ*gTxtK;
    vec3 rdt=rd; rdt.xz*=rx;
    // Into the message's turned frame, so the plane test meets the slab as tilted.
    mat2 ry_=rot(uTxtRy), rp_=rot(uTxtRx);
    rot0.xz*=ry_; rot0.yz*=rp_; rdt.xz*=ry_; rdt.yz*=rp_;
    if(abs(rdt.z)>1e-4){
      float tp=-rot0.z/rdt.z;
      if(tp>0.05){
        vec2 qp=(rot0.xy+rdt.xy*tp)/(max(uTxtScale,0.02)*gTxtK); qp*=rot(uTxtRot);
        float sp=txtSD(qp);
        float aap=0.03/max(uTxtScale,0.02);
        txtGhost=smoothstep(aap,-aap,sp);
        txtLetterId=txtLetter(qp);
      }
    }
  }
  vec3 col=vec3(0.0);
#ifdef FAST_SHADE
  // Fast tier: normal from the screen-space change in hit position. Taken here,
  // outside the branch, because derivatives need every pixel of the quad.
  vec3 dn=cross(dFdx(p),dFdy(p));
#endif
  if(hit){
#ifdef FAST_SHADE
    vec3 n=dot(dn,dn)>1e-20?normalize(dn):-rd;
    if(dot(n,rd)>0.0) n=-n;
#else
    vec3 n=nrm(p);
#endif
    vec3 l=normalize(vec3(0.7,0.9,-0.6));
    float dif=clamp(dot(n,l),0.0,1.0);
    float fre=pow(1.0-clamp(dot(n,-rd),0.0,1.0),3.0);
    float ao=clamp(1.0-d*0.16/max(dist,1.0),0.15,1.0);
    vec3 base=pal(trap*2.6+d*0.14+uHigh*0.25);
    vec3 emis=vec3(0.0);
    if(fc && cw>0.0){
      // Interior look on the surface: dark stone that the band light and the
      // haze color, occlusion from the march's step count (crevices cost the
      // most steps), and the overhead key light mostly off.
      float sao=clamp(1.0-hst/(float(steps)*0.45),0.06,1.0);
      ao=mix(ao, sao*sao, cw);
      base=mix(base, vec3(dot(base,vec3(0.3333)))*0.22+0.012, cw*0.85);
      dif*=1.0-cw*0.65;
      // Grazing sheen off: skimming a wall, the fresnel term painted it pale.
      fre*=1.0-cw*0.75;
      float py=uRep>0.0?p.y-uRep*floor(p.y/uRep+0.5):p.y;
      // Light from the band falls on what faces it and drops off fast with
      // height, so only floor and ceiling right at the sheet catch it.
      float lb=exp(-abs(py)/(iBw*2.0));
      float fac=clamp(-sign(py)*n.y,0.0,1.0); fac*=fac;
      // Saturated: squaring the palette tone deepens it (peach goes to red).
      emis+=gP[7]*gP[7]*0.9*lb*(0.1+0.9*fac)*sao*(0.9+uLoud*0.8)*cw;
    }
    // trap = -1 is the flag map() sets when the text solid was the nearest
    // surface. It gets its own material rather than a walk along the fractal
    // palette: a flat bright face so the letters stay legible against any
    // scene, plus a per-letter lift so the message can light one letter at a
    // time on the beat.
    if(trap<-0.5){
      float ay2=uTime*uSpeed*0.16*uCamAuto*uSpin+uJump+uCamYaw;
      vec3 q2=p; q2.xz*=rot(-ay2); q2.y-=uTxtY*gTxtK; q2.x-=uTxtX*gTxtK; q2.z-=uTxtZ*gTxtK; q2.xz*=rot(uTxtRy); q2.yz*=rot(uTxtRx); q2/=(max(uTxtScale,0.02)*gTxtK); q2.xy*=rot(uTxtRot);
      float li=txtLetter(q2.xy);
      float onLit=1.0-smoothstep(0.0,0.9,abs(li-uTxtLit));
      base=gP[4]*(1.25+onLit*1.5);
      emis=gP[5]*onLit*0.5;
      dif=mix(dif,1.0,0.45);
      txtGhost=0.0;   // solid face won the depth test; no ghost needed
    }
    if(vidSurfOn()){
      vec3 sv=surfVid(p,n);
      if(vidSurfMode()==11){
        // Painted on, then lit by the same light as the fractal so the frame
        // wraps the relief; a share of it self-lit so shadowed folds still read.
        base=mix(base, sv*1.45, uVidMix);
        emis+=sv*uVidMix*(0.28+0.22*fre);
      } else {
        // Emissive: the frame's own luma lights the surface, so bright areas of
        // the image read as glowing through the geometry rather than painted on.
        float sl=dot(sv,vec3(0.299,0.587,0.114));
        emis=sv*sl*uVidMix*2.4;
        base=mix(base, base*0.5, uVidMix*0.7);
      }
    }
    if(uLights>0.001 && trap>-0.5){
      // Lights set into the structure, level by level. Every surface belongs to
      // the recursion level that made it (gLv, recorded at the hit): the first
      // cut at the center, then each finer set outward. Each level carries its
      // own light in its own palette color, and a lit front steps through the
      // levels — out from the center where the fractal begins, or back in —
      // as Flow (uLvPh, integrated on the host) moves it, surging on the beat.
      // Flow centered holds it on one level. Families with no notion of a
      // level fall back to concentric bands from the center (the origin, or
      // the hit's cell under Repeat).
      float N=hlvN>0.5?min(hlvN,8.0):6.0;
      vec3 lctr=uRep>0.0?floor(p/uRep+0.5)*uRep:vec3(0.0);
      float L=hlvN>0.5?min(hlv,N-1.0):floor(clamp(length(p-lctr)/(R0*1.1),0.0,0.999)*N);
      // One extra slot past the finest level is a dark beat before the front
      // starts over, so the cycle reads as a sweep rather than a loop.
      float M=N+1.0, pos=uLvPh*M;
      float cur=floor(pos)+smoothstep(0.7,1.0,fract(pos));
      float dl=mod(L-cur+M*0.5,M)-M*0.5;
      // L below 0 is a carving fractal's outer hull, which no level made: it
      // stays unlit so the light lives in the cuts.
      float on=L<-0.5?0.0:exp(-dl*dl*2.2);
      float u=clamp(L/max(N-1.0,1.0),0.0,1.0);
      float rest=L<-0.5?0.0:0.12*(1.0-0.6*u);
      vec3 lc=mix(pal(0.06+L*0.17+uHigh*0.1), vec3(1.0,0.97,0.92), 0.22*on);
      float li=on*(0.9+uLoud*1.0+uBeat*0.6)+rest;
      emis+=lc*li*smoothstep(0.0,0.3,uLights)*uLights;
      // The structure goes toward dark metal so the lights carry the color.
      base=mix(base, vec3(dot(base,vec3(0.3333)))*0.4+0.015, uLights*0.75);
      dif*=1.0-uLights*0.5;
    }
    if(uMode==42 && trap>-0.5){
      // Self-illumination rather than a light. The trap arrives quantized per
      // cube, so it is used directly as the coordinate along a gradient, and a
      // phase subtracted from it sweeps that gradient through the lattice: at
      // any instant a band of cubes is lit and the rest sit nearly black, and
      // the band travels. The stripe has a hard leading edge and a long tail so
      // the wipe carries a direction the eye can follow instead of blinking.
      float bands=0.6+uCB*2.6;
      float ph=uTime*0.11*uSpeed*(0.4+uCA*1.2);
      float g=fract(trap*bands-ph);
      float stripe=smoothstep(0.0,0.30,g)*smoothstep(1.0,0.34,g);
      vec3 grad=pal(0.04+g*0.62+uHigh*0.12);
      base=mix(vec3(0.026,0.029,0.034), grad*0.30, 0.55);
      emis+=grad*stripe*(1.35+uLoud*1.5);
      dif=mix(dif,1.0,0.25);
    }
    if(uMode==41 && trap>-0.5){
      // One material for the whole lattice: clear glass, reflective only at
      // grazing angles the way real glass is. Transmission is never traded
      // away, so every surface keeps showing what is behind it and the nested
      // cubes stay visible from any angle. Glaze (Cst B) controls how much
      // glass there is; it no longer controls how opaque the glass is.
      vec3 l2=normalize(vec3(0.7,0.9,-0.6));
      // Narrower palette walk than the solid scenes use. Glass is nearly
      // colorless in the hand — the hue belongs in the glints and the edges,
      // not in the body, or the whole lattice reads as tinted plastic.
      vec3 gbase=pal(trap*0.9+0.12+uHigh*0.18);
      vec3 rfl=reflect(rd,n);
      vec3 rfr=refract(rd,n,1.0/1.47);
      // Cost guards. Three marches per pixel is what this scene costs at full
      // tilt, and on a shared GPU that is enough to starve the main thread — the
      // app stops answering the VJ while still painting. So each secondary ray
      // has to earn itself:
      //   • reflection only where fresnel is strong enough to actually read
      //     (face-on glass is a window, and a window's reflection is noise),
      //   • transmission only on surfaces near enough to see through — far cells
      //     are fog-bound, where envCol is the same answer for a tenth of the
      //     cost,
      //   • both budgets ride the Detail slider, so Detail is a real performance
      //     lever here and not just a step count on the primary march.
      // Every skipped ray falls back to envCol, never to a solid: the glass
      // keeps transmitting whatever the budget.
      float fogW=1.0-smoothstep(2.6,5.5,d);
      int sbR=int(mix(4.0,8.0,uDetail));     // trimmed: lattice frame-time
      int sbT=int(mix(5.0,10.0,uDetail));
      // Both secondary rays through ONE rayCol call site, for the same reason
      // as nrm(): each call site is a full inlined copy of the estimator.
      vec3 mir=envCol(rfl), thru=envCol(rfr);
      for(int k=NZERO;k<2;k++){
        bool want = k==0 ? (fre>0.22) : (fogW>0.08 && dot(rfr,rfr)>1e-5);
        if(!want) continue;
        vec3 rc=rayCol(k==0 ? p+n*0.004 : p-n*0.004, k==0 ? rfl : rfr, 3.0, k==0 ? sbR : sbT);
        if(k==0) mir=rc; else thru=rc;
      }
      vec3 tint=mix(vec3(1.0),gbase*1.5,0.20);
      // Fresnel alone decides reflection against transmission: face-on the
      // surface is a window, edge-on it catches the room. That is what makes a
      // pane read as glass without ever closing the view through it.
      vec3 glass=mix(thru,mir,0.14+0.62*fre)*tint;
      float spec=pow(clamp(dot(n,normalize(l2-rd)),0.0,1.0),80.0);
      col=(glass
          +spec*gP[6]*1.8
          +fre*gP[7]*0.85
          +emis)*cov;
      // Depth falls off to black. A lattice this repetitive has no scale cue of
      // its own; the fog is what separates the cell you are in from the ones
      // behind it, and it is most of the reason the picture reads as deep.
      col*=exp(-max(d-1.0,0.0)*0.24*uLook.x);
    } else {
      vec3 solid=(base*(0.14+0.9*dif)*ao+fre*gP[8]*0.9+emis)*cov;
      // Index of refraction. Translucency here was wrapped light plus
      // absorption, which needed the ray to keep walking through the body to
      // measure how much solid it crossed — expensive, and it only ever read as
      // wax going milky. Refraction is the cheaper and more legible property:
      // bend the view ray as it enters the surface and look along the bent ray
      // instead of the straight one. No second march and no interior walk, and
      // the background visibly displaces behind the body, which is the thing
      // the eye actually reads as glass.
      float ig=clamp(uIOR,0.0,1.0);
      // Text keeps its solid face whatever the slider says — a refracted
      // message is an unreadable one.
      if(ig>0.003 && trap>-0.5){
        // 1 is air and nothing happens; 2.2 is past sapphire, where the bend is
        // strong enough to invert what is behind a lobe.
        float ior=mix(1.0,2.2,ig);
        // Fresnel from the same index rather than an independent dial, so the
        // two always agree: a face-on surface is a window, a grazing one is a
        // mirror, and where it crosses over is what names the material.
        float f0=pow((ior-1.0)/(ior+1.0),2.0);
        float fr=f0+(1.0-f0)*pow(1.0-clamp(dot(-rd,n),0.0,1.0),5.0);
        // Dispersion. Glass has a different index per wavelength, so the three
        // channels bend separately and fringe apart where the bend is steepest
        // — the rim of the body, exactly where a real prism splits. Three env
        // fetches, no march.
        float ee=1.0/ior;
        vec3 rr=refract(rd,n,ee*0.985), rg=refract(rd,n,ee), rb=refract(rd,n,ee*1.015);
        vec3 thru=vec3(
          (dot(rr,rr)>1e-5?envCol(rr):envCol(rd)).r,
          (dot(rg,rg)>1e-5?envCol(rg):envCol(rd)).g,
          (dot(rb,rb)>1e-5?envCol(rb):envCol(rd)).b);
        vec3 mir=envCol(reflect(rd,n));
        // The body keeps its own color, or every family comes out the same
        // colorless crystal.
        vec3 tint=mix(vec3(1.0),base*1.7,0.38);
        vec3 lg=normalize(vec3(0.7,0.9,-0.6));
        float spec=pow(clamp(dot(n,normalize(lg-rd)),0.0,1.0),90.0);
        vec3 glass=(mix(thru*tint,mir,fr)
                   +spec*gP[6]*1.7
                   +fre*gP[9]*0.5
                   +emis)*cov;
        col=mix(solid,glass,smoothstep(0.0,0.35,ig));
      } else {
        col=solid;
      }
    }
    // Rim: the silhouette lit from behind in the palette's bright tone, so the
    // form separates from the background. Grazing angles only, and the text
    // keeps its flat face.
    if(uRim>0.001 && trap>-0.5){
      float rim=pow(1.0-clamp(dot(n,-rd),0.0,1.0),2.5);
      col+=gP[7]*rim*uRim*(1.6+uHigh*uReact*1.2)*cov;
    }
  }
  // Inside-the-fractal views fade to an atmosphere scaled to the corridor, so
  // depth reads at any size and a miss is distance rather than a void.
  // Atmosphere for the orbit view: aerial perspective, as real fog does it.
  // Light through haze falls off exponentially with distance (Beer-Lambert),
  // the far field loses saturation, and what it fades INTO is the same haze
  // that fills the open sky, so distant structure dissolves into the
  // background instead of ending on a line. The haze is a deep tone off the
  // palette (accent's complement and the shadow tap), a little lighter toward
  // the horizon and the key light, and scales with the Fog dial: Fog 0 is
  // black open space, as before.
  // The fog always reaches full density just before the march gives up, so the
  // point where the rays stop is never visible as a cut.
  {
    float aw=1.0-cw;
    float fogA=clamp(uLook.x,0.0,2.0);
    float farO=dist+((uMode==41)?max(7.0,uRep*2.5):7.0);
    vec3 sunD=normalize(vec3(0.6,0.75,-0.5));
    vec3 hz=mix(comp(gP[7]), gP[10], 0.45)*0.085*fogA;
    hz*=0.70+0.55*clamp(1.0-abs(rd.y)*1.3,0.0,1.0);
    hz+=gP[0]*0.06*fogA*pow(clamp(dot(rd,sunD),0.0,1.0),6.0);
    if(hit){
      float near=max(dist-1.5,0.0);
      float tf=1.0-exp(-max(d-near,0.0)*0.16*fogA);
      tf=max(tf, smoothstep(farO-max(3.0,farO*0.35), farO, d));
      // Aerial desaturation before the haze, then the uncovered part of a soft
      // silhouette shows the haze rather than a dark rim.
      vec3 ap=mix(col, vec3(dot(col,vec3(0.2126,0.7152,0.0722))), tf*0.6);
      col=mix(col, mix(ap+hz*(1.0-cov), hz, tf), aw);
    } else {
      col=mix(col, hz, aw);
    }
  }
  if(fc){
    float fk=hit?1.0-exp(-d*uLook.x/(max(uCamScale,uCamFog)*14.0)):1.0;
    // Fully fogged just before the march's reach, so its end never shows.
    float farF=max(uCamScale*60.0,uCamFog*40.0);
    if(hit) fk=max(fk, smoothstep(farF*0.6, farF, d));
    // Interior look: the fog is lit, not dark. Distance glows in the palette's
    // bright tone, so near structure stands as silhouette against it, and a
    // miss (a gap through to open space) is the brightest of all. Far surfaces
    // brighten toward that same open-space tone, so the two meet without a seam.
    vec3 iCol=gP[7]*gP[7];
    vec3 fogLit=iCol*(hit?mix(0.42,0.75,fk*fk):0.75)+gP[10]*0.02;
    // Squared so the near structure keeps its dark, and the light gathers deep.
    // A miss is open space: the lit fog at full Fog, black with Fog at 0.
    col=hit?mix(col, fogLit, fk*fk*fogK*cw):mix(col, fogLit*fogK, cw);
    // Haze in the open space, colored by the trap it passed through, and the
    // band of light, both saturating so grazing rays don't blow out.
    vec3 mc=pal(mistT/max(mist,1e-4)*2.6+uHigh*0.25);
    col+=mc*mc*(1.0-exp(-mist*0.012))*0.35*(hit?fk:1.0)*uLook.y*fogK*cw;
    col+=(iCol*1.4+vec3(0.10))*(1.0-exp(-band*0.25))*(0.8+uLoud*0.6)*fogK*cw;
    // Shield face. Shaded from the fractal's own distance at the hit, so what
    // the field shows is the shape of what it is pushing through:
    //  - contact: where the bubble meets the real surface (shF near 0), a
    //    bright seam that flares on the beat;
    //  - cut: deeper into the rock the face dims to a translucent film of the
    //    accent, and the rock's distance field is drawn on it as contour rings
    //    rippling outward from the seam, one ring per slice of depth.
    if(hit&&shHit){
      float dep=max(-shF,0.0)/shK;
      float cut=smoothstep(0.0,0.35,dep);
      float seam=exp(-abs(shF)/(shK*0.12));
      float rip=0.5+0.5*sin(dep*9.0-uTime*3.0);
      float ring=smoothstep(0.82,1.0,rip)*exp(-dep*0.6);
      col=mix(col, iCol*0.30+gP[10]*0.04, cut*0.55);
      col+=iCol*(seam*(1.1+uBeat*0.9)+ring*cut*0.45);
    }
  }
  // Inside views: the edge glow saturates. Hugging a wall in a tight passage
  // every step lands near the surface and the raw sum blew the frame out.
  if(fc) glow=mix(glow,(1.0-exp(-glow*2.0))*0.5,cw);
  col+=glow*uLook.y*gP[11]*(0.7+uLoud*1.6)*((uMode==41)?0.3:1.0);
  // Depth of field. The defocus is a gather in the post pass; all this pass
  // owes it is depth. Alpha carries d/(d+dist): 0.5 at the orbit's focus
  // distance, toward 0 in front, 1 for a ray that hit nothing. Relative to dist
  // so 8 bits spend their precision around the subject at any zoom. The post
  // pass refocuses on whatever sits at the center of the frame and turns this
  // into a thin-lens circle of confusion, signed near/far. The march no longer
  // widens its hit threshold off the focal plane: that eroded the geometry
  // instead of defocusing it.
  if(uDOF>0.001){
    gCoC = hit ? d/(d+max(dist,1e-4)) : 1.0;
  }
  // Tap target. Surface view marks the picked spot on the geometry: a bright
  // point, an outline circle drawn on the surface itself (so it wraps edges and
  // creases) and a confirmation ring that sweeps out from it. Fly marks the
  // open space instead: a soft volume around the point that walls in front
  // occlude, its outline, and a rim on the walls that frame the gap.
  if(fc && uTgt.w>0.0){
    float R=uTgt.w, k=uTgtK.x, sw=uTgtK.z; vec3 tc=tgtCol();
    if(uTgtK.y<0.5){
      // Selected fractal (Surface, uTgtK.y = -radius): the whole copy under the
      // picked point - its repeat cell, or the one object when space is not
      // repeated - keeps its light, takes a tint and a silhouette outline;
      // everything else dims, so the chosen fractal reads at a glance.
      if(uTgtK.y<0.0){ float kg=clamp(k,0.0,1.0), sel=tgtSel(hit,p,-uTgtK.y);
        float edge=clamp(fwidth(sel),0.0,1.0), pul=0.85+0.15*sin(uTime*3.0);
        col=mix(col*(1.0-(hit?0.6:0.45)*kg), col*(1.0+0.25*kg)+tc*0.22*kg*pul, sel);
        col+=tc*edge*1.4*kg; }
      if(hit){
        float dd=length(p-uTgt.xyz);
        float core=exp(-pow(dd/(R*0.12),2.0));
        float ring=exp(-pow((dd-R*0.55)/(R*0.05),2.0));
        float area=1.0-smoothstep(R*0.5,R*0.6,dd);
        float swp=exp(-pow((dd-R*(0.15+1.3*sw))/(R*0.07),2.0))*(1.0-sw);
        // Selected piece (Surface, uTgtK.y = -radius): the form around the
        // picked point keeps its light and takes a tint and an outline drawn on
        // the geometry; everything outside it dims, so the piece reads as chosen.
        col=mix(col, col*0.55+tc*0.18, area*0.45*k);
        col+=tc*(core*1.4+ring*0.9+swp*1.1)*k*cov;
      }
    } else {
      vec3 w=uTgt.xyz-ro; float tEnd=hit?d:1e9;
      float ta=clamp(dot(w,rd),0.0,tEnd), rr=length(w-rd*ta)/R;
      float vol=exp(-rr*rr*1.6)*(0.75+0.25*sin(uTime*5.0));
      float shell=exp(-pow((rr-1.0)/0.06,2.0));
      float swp=exp(-pow((rr-(0.2+1.3*sw))/0.08,2.0))*(1.0-sw);
      col+=tc*(vol*0.45+shell*0.7+swp*0.9)*k;
      if(hit){ float dd=length(p-uTgt.xyz)/R; col+=tc*exp(-pow((dd-1.25)/0.3,2.0))*0.55*k*cov; }
    }
  }
  col+=uBeat*0.16*gP[12];
  // Ghost composite. Only fires where the letters lost the depth test, so the
  // message never disappears into a dense fractal: it reads as glass in front of
  // the scene rather than a solid face, which keeps the occlusion cue while
  // still guaranteeing legibility.
  if(txtGhost>0.001){
    float onLitG=1.0-smoothstep(0.0,0.9,abs(txtLetterId-uTxtLit));
    vec3 gcol=gP[4]*(0.9+onLitG*1.2);
    float amt=txtGhost*(0.30+onLitG*0.22);
    col=mix(col, mix(col*0.30, gcol, 0.72), amt);
  }
  return col;
}

#ifdef P_E2A
vec3 esc2at(vec2 uv,int kind,float ex,vec2 ctrIn,float rotAdd,float bud,float iex){
  // No bass breathing on the frame scale: any pulse here moves the whole view
  // (and slides a panned frame sideways), which read as the set jerking.
  float sc=2.6*exp2(-ex);
  vec2 jc=vec2(-0.4+(uCA-0.5)*1.1+(uMorph-0.5)*0.25, 0.6+(uCB-0.5)*1.1);
  vec2 ctr = ctrIn;  vec2 p=uv*sc;
  if(uMode==7 && uZLoop<0.5){
    // Framed like Harmony: zoomed out, the whole set sits centered on the
    // origin (a Julia set is symmetric about it). Deeper on the slider the frame
    // glides onto the repelling fixed point z* = (1+sqrt(1-4c))/2, which lies on
    // the set, and the endless (crossfade) zoom closes in on that point wherever
    // it sits on screen, so the set never leaves the frame.
    vec2 w=vec2(1.0,0.0)-4.0*jc; float wr=length(w);
    vec2 sq=vec2(sqrt(max(0.5*(wr+w.x),0.0)), (w.y<0.0?-1.0:1.0)*sqrt(max(0.5*(wr-w.x),0.0)));
    vec2 zs=0.5*(vec2(1.0,0.0)+sq);
    float sxf=exp2(-uZX.x*uZX.y*uZX.z);
    // No auto pan: zoom about z* where it sits, rather than gliding onto it.
    vec2 base=zs+(ctrIn-zs)*exp2(-(ex-0.75));
    ctr=mix(zs,base,sxf);
  }
  // uCamYaw is the manual rotation on the 2D families (drag / right stick).
  // Applied before the center offset, so it turns the image about the middle of
  // the frame and the subject never leaves the screen — which is why these
  // scenes rotate instead of panning.
  p=p*rot((kind!=2?uTime*0.03*uSpeed*uSpin:0.0)+uCamYaw+uCamRoll+rotAdd);
  // uPan is pre-rotated on the host into fractal space, so a push left is
  // screen-left at any orientation without costing this program a matrix.
  // The SWEEP rotation is the exception and has to be applied to it here: the
  // endless zoom scales and turns the plane about the anchor, so a frame parked
  // off the anchor only lands back on itself if its offset turns with it. It
  // did not, so the loop was exact at the anchor and drifted everywhere else --
  // panning away from the origin broke the wrap.
  // The plane is no longer folded into a repeating cell here. The fold made
  // travel periodic: push far enough one way and the view you had just left
  // came back in from the opposite edge, which read as the image sliding
  // sideways under itself rather than as arriving anywhere new.
  p+=ctr+(uPan*rot(rotAdd))*sc*2.0;
  float pxs0=max(max(fwidth(p.x),fwidth(p.y)),1e-9);
  gPx=pxs0;
    vec2 c,z;
  if(kind==1){ c=jc; z=p; }
  // Sine Lambda's |c| has to exceed 1 or the origin is attracting and the whole
  // plane converges — the scene was blank until c re was at maximum. Centered on
  // 1.5 now, so mid-slider is the strongest banding and the travel stays inside
  // the range where structure exists.
  else if(kind==2){ c=vec2(1.5+(uCA-0.5)*1.3, (uCB-0.5)*1.1); z=p*2.4; }
  // Mandelbrot: Seed re / Seed im start the orbit at z0 instead of 0. They used
  // to add an offset to c, and since c IS the plane coordinate that was only a
  // pan. A seed reshapes the set itself (it is a slice through the 4D
  // Julia-Mandelbrot space): bulbs swell, split and tear open. Centered is
  // the classic set. Held at 0 in the endless loop, whose anchor is only
  // self-similar for z0 = 0, so a seed there would show at every wrap.
  else { c=p; z=uZLoop<0.5 ? vec2(uCA-0.5,uCB-0.5)*1.3 : vec2(0.0); }
  float fold=clamp(uMorph,0.0,1.0);
  float odk=orbitKeep();
  // The escape loop is the whole cost of this program. The ceiling was 900,
  // which the driver could not schedule alongside the trap, the stripe
  // accumulator and the Sine-Lambda transcendental branch in one body — a 2D
  // scene hung the GPU before it ever drew. 400 is the cap; past that the extra
  // iterations only refine boundary filaments finer than a pixel.
  // bud is 1/taps for the endless-zoom stack, floored so the layer carrying the
  // frame keeps its detail rather than all three going coarse.
  // iex, not ex: the iteration budget is frozen across a loop sweep. Deriving
  // it from the live depth meant the count stepped back by a whole sweep's
  // worth at every wrap, and since the count sets how far the escape bands
  // resolve, the picture visibly coarsened for a frame -- the stutter between
  // levels. Self-similar zoom holds the same amount of detail on screen the
  // whole way round, so one budget for the sweep is also the honest one.
  int maxi=int(max((60.0+iex*54.0)*fiE()*max(bud,0.55)*uZIter, 32.0));
  maxi=int(min(float(maxi), mix(400.0,260.0,uSmooth)))+int(ceil(gZOff));
  float i=0.0,m=0.0;
  vec2 dz=vec2(1.0,0.0);
  // Interior coordinate for Tiles: the orbit's derivative along itself, with
  // its scale kept in lw so a long contraction never underflows.
  vec2 dw=vec2(1.0,0.0); float lw=0.0;
  float sf=sfreq(sfScale()), st=0.0, sn=0.0, tr=1e9;
  vec2 pzr=vec2(1e9); float pkr=0.0, pkn=1.0; bool pj=isJewel(); gPer=0.0;
  vec3 tw; float tr0; trapCfg(tw,tr0);
  bool dp = uDeep>0.5 && kind==0;
  // Deep zoom measures its derivative in frame units (dz/2.6 below), so the
  // Line view's pixel size has to be in the same units.
  float gpd=2.6*max(max(fwidth(uv.x),fwidth(uv.y)),1e-9);
  if(dp) gPx=gpd;
  if(dp){
    vec2 q=uv*rot(uTime*0.03*uSpeed*uSpin+uCamYaw+uCamRoll)+uPan*2.0;
    vec2 dr=uDeepRot*uDeepPix;
    vec2 dc=uDeepOff+cmul(q,dr), d=vec2(0.0);
    int mr=0; dz=vec2(0.0);
    // Uniform bound, not a constant: a constant 16384 invites the compiler to
    // unroll it, which is a boot-time hang on ANGLE.
    for(int k=0;k<uDeepMax;k++){
      vec2 Zm=texelFetch(uOrb,ivec2(mr&4095,mr>>12),0).xy;
      z=Zm+d;
      dz=2.0*cmul(z,dz)+dr;
      d=2.0*cmul(Zm,d)+cmul(d,d)+dc;
      mr++;
      z=texelFetch(uOrb,ivec2(mr&4095,mr>>12),0).xy+d;
      m=dot(z,z);
      float ang=atan(z.y,z.x), lz=sqrt(m);
      float sv=0.5+0.5*sin(sf*ang); st=st*odk+sv; sn=sn*odk+1.0; gStL=sv;
      tr=min(tr+(1.0-odk)*0.25, trapD(z,lz,tw,tr0));
      if(m>256.0) break;
      i+=1.0;
      if(m<dot(d,d)||mr>=uRefLen-1){ d=z; mr=0; }
    }
    maxi=uDeepMax; dz/=2.6;
  } else
  for(int k=0;k<maxi;k++){
    if(kind==2){
      // Sine Lambda: z <- c * sin(z). Transcendental, so it escapes through
      // bands rather than a cardioid boundary -- nothing like the Mandelbrot.
      vec2 sz=vec2(sin(z.x)*cosh(z.y), cos(z.x)*sinh(z.y));
      vec2 dsz=vec2(cos(z.x)*cosh(z.y), -sin(z.x)*sinh(z.y));
      dz=cmul(c,cmul(dsz,dz));
      dw=cmul(c,cmul(dsz,dw));
      z=cmul(c,sz);
    } else {
      if(kind==3) z=mix(z,abs(z),fold);
      if(kind==3) z.y=-z.y;
      dz=2.0*cmul(z,dz)+(kind==0?vec2(1.0,0.0):vec2(0.0));
      // The Mandelbrot's orbit starts at 0, where the factor would zero the
      // product for good; its first step is skipped.
      if(k>0 || kind!=0) dw=2.0*cmul(z,dw);
      z=vec2(z.x*z.x-z.y*z.y,2.0*z.x*z.y)+c;
    }
    { float qw=dot(dw,dw); if(qw<1e-16){ dw*=1e8; lw-=18.420681; } else if(qw>1e16){ dw*=1e-8; lw+=18.420681; } }
    m=dot(z,z);
    float ang=atan(z.y,z.x), lz=sqrt(m);
    float sv=0.5+0.5*sin(sf*ang); st=st*odk+sv; sn=sn*odk+1.0; gStL=sv;
    tr=min(tr+(1.0-odk)*0.25, trapD(z,lz,tw,tr0));
    if(pj) perStep(z,float(k),pzr,pkr,pkn);
    if(m>256.0) break;
    i+=1.0;
  }
  bool inside = i>=float(maxi)-0.5;
  float ish = dp ? max(i-uDeepBase,0.0) : i;
  float msh = dp ? max(uDeepShade-uDeepBase,32.0) : float(maxi);
  vec3 outc = inside ? esc_in(tr,st,sn,dz,msh) : esc_shade(ish,msh,m,z,dz,st,sn,tr);
  // Tiles inside the set. Every point of a bulb is drawn onto the same
  // attracting cycle, and the orbit's mean contraction per step (rho, the log
  // of its derivative along itself over the steps taken) runs from 0 on the
  // bulb's rim to minus infinity at its nucleus: the bulb's own radial
  // coordinate. Terraces of it are rings centered on each nucleus, flowing
  // slowly outward, each lit along its bevel with a seam that glows on the
  // beat. Derivatives are taken here, before any branch on the inside test.
  if(uTile>0.5 && !dp){
    float rho=(lw+0.5*log(max(dot(dw,dw),1e-30)))/max(i,1.0);
    // The bulb's angle. From the point the orbit settled on, step round its
    // cycle until it comes back, multiplying the derivative on the way: that
    // product is the cycle's multiplier, and its argument is the internal
    // angle, constant along spokes from the nucleus to the rim. Only for the
    // quadratic maps; the bound is kept out of the compiler's reach so the
    // loop is not unrolled.
    float ia=0.0; float hasA=0.0;
    if(inside && (kind==0 || kind==1)){
      vec2 w=z, lam=vec2(1.0,0.0), lb=vec2(1.0,0.0); float bd=1e9;
      int PN=48+min(0,int(abs(uTime)));
      for(int k=1;k<PN;k++){
        lam=2.0*cmul(w,lam);
        w=vec2(w.x*w.x-w.y*w.y,2.0*w.x*w.y)+c;
        float d=dot(w-z,w-z);
        if(d<bd*0.25 || d<1e-12){ bd=d; lb=lam; if(d<1e-10) break; }
      }
      ia=atan(lb.y,lb.x)/6.2831853+0.5; hasA=1.0;
    }
    float rv=log2(max(-rho,1e-5))*2.2-uTime*0.10*uSpeed;
    // Spokes: more of them on the outer terraces, so tiles stay about square
    // as the rings widen toward the rim.
    float NS=6.0;
    float av=ia*NS+uTime*0.03*uSpeed;
    float rfw=fwidth(rv), afw=min(fwidth(av),fwidth(fract(av+0.5)));
    float ru=fract(rv), rk=mod(floor(rv),2.0);
    float rw=(1.0-smoothstep(0.12,0.4,rfw));
    if(inside){
      float au=fract(av), ak=mod(floor(av),2.0);
      float aw2=(1.0-smoothstep(0.1,0.35,afw))*hasA;
      float par=mod(rk+ak*aw2,2.0);
      // Each tile a scale (scaleTile) rooted on the nucleus side, so a bulb
      // reads as petals closing in on its center. Neighboring tiles step in
      // VALUE, not hue; the hue only drifts slowly along the ramp toward the
      // nucleus. Where the spokes are too fine to draw (aw2 0) the scales
      // widen into whole domed rings. A light wave rolls in toward the nucleus.
      vec3 iac=pal(0.55+uBass*0.3), icp=comp(iac);
      vec3 ib=pal(rv*0.035+uHigh*0.2)*mix(0.42,0.95,par);
      vec2 tcu=vec2(mix(0.5,au,aw2), ru);
      float iew=max(max(rfw,afw*aw2)*1.4,0.02);
      float iwv=pow(1.0-fract(rv*0.125-uTime*0.22*uSpeed),5.0)*(0.6+uBass*uReact*1.4);
      vec3 ic=scaleTile(tcu,iew,ib,iac,icp,iwv);
      outc=mix(outc,ic,rw);
    }
  }
  // Orbit traces. Three seeds slide round the edge of the set and their orbits
  // are drawn on top as glowing polylines, so the empty field carries the
  // dynamics that made the shape. Parameter-plane families seed c on the main
  // cardioid and follow 0; Julia seeds z on a circle under its own constant.
  if(uField>1.5 && kind!=2 && !dp){
    float pxs=pxs0;
    float dl=1e9, dd=1e9;
    for(int s=0;s<3;s++){
      float th=uTime*0.04*uSpeed+float(s)*2.0944;
      vec2 e=vec2(cos(th),sin(th));
      vec2 oc, ow;
      if(kind==1){ oc=jc; ow=e*(0.55+0.15*sin(th*1.7)); }
      else { oc=(0.5*e-0.25*cmul(e,e))*0.975; ow=vec2(0.0); }
      vec2 pv=ow;
      for(int k=0;k<60;k++){
        if(kind==3){ ow=mix(ow,abs(ow),fold); ow.y=-ow.y; }
        ow=cmul(ow,ow)+oc;
        if(dot(ow,ow)>16.0) break;
        dl=min(dl,fSeg(p,pv,ow)); dd=min(dd,length(p-ow)); pv=ow;
      }
    }
    float og=0.7+uBass*uReact*0.6;
    outc+=(pal(0.60+uHigh*0.2)*exp(-dl/pxs*0.8)*0.45+pal(0.95)*exp(-dd/pxs*0.35)*0.85)*og;
  }
  return outc;
}

// Endless zoom by SELF-SIMILAR RE-CENTRING. The stacked-layer version is gone.
// Crossfading octaves could only ever hide the wrap, and hiding it cost a tap
// per layer on the most expensive program in the set — the third layer is what
// hung the app. This does not hide the wrap, it removes it: park the camera on
// a point the fractal is genuinely self-similar about, and zoom by exactly the
// ratio that maps the neighborhood onto itself. One sweep later the frame
// holds the same picture it started with, so there is no seam to cover and one
// tap is enough.
//
// Two anchors, because the two kinds of set repeat for different reasons:
//
// Mandelbrot — the Feigenbaum point, c = -1.4011551890920506, the limit of the
// period-doubling cascade. The set is asymptotically self-similar there with
// ratio delta = 4.669201609, real and positive, so the zoom needs no rotation.
// Asymptotically means the match improves with depth, which is why the sweep
// starts at 2^-9 rather than at the top.
//
// Julia — the repelling fixed point z* = (1+sqrt(1-4c))/2, where the multiplier
// is L = 2z*. Koenigs says the map is linearly conjugate to multiplication by L
// near there, so the set really is self-similar about z* with ratio |L| and a
// rotation of arg(L). Rotating as well as scaling is what keeps the spiral arms
// registered through the wrap; scaling alone would twist them one turn per
// sweep. The ratio floor is for c near the boundary, where |L| approaches 1 and
// a full period would otherwise take an unusable amount of zoom.
vec3 escape2(vec2 uv,int kind){
  bool lp=uZLoop>=0.5;
  float zt=lp ? uZoom-floor(uZoom) : clamp(uZoom,0.0,1.0);
  // ONE call site, always. esc2at carries the escape loop, so every textual
  // call to it is another inlined copy of up to 400 iterations for the
  // compiler to unroll — two returns here took the mode-6 compile from tens of
  // milliseconds to over ten seconds and hung the app at boot. Both paths
  // resolve their framing into locals and fall through to a single return.
  // One path. The Feigenbaum point and its delta, a Julia repelling fixed point
  // and its multiplier, and Sine Lambda's lambda at the origin all arrive as
  // the same three numbers now — see zLoopParams on the host.
  float ex=uMode==7 ? 0.75+zt*7.75 : fhEx(zt,2.1); float rt=0.0; float iex=ex;
  vec2 anchor=uMode==7 ? uCtr : fhCtr(uCtr,ex);
  if(lp){ ex=zlFrame(rt,anchor); iex=uFHome.z+3.0; }
  return esc2at(uv,kind,ex,anchor,rt,1.0,iex);
}

#endif
#ifdef P_E2B
// Magnet (E2B_K 0), Phoenix (1), Newton (2), Ship Julia (3) and Celtic (4) are
// each compiled as their own program: kind arrives as the constant E2B_K, so
// every other scene's branch folds away. One shared program carried all five.
#ifndef E2B_K
#define E2B_K 0
#endif
vec3 escape2b(vec2 uv,int kind){
  // Same endless-zoom framing as escape2: the host hands over an anchor the
  // family is linearly self-similar about plus the log2-ratio and rotation of
  // its multiplier, and the sweep walks exactly one period of that similarity.
  // Multibrot and Celtic are parameter-plane, so their anchor is a measured
  // period-doubling cascade limit; Phoenix, Newton and Ship Julia are drawn in
  // the dynamical plane, so theirs is a repelling cycle. Either way it arrives
  // as the same three numbers and costs this program no extra tap.
  bool lp=uZLoop>=0.5;
  float zt=lp ? uZoom-floor(uZoom) : clamp(uZoom,0.0,1.0);
  float rt2=0.0; vec2 ctr2; float ex;
  if(lp) ex=zlFrame(rt2,ctr2); else { ex=fhEx(zt,2.1); ctr2=fhCtr(uCtr,ex); }
  float iex=lp ? uFHome.z+3.0 : ex;
  float sc=2.8*exp2(-ex);
  float pw0=2.0+uMorph*4.0+(uCA-0.5)*1.2+uMid*uReact*0.6;
  vec2 p=uv*sc*rot(uTime*0.02*uSpeed*uSpin+uCamYaw+rt2)+ctr2+(uPan*rot(rt2))*sc*2.0;
  gPx=max(max(fwidth(p.x),fwidth(p.y)),1e-9);
    float ca=(uCA-0.5)*1.5, cb=(uCB-0.5)*1.5;
  if(kind==2){
    vec2 z=p*2.2+vec2(1e-4);
    float i=0.0;
    int mi=int(clamp(40.0*fi(),20.0,80.0))+int(ceil(gZOff));
    for(int k=0;k<mi;k++){
      vec2 z2=cmul(z,z);
      vec2 dz=cdiv(cmul(z2,z)-vec2(1.0,0.0), 3.0*z2);
      z-=dz*(0.75+uCA*0.5);
      if(dot(dz,dz)<1e-7) break;
      i+=1.0;
    }
    float ang=atan(z.y,z.x)/6.28318;
    float sh=1.0-clamp((i-gZOff)/(40.0*fi())*1.2,0.0,0.92);
    return pal(ang+uCB*0.5+uHigh*0.3)*sh*1.15+uBeat*0.12;
  }
  vec2 z,c,zp=kind==1 ? uZAux.xy : vec2(0.0);
  float pw=pw0;
  // Magnet is a Julia set of the magnet map now: drawn in its own plane, where
  // it has repelling cycles to loop on (its parameter plane only repeats
  // approximately). Drift / Twist move c.
  if(kind==0){ c=vec2(1.9+(uCA-0.5)*0.8, 0.3+(uCB-0.5)*0.6); z=p; }
  else if(kind==1){ c=vec2(0.5667+ca*0.35, -0.5+cb*0.35); z=p; }
  // Ship Julia: each slider spans only the half that still has a set; above
  // the old midpoint c leaves the connected region and the plane goes empty.
  else if(kind==3){ float ca3=(uCA*0.5-0.5)*1.5, cb3=(uCB*0.5-0.5)*1.5; c=vec2(-1.12+ca3*0.17, 0.035+cb3*0.26); z=p; }
  // Celtic is a Celtic JULIA set now, for the same reason as Magnet. c drift
  // walks c along the diagonal; c re / c im move it freely.
  else { c=vec2(-1.25+(uCA-0.5)*0.4+(uMorph-0.5)*0.15, 0.05+(uCB-0.5)*0.4+(uMorph-0.5)*0.15); z=p; }
  int maxi=int(min(max((56.0+iex*50.0)*fiE()*uZIter, 32.0), mix(400.0,260.0,uSmooth)));
  // Ship Julia past ~150 iterations resolves dust finer than a pixel: static.
  if(kind==3) maxi=min(maxi,int(mix(90.0,150.0,clamp(iex/6.0,0.0,1.0))));
  maxi+=int(ceil(gZOff));
  float i=0.0,m=0.0;
  vec2 dz=vec2(1.0,0.0);
  float sf=sfreq(sfScale()), st=0.0, sn=0.0, tr=1e9;
  vec2 pzr=vec2(1e9); float pkr=0.0, pkn=1.0; bool pj=isJewel(); gPer=0.0;
  float odk=orbitKeep();
  vec3 tw; float tr0; trapCfg(tw,tr0);
  for(int k=0;k<maxi;k++){
    // derivative of the local power map — good enough for shading on the
    // non-analytic (abs) variants too
    dz=pw*cmul(cpow_d(z,pw-1.0),dz);
    if(kind==0){
      // MAGNET (type I), from the renormalization of the Ising model:
      // z <- ((z^2 + c - 1) / (2z + c - 2))^2. Two fates: escape to infinity,
      // or settle on the fixed point z = 1, so the set has a Mandelbrot-like
      // bulb plus a second, attracting basin with its own filigree. Morph bends
      // the "-1" toward the type-II-like shift, Cst B adds an imaginary twist.
      vec2 cc2=c;
      float sh=mix(0.7,1.3,uMorph);
      vec2 nm=cmul(z,z)+cc2-vec2(sh,0.0);
      vec2 dn=2.0*z+cc2-vec2(2.0*sh,0.0);
      vec2 q=cdiv(nm, dn+vec2(1e-9,0.0));
      z=cmul(q,q);
      vec2 dq=z-vec2(1.0,0.0);
      if(dot(dq,dq)<1e-6){ i+=(1.0-dot(dq,dq)*1e6)*0.0; m=dot(z,z); break; }
    } else if(kind==99){
      // (retired) Multibrot with a COMPLEX exponent. Cst B was computed into cb here and
      // then never read on this branch — control 9 did nothing on the scene.
      // Giving the exponent an imaginary part is the honest thing to put there:
      // z^(pw+iq) = exp((pw+iq)(ln r + iθ)), which winds the lobes into
      // logarithmic spirals instead of leaving them radial. It is the same
      // family, one parameter wider, and q=0 reproduces the old image exactly —
      // which is where the 0.5 default sits, so no preset changes look.
      float r=length(z);
      float lr=log(max(r,1e-9)), a0=atan(z.y,z.x);
      float q=cb*0.45;
      float mg=exp(pw*lr - q*a0);
      float a=pw*a0 + q*lr;
      z=mg*vec2(cos(a),sin(a))+c;
    } else if(kind==1){
      // Morph is the memory weight: 0 collapses Phoenix to a plain Julia.
      vec2 nz=cmul(z,z)+vec2(c.x,0.0)+c.y*zp*mix(0.15,1.7,uMorph);
      zp=z; z=nz;
    } else if(kind==3){
      // Always the full Burning Ship abs — the half-folded states in between
      // were neither one thing nor the other, and Morph is orbit length now.
      z=abs(z); z=cmul(z,z)+c;
    } else {
      vec2 z2=cmul(z,z);
      // Morph folds between Mandelbrot and the Celtic abs on the real part.
      // Cst B now folds the IMAGINARY part on the same continuum, which is the
      // Buffalo set at full travel and Celtic at zero. Same reason as Multibrot
      // above: cb was dead on this branch, and the second fold is the control
      // this family actually has to offer.
      // Fold floor 0.25: an unfolded (Mandelbrot) state framed on the Celtic
      // center is empty field.
      // Full Celtic fold: every branch stays conformal (or anti-conformal),
      // which is what the loop's similarity needs.
      z=vec2(abs(z2.x),z2.y)+c;
    }
    m=dot(z,z);
    float ang=atan(z.y,z.x), lz=sqrt(m);
    float sv=0.5+0.5*sin(sf*ang); st=st*odk+sv; sn=sn*odk+1.0; gStL=sv;
    tr=min(tr+(1.0-odk)*0.25, trapD(z,lz,tw,tr0));
    if(pj) perStep(z,float(k),pzr,pkr,pkn);
    if(m>256.0) break;
    i+=1.0;
  }
  if(i>=float(maxi)-0.5) return esc_in(tr,st,sn,dz,float(maxi));
  return esc_shade(i,float(maxi),m,z,dz,st,sn,tr);
}

#endif
#ifdef P_TUN
vec3 tunnel(vec2 uv){
  { vec2 o=uPan*0.6; float l=length(o), L=0.7; uv+= l>L ? o*(L/l) : o; }
  float t=uTime*uSpeed;
  float a=atan(uv.y,uv.x), r=length(uv);
  float seg=floor(mix(4.0,14.0,uMorph)+uCA*8.0);
  a=abs(mod(a*seg/6.28318,1.0)-0.5)*2.0;
  // Depth down the barrel: monotonic travel plus the 1/r wall projection. The
  // bass term that used to sit here has moved into uTravel's rate, so the beat
  // accelerates the flight rather than sliding the whole tunnel back and forth.
  float z=uTravel*0.55+1.0/max(r,0.06)*0.55+uJump;
  float f=fbm(vec2(a*3.4,z*1.2));
  float band=sin((z+f*1.4)*mix(2.5,14.0,uDetail))*0.5+0.5;   // Detail: ring count
  // Hue keyed to depth, so each ring carries its own color past the camera
  // instead of the whole barrel changing color at once.
  vec3 col=pal(f*1.6+z*0.26+uHigh*0.3)*pow(band,mix(0.5,4.0,uCC));   // Cst C: band edge
  col*=0.75+0.55*band*(0.4+uBass*uReact);
  col*=smoothstep(0.0,0.35,r)*(1.6-r*0.7);
  col+=pal(0.5)*uLoud*0.28*exp(-r*2.2)*(0.3+uCB*2.2);        // Cst B: core bloom
  return col+uBeat*0.14;
}

#endif
#ifdef P_FLW
vec3 flow(vec2 uv){
  { vec2 o=uPan*0.8; float l=length(o), L=0.7; uv+= l>L ? o*(L/l) : o; }
  float t=uTime*0.22*uSpeed;
  vec2 p=uv*mix(1.4,0.45,uZoom);
  float warp=1.1+uMorph*2.4+uCA*1.8+uMid*uReact*1.2;
  float oct=fi();                                              // Iter: fbm octaves
  vec2 q=vec2(fbm(p*oct+vec2(t,0.0)),fbm(p*1.3*oct-vec2(0.0,t*1.3)));
  vec2 s=vec2(fbm(p*oct+q*warp+vec2(1.7,9.2)+t*0.5),fbm(p*oct+q*warp+vec2(8.3,2.8)-t*0.4));
  float v=fbm(p*oct+s*warp*1.2);
  float d=length(uv);
  float fil=mix(1.0,7.0,uDetail);                              // Detail: filament count
  vec3 col=pal(v*1.9*fil*0.32+d*0.2+uHigh*0.35);
  col*=pow(clamp(v*1.5,0.0,1.5),mix(0.6,3.4,uCC));            // Cst C: contrast
  col+=pal(0.3+uBass*0.4)*uLoud*0.3*exp(-d*1.4)*(0.3+uCB*2.2); // Cst B: core bloom
  return col+uBeat*0.13;
}


// Two more 2D families. Lyapunov (kind 0) is not escape-time at all: it runs
// the logistic map with two growth rates alternating on a fixed sequence and
// integrates log|f'|, so negative exponent = stable = solid, positive = chaos.
// Spider (kind 1) is escape-time with c drifting along the orbit.
#endif
#ifdef P_E2C
// Each of Lyapunov (E2C_K 0), Spider (1) and Harmony (2) is compiled as its own
// program with only its own code, chosen by E2C_K at compile time. As one
// program with a runtime switch, every scene carried all three: Lyapunov's
// lighting takes screen derivatives after a variable-length loop inside a
// branch, the D3D compiler's worst case, and Harmony's link ran for minutes
// and took the GPU process with it.
#ifndef E2C_K
#define E2C_K 1
#endif
vec3 escape2c(vec2 uv,int kind){
  bool lp=uZLoop>=0.5;
  float zt=lp ? uZoom-floor(uZoom) : clamp(uZoom,0.0,1.0);
  // Harmony's bounded range opens a full octave wider than the others. Its
  // subject is the whole figure, which spans about 1.2 either side of the
  // origin, and the common 2.1-octave start frames a patch a fifth that size.
  float exB = uMode==39 ? 1.0 : 2.1;
  float rt3=0.0; vec2 ctrL=vec2(0.0); float ex;
  if(lp) ex=zlFrame(rt3,ctrL); else ex=fhEx(zt,exB);
  float iex=lp ? uFHome.z+3.0 : ex;
  float sc=2.8*exp2(-ex);
  // Harmony's constant has to be known BEFORE the sampling point, because the
  // frame has to undo the tilt the constant causes. For z^4+c with c = R e^(i0)
  // the substitution z = e^(i0/3) w conjugates the map to the same family at
  // argument zero, so the set is the resting set turned by exactly a third of
  // the key angle. Subtracting that here keeps the figure upright while the
  // key still moves it -- a modulation tilts it a little instead of rolling it.
  float hth=atan(uTonal.y,uTonal.x)+1.5707963+(uCB-0.5)*2.0;
  float hclar=clamp(length(uTonal)*2.2,0.0,1.0);
  // Near the connectedness boundary of the quartic the set is a symmetric body
  // with a cleft at the top and feathered arms; measured, it disconnects just
  // above 0.478, so clarity walks a narrow band under that. A clear triad sits
  // closest to the boundary and has the thinnest, most intricate arms, which is
  // the same reading the quadratic version had, on a family whose symmetry is
  // four-fold rather than two.
  float hrad=mix(0.455,0.476,hclar)+(uCA-0.5)*0.02+uChordChg*0.006;
  // Upright: the time spin is dropped for this scene. A figure whose whole
  // point is its symmetry cannot be rolling.
  float hspin = uMode==39 ? -hth/3.0 : uTime*0.02*uSpeed*uSpin;
  vec2 ctr3=lp?ctrL:fhCtr(uCtr,ex);
#if E2C_K==2
  {
    // Zoomed out the figure stays centered; zooming in, the frame glides off the
    // origin (a flat interior with banding) onto the most repelling fixed point
    // of z^4+c. That point lies on the set itself, so detail never runs out.
    vec2 ch=hrad*vec2(cos(hth),sin(hth)); vec2 best=vec2(0.0); float bm=-1.0;
    for(int g=0;g<4;g++){
      float ga=1.5707963*float(g)+0.4; vec2 zf=1.05*vec2(cos(ga),sin(ga));
      for(int k=0;k<12;k++){ vec2 z2=cmul(zf,zf), z3=cmul(z2,zf); zf-=cdiv(cmul(z2,z2)-zf+ch, 4.0*z3-vec2(1.0,0.0)); }
      float mu=4.0*pow(length(zf),3.0); if(mu>bm){ bm=mu; best=zf; }
    }
    if(!lp) ctr3=mix(ctr3,best,smoothstep(1.7,3.4,ex));
  }
#endif
  vec2 p=uv*sc*rot(hspin+uCamYaw+rt3)+ctr3+(uPan*rot(rt3))*sc*2.0;
  gPx=max(max(fwidth(p.x),fwidth(p.y)),1e-9);
#if E2C_K==0
  {
    // The Lyapunov exponent of the complex logistic map z <- r z (1-z), taken
    // over each point of its own plane. The old plot was the real map's
    // (a,b) parameter plane, which only repeats approximately; this plane has
    // repelling cycles, so the zoom loops exactly. Same reading: stable basin
    // negative and solid, chaos and escape positive. The first gZOff steps are
    // the ones the descent added, spent near the anchor, so they are skipped
    // and the average is the same at every depth of the loop.
    vec2 r=vec2(3.2+(uCA-0.5)*0.8+(uMorph-0.5)*0.3,(uCB-0.5)*0.8);
    vec2 z=p; float sum=0.0, ws=0.0;
    int N=int(clamp(70.0*fi(),30.0,160.0));
    int skp=int(floor(gZOff)); float fr=gZOff-float(skp);
    for(int k=0;k<N+skp+1;k++){
      vec2 d=cmul(r, vec2(1.0,0.0)-2.0*z);
      float w = k<skp ? 0.0 : (k==skp ? 1.0-fr : (k==N+skp ? fr : 1.0));
      sum+=log(max(length(d),1e-12))*w; ws+=w;
      z=cmul(r,cmul(z,vec2(1.0,0.0)-z));
      if(dot(z,z)>1e4) break;
    }
    float lam=sum/max(ws,1.0);
    float tv=clamp(lam*mix(0.8,2.2,uDetail),-1.0,1.0);
    // The exponent is a height field: stable basins rise toward -1, chaos sinks
    // toward +1, and the zero line between is the fold. Lighting its screen
    // gradient turns the flat color-by-number plates into the lit, ribboned
    // shells the Lyapunov plot is known for, so the swallows read as forms.
    vec2 lg=vec2(dFdx(tv),dFdy(tv));
    vec3 ln=normalize(vec3(-lg*9.0/(1.0+length(lg)*5.0),1.0));
    vec3 lL=normalize(vec3(0.62,0.74,0.80));
    float ldif=clamp(dot(ln,lL),0.0,1.0);
    float lspc=pow(clamp(dot(reflect(-lL,ln),vec3(0.0,0.0,1.0)),0.0,1.0),24.0);
    vec3 sk=pal(0.62-tv*0.5+uHigh*0.3+uCC*0.4);
    // Chaos sits on the complement of the stable hue and a long way down in
    // value, so the two regimes separate by hue and by brightness at once
    // instead of being two arbitrary taps on the same ramp.
    vec3 col = lam<0.0 ? sk*(0.10+0.95*(-tv))*(0.40+0.85*ldif)+mix(sk,vec3(1.0),0.5)*lspc*0.45*(-tv)
                       : mix(pal(0.06+tv*0.55+uMid*0.25), comp(sk), 0.55)*(0.06+0.55*tv)*(0.55+0.6*ldif);
    return col*(0.8+0.5*uLoud)+uBeat*0.1;
  }
#else
  // Spider (kind 1) and Harmony (kind 2) share ONE escape loop and one call
  // to each shading function. They used to be separate loops, each with its
  // own esc_in/esc_shade call (plus a third loop for a Golden Wave scene that
  // no preset reaches). D3D inlines every call site and every loop body, so
  // that program took long enough to link that the GPU reset while Harmony
  // was building. The step differs by kind; the bookkeeping is shared.
  //
  // Harmony: circle of fifths mapped onto z <- z^4 + c with c = r*e^(i0). The
  // tonal centroid is already an angle on the fifths circle, so a IV-V-I is a
  // short continuous walk through shape space. The quartic is invariant under
  // every quarter turn, so with c on the axis the arms fall two above and two
  // below with a cleft between the upper pair. Radius (hrad) rides tonal
  // clarity: a clear triad sits near the connectedness boundary, where the
  // arms are thinnest. Derivative 4z^3 by the chain rule, for the relief.
  // Spider: z <- z^2 + c, c <- c/2 + z.
  const bool hq = E2C_K==2;   // compile-time: the other step is dropped
  vec2 z = hq ? p*(1.0-uChordChg*0.05) : p;
  // Spider starts on the slice c = s z through its fixed point at the origin,
  // which crosses the stable direction, so the picture repeats by 3/2 there.
  // Cst A / B turn and stretch the slice.
  vec2 c = hq ? hrad*vec2(cos(hth),sin(hth)) : cmul(p, vec2(1.0+(uCA-0.5)*0.8,(uCB-0.5)*0.8));
  int maxi=int(min(max((56.0+iex*46.0)*fiE()*uZIter, 32.0), mix(400.0,260.0,uSmooth)))+int(ceil(gZOff));
  float i=0.0,m=0.0;
  vec2 dz=vec2(1.0,0.0);
  float sf=sfreq(1.0), st=0.0, sn=0.0, tr=1e9;
  vec2 pzr=vec2(1e9); float pkr=0.0, pkn=1.0; bool pj=isJewel(); gPer=0.0;
  for(int k=0;k<maxi;k++){
    if(hq){
      vec2 zq=cmul(z,z);
      dz=4.0*cmul(cmul(z,zq),dz);
      z=cmul(zq,zq)+c;
    } else {
      dz=2.0*cmul(z,dz)+vec2(1.0,0.0);
      z=cmul(z,z)+c;
      c=c*0.5+z;
    }
    m=dot(z,z);
    float sv=0.5+0.5*sin(sf*atan(z.y,z.x)); st+=sv; sn+=1.0; gStL=sv;
    if(pj) perStep(z,float(k),pzr,pkr,pkn);
    tr=min(tr,min(length(z-vec2(0.0,1.0)),min(abs(z.x),abs(z.y))));
    if(m>256.0) break;
    i+=1.0;
  }
  if(i>=float(maxi)-0.5) return esc_in(tr,st,sn,dz,float(maxi));
  return esc_shade(i,float(maxi),m,z,dz,st,sn,tr);
#endif
}

#endif
#ifdef P_MND
// Mandalas: seven scenes built on dihedral symmetry, each compiled as its own
// program (MND_K, like E2C_K) so a scene carries only its own code.
//   0 Rings        concentric rings, n petals per ring doubling outward; each
//                  petal is a Gielis superformula lobe with nested outlines
//   1 Droste       the same petals on log-polar rings: r -> 2r is a symmetry,
//                  so the inward zoom never ends; Spiral shears it into arms
//   2 Chladni      sand on a vibrating round plate, the nodal lines of
//                  J_m(kr) cos(m th), two modes blended
//   3 Quasicrystal n plane waves at angles pi k / n summed
//   4 Julia z^d+c  d-fold symmetric Julia sets, c circling
//   5 Rosette      interlaced {n} stars over a Flower of Life lattice
//   6 Hyperbolic   a ring of n circles orthogonal to the unit circle and a
//                  center circle, inverted in until the point lands outside
//                  all of them: a tiling of the Poincare disk, flowing under
//                  a disk automorphism
// Color plan: one accent (pal), its complement (comp) for ground and shadow,
// neighbors step in value; hue only drifts slowly along the ramp.
#ifndef MND_K
#define MND_K 0
#endif
float gMpx=1e-3;
float mLine(float d,float w){ return 1.0-smoothstep(w, w+gMpx*1.5, abs(d)); }
float superR(float t,float n1,float n23){
  return pow(pow(abs(cos(t)),n23)+pow(abs(sin(t)),n23), -1.0/n1);
}
#if MND_K<=1
// One ring of petals. fr runs 0 at the ring's inner edge to 1 at its outer
// edge, ang is the angle, n the petal count, rw the ring's width on screen,
// r the radius (for round beads), tone the ring's value step.
vec3 ringArt(float fr,float ang,float n,float rw,float r,float tone,float n1,float n23,float nl,vec3 acc){
  vec3 cpl=comp(acc);
  float w=6.2831853/n;
  float th=(fract(ang/w)-0.5)*w;
  // The superformula across one petal, t = n th / 4 from 0 at its center to
  // pi/4 at the seams, normalized so the center is the tip (1) and the seam
  // the base (0); the exponents then decide everything in between (pointed,
  // round, waisted). Raw, the radius barely moved and petals read as rings.
  float r0=superR(0.0,n1,n23), r45=superR(0.7853982,n1,n23), rd=r0-r45;
  rd=abs(rd)<1e-3 ? 1e-3 : rd;
  float s=clamp((superR(n*th*0.25,n1,n23)-r45)/rd,0.0,1.0);
  float edge=0.1+0.82*s;
  float px=gMpx/max(rw,1e-6);
  float inside=1.0-smoothstep(edge-px, edge+px, fr);
  float g=clamp(fr/edge,0.0,1.0);
  float nest=0.0;
  for(int k=1;k<5;k++){
    if(float(k)>nl) break;
    float ek=edge*float(k)/(nl+1.0);
    nest=max(nest, 1.0-smoothstep(px*0.5, px*1.8, abs(fr-ek)));
  }
  // Ground: the complement, dark, with a faint lace of the doubled harmonic.
  float lace=0.5+0.5*cos(2.0*n*ang+fr*6.2831853);
  vec3 col=cpl*(0.07+0.05*lace*smoothstep(0.0,0.3,fr))+acc*0.015;
  vec3 pet=acc*(0.35+0.6*tone)*(0.55+0.6*g*g);
  pet*=1.0-0.55*nest;
  col=mix(col,pet,inside);
  // Outline, bright accent.
  float ol=1.0-smoothstep(px*0.6, px*2.0, abs(fr-edge));
  col=mix(col, acc*1.15+0.12, ol*0.75);
  // A bead past each petal tip, in the complement's light.
  float fb=min(edge+0.09,0.93);
  vec2 bd=vec2((fr-fb)*rw, th*r);
  float bb=1.0-smoothstep(0.055*rw, 0.055*rw+gMpx*1.5, length(bd));
  col=mix(col, cpl*0.8+acc*0.25, bb);
  // Seam between rings.
  float sm=1.0-smoothstep(px*0.4, px*1.6, min(fr,1.0-fr));
  col=mix(col, cpl*0.35, sm*0.8);
  return col;
}
#endif
vec3 mandala(vec2 uv){
  { vec2 o=uPan*0.6; float l=length(o), L=0.7; uv+= l>L ? o*(L/l) : o; }
  vec2 p=uv*exp2(-2.0*uZoom)*rot(uTime*0.03*uSpin+uCamYaw);
  float t=uTime;
  float r=length(p), a=atan(p.y,p.x);
  gMpx=max(max(fwidth(p.x),fwidth(p.y)),1e-5);
  vec3 acc=pal(0.55+uBass*uReact*0.15);
  vec3 cpl=comp(acc);
  vec3 col=vec3(0.0);
#if MND_K==0
  {
    // Rings. Detail = ring count, Morph = petals in the center ring, Cst A =
    // how fast the count doubles outward, Cst B / C the petal shape, Iter the
    // nested outlines. Alternate rings turn opposite ways.
    p*=1.08; r=length(p);
    float R=floor(mix(3.0,9.0,uDetail)+0.5);
    float rr=r*R*(1.0-0.05*uBass*uReact);
    float ri=floor(rr), fr=fract(rr);
    float n0=floor(mix(4.0,16.0,uMorph)+0.5);
    float n=min(n0*exp2(floor(ri*uCA+0.001)), 128.0);
    float dir=mod(ri,2.0)<0.5 ? 1.0 : -1.0;
    float ang=a+dir*t*0.06*(0.4+ri*0.12)+ri*0.37;
    float n1=mix(0.3,5.0,uCB*uCB), n23=mix(0.4,4.0,uCC);
    float nl=floor(uIter*4.0+0.5);
    float tone=mod(ri,2.0)<0.5 ? 0.85 : 0.5;
    acc=pal(0.55+ri*0.03+uBass*uReact*0.15);
    col=ringArt(fr,ang,n,1.0/(R*1.08),r,tone,n1,n23,nl,acc);
    // Past the last ring: dark complement with fading rays.
    float out1=smoothstep(R-0.02,R+0.02,rr);
    float ray=pow(0.5+0.5*cos(a*n0*2.0),8.0)*exp(-(rr-R)*1.6);
    vec3 outc=comp(acc)*0.05+acc*ray*0.12;
    col=mix(col,outc,out1);
    col*=1.0+uBeat*0.15;
  }
#elif MND_K==1
  {
    // Droste: rings in log r, period P. Zooming by e^P maps the pattern onto
    // itself, so the inward drift (and the host's zoom loop) never ends.
    // Spiral (Cst B) shears log r by whole periods per turn, so the seam at
    // the back of the angle lines up ring for ring.
    float P=log(2.0)*mix(0.45,1.4,uDetail);
    float n=floor(mix(4.0,16.0,uMorph)+0.5);
    float sp=floor(uCB*3.99);
    float lr=log(max(r,1e-7));
    float u=(lr - t*0.1*P)/P + sp*a/6.2831853;
    float fr=fract(u);
    float n1=mix(0.3,5.0,uCA*uCA), n23=mix(0.4,4.0,uCC);
    float nl=floor(uIter*4.0+0.5);
    float ang=a+(sp>0.5 ? 0.0 : t*0.03);
    float rw=r*P;            // ring width on screen at this radius
    col=ringArt(fr,ang,n,rw,r,0.75,n1,n23,nl,acc);
    // Rings thinner than a few pixels converge on the center: settle to
    // their average color rather than alias.
    float fine=smoothstep(gMpx*3.0, gMpx*10.0, rw);
    col=mix(acc*0.3+cpl*0.05, col, fine);
    col*=1.0+uBeat*0.15;
  }
#elif MND_K==2
  {
    // Chladni: J_m(x) = (1/pi) int_0^pi cos(m tau - x sin tau) d tau, by the
    // midpoint rule. k for each mode from McMahon's zeros of J_m, so the plate
    // edge (r = 1) sits on a node ring.
    p*=1.12; r=length(p); a=atan(p.y,p.x);
    float m1=floor(mix(1.0,8.0,uMorph)+0.5), s1=floor(mix(1.0,5.0,uCA)+0.5);
    float m2=m1+1.0+floor(uIter*3.0+0.5), s2=max(1.0,s1-1.0+floor(uIter*2.0+0.5));
    float k1=(s1+m1*0.5-0.25)*3.14159265, k2=(s2+m2*0.5-0.25)*3.14159265;
    float x1=k1*min(r,1.2), x2=k2*min(r,1.2);
    float j1=0.0, j2=0.0;
    for(int i=0;i<28;i++){
      float ta=(float(i)+0.5)*(3.14159265/28.0), st=sin(ta);
      j1+=cos(m1*ta-x1*st); j2+=cos(m2*ta-x2*st);
    }
    j1/=28.0; j2/=28.0;
    float b=clamp(uCB+0.3*sin(t*0.21)+uBass*uReact*0.25,0.0,1.0)*1.5707963;
    float u=cos(b)*j1*cos(m1*a)+sin(b)*j2*cos(m2*(a+t*0.02));
    float fw=max(fwidth(u),1e-5);
    float lw=mix(0.8,5.0,uCC);
    float sand=1.0-smoothstep(lw*0.4, lw, abs(u)/fw);
    float gr=hash(floor(gl_FragCoord.xy*0.7));
    sand*=mix(1.0, smoothstep(0.25,0.75,gr), uDetail);
    float plate=1.0-smoothstep(1.0-gMpx*2.0,1.0+gMpx*2.0,r);
    // The plate: dark complement, antinodes catching a little light.
    vec3 pc=cpl*(0.10+0.10*(1.0-r*0.6))+acc*abs(u)*(0.10+uLoud*0.4);
    col=mix(cpl*0.025, pc, plate);
    col=mix(col, acc*1.1+0.15+uBeat*0.2, sand*plate);
    col+=acc*0.5*mLine(r-1.0, gMpx*0.8);
  }
#elif MND_K==3
  {
    // Quasicrystal: sum of n plane waves, directions pi k / n. Equal phases
    // keep the n-fold center; Drift (Cst B) gives each wave its own phase.
    float n=floor(mix(5.0,13.0,uMorph)+0.5);
    float fq=mix(9.0,40.0,uDetail);
    // Radial (Cst A): bends the plane toward a polar grid, rings near the
    // center widening outward.
    vec2 q=p*fq*mix(1.0, 0.55+0.9*sqrt(max(r,1e-4)), uCA);
    float v=0.0;
    for(int k=0;k<13;k++){
      if(float(k)>=n) break;
      float th=3.14159265*float(k)/n;
      v+=cos(dot(q,vec2(cos(th),sin(th)))+t*0.9+uCB*float(k)*2.4);
    }
    v/=n;
    float lv=floor(mix(2.0,9.0,uIter)+0.5);
    float s=0.5+0.5*v*mix(1.6,3.2,uCC);
    float st=floor(clamp(s,0.0,0.999)*lv)/(lv-1.0);
    float fw=max(fwidth(s*lv),1e-4);
    float ed=1.0-smoothstep(0.0,fw*1.5,min(fract(s*lv),1.0-fract(s*lv)));
    col=mix(cpl*0.1, acc*1.2+0.06, st);
    col=mix(col, cpl*0.5+acc*0.1, ed*0.6);
    col*=smoothstep(1.9,0.4,r)*0.85+0.15;
    col*=1.0+uBeat*0.15+uHigh*uReact*0.2;
  }
#elif MND_K==4
  {
    // z <- z^d + c: rotating z by a d-th root of unity rotates z^d by a whole
    // turn, so the Julia set has d-fold symmetry. c is placed by the
    // multiplier lam = s e^(i phi) of a fixed point: z* = (lam/d)^(1/(d-1)),
    // c = z* (1 - lam/d). |lam| < 1 is inside the main component (connected,
    // fat), |lam| = 1 its exact edge, where the sets are most intricate; Cst A
    // is s, phi turns with time and Cst B. A fixed radius instead wandered in
    // and out of the set, which is far from round for d > 2.
    float d=floor(mix(3.0,9.0,uMorph)+0.5);
    float sl=mix(0.7,1.08,uCA)+uBass*uReact*0.03;
    float ph=t*0.05+uCB*6.2831853;
    float zr=pow(sl/d,1.0/(d-1.0)), za=ph/(d-1.0);
    vec2 zs=zr*vec2(cos(za),sin(za));
    vec2 c=cmul(zs, vec2(1.0,0.0)-(sl/d)*vec2(cos(ph),sin(ph)));
    vec2 z=p*1.25;
    float dz=1.0, i=0.0, tr=1e9;
    int N=int(mix(24.0,140.0,uIter));
    float m=0.0;
    for(int k=0;k<N;k++){
      float lz=length(z), az=atan(z.y,z.x);
      dz*=d*pow(lz,d-1.0);
      z=pow(lz,d)*vec2(cos(az*d),sin(az*d))+c;
      m=dot(z,z);
      tr=min(tr,abs(sqrt(m)-0.6));
      if(m>64.0) break;
      i+=1.0;
    }
    if(i>=float(N)-0.5){
      // Inside: the complement, with rings from the orbit's nearest pass.
      float rg=0.5+0.5*cos(tr*mix(20.0,60.0,uDetail));
      col=cpl*(0.08+0.16*rg)+acc*0.1*exp(-tr*12.0);
    } else {
      float lz=sqrt(m);
      float nu=i+1.0-log(log(lz)/log(8.0))/log(d);
      float de=lz*log(lz)/max(dz,1e-12);
      float edg=exp(-de/(gMpx*mix(0.8,4.0,uCC)));
      float band=0.5+0.5*cos(nu*mix(0.4,1.6,uDetail));
      col=mix(cpl*0.035, acc*(0.1+0.45*band), 1.0-exp(-nu*0.16))+(acc*1.1+0.12)*edg;
    }
    col*=1.0+uBeat*0.15;
  }
#elif MND_K==5
  {
    // Rosette: S concentric {n} stars (iq's sdStar), alternate ones turned
    // half a point and counter-rotating; the parity of how many contain the
    // point steps the fill in value. Under them, the Flower of Life: circles
    // of radius h centered on a hex lattice of spacing h, out to Cst B.
    float n=floor(mix(5.0,16.0,uMorph)+0.5);
    float S=floor(mix(1.0,5.0,uDetail)+0.5);
    float lw=gMpx*mix(0.3,2.0,uCC);
    float cnt=0.0, dl=1e9;
    for(int j=0;j<5;j++){
      if(float(j)>=S) break;
      float fj=float(j);
      float rj=0.95*(fj+1.0)/S;
      float sg=mod(fj,2.0)<0.5 ? 1.0 : -1.0;
      vec2 q=p*rot(sg*t*0.04+fj*3.14159265/n);
      float an=3.14159265/n;
      float mm=mix(2.0,n*0.5,uCA);
      float en=3.14159265/mm;
      vec2 acs=vec2(cos(an),sin(an)), ecs=vec2(cos(en),sin(en));
      float bn=mod(atan(q.x,q.y),2.0*an)-an;
      q=length(q)*vec2(cos(bn),abs(sin(bn)));
      q-=rj*acs;
      q+=ecs*clamp(-dot(q,ecs),0.0,rj*acs.y/ecs.y);
      float ds=length(q)*sign(q.x);
      if(ds<0.0) cnt+=1.0;
      dl=min(dl,abs(ds));
    }
    // Flower of Life.
    float h=0.95/max(S,1.0)*mix(0.35,0.6,uIter);
    float fR=uCB*1.0;
    vec2 b1=vec2(h,0.0), b2=vec2(0.5*h,0.8660254*h);
    vec2 lc=vec2(p.x/h - p.y/(1.7320508*h), p.y/(0.8660254*h));
    vec2 l0=floor(lc);
    float df=1e9;
    for(int i=-1;i<3;i++) for(int j=-1;j<3;j++){
      vec2 L=(l0.x+float(i))*b1+(l0.y+float(j))*b2;
      if(length(L)<=fR+1e-3) df=min(df,abs(length(p-L)-h));
    }
    float tone=mod(cnt,2.0);
    vec3 fill=mix(cpl*0.07, acc*(0.18+0.12*cnt), tone);
    fill*=smoothstep(1.15,0.6,r)*0.8+0.2;
    col=fill;
    col=mix(col, acc*0.7+0.05, (1.0-smoothstep(lw*0.5,lw*0.5+gMpx*1.5,df))*0.85);
    col=mix(col, acc*1.15+0.15+uBeat*0.15, 1.0-smoothstep(lw,lw+gMpx*1.5,dl));
  }
#else
  {
    // Hyperbolic: n circles centered at distance 1/cos(pi/n) with radius
    // tan(pi/n) are orthogonal to the unit circle and tangent to each other;
    // inverting in them (and in a center circle of radius Cst A) generates a
    // tiling of the Poincare disk. A disk automorphism z -> (z-b)/(1-conj(b)z)
    // drifts the whole tiling without breaking it.
    float n=floor(mix(3.0,12.0,uMorph)+0.5);
    vec2 z=p*1.02;
    float outside=0.0, ds=1.0;
    float z2=dot(z,z);
    if(z2>1.0){ z/=z2; ds/=z2; outside=1.0; }
    vec2 bq=0.55*uCB*vec2(cos(t*0.11),sin(t*0.07));
    vec2 den=vec2(1.0,0.0)-cmul(vec2(bq.x,-bq.y),z);
    ds*=(1.0-dot(bq,bq))/max(dot(den,den),1e-9);
    z=cdiv(z-bq,den);
    float w=6.2831853/n, d0=1.0/cos(3.14159265/n), rho=tan(3.14159265/n);
    float rc=(d0-rho)*mix(0.0,0.98,uCA);
    float cnt=0.0;
    int N=int(mix(8.0,60.0,uIter));
    for(int i=0;i<N;i++){
      float aa=atan(z.y,z.x);
      aa=mod(aa+0.5*w,w)-0.5*w;
      if(aa<0.0){ aa=-aa; cnt+=1.0; }
      z=length(z)*vec2(cos(aa),sin(aa));
      vec2 q=z-vec2(d0,0.0); float q2=dot(q,q);
      if(q2<rho*rho){ float k=rho*rho/q2; z=vec2(d0,0.0)+q*k; ds*=k; cnt+=1.0; continue; }
      float zz=dot(z,z);
      if(zz<rc*rc){ float k=rc*rc/zz; z*=k; ds*=k; cnt+=1.0; continue; }
      break;
    }
    float dC=abs(length(z-vec2(d0,0.0))-rho);
    float dc=rc>0.0 ? abs(length(z)-rc) : 1e9;
    float dsc=min(dC,dc)/max(ds,1e-12);
    float lw=gMpx*mix(0.3,2.0,uCC);
    float tone=mod(cnt,2.0);
    // A petal rosette in each tile's own center, in tile coordinates.
    float pa=atan(z.y,z.x), pr=length(z);
    float pk=floor(mix(1.0,3.0,uDetail)+0.5);
    float pet=pr-(0.25+0.12*cos(n*pk*pa))*(rc>0.0 ? rc*1.6 : 0.5);
    float petL=1.0-smoothstep(lw, lw+gMpx*1.5, abs(pet)/max(ds,1e-12));
    vec3 fill=mix(cpl*0.08, acc*(0.25+0.35*exp(-cnt*0.08)), tone);
    fill=mix(fill, fill*1.6+acc*0.08, (1.0-smoothstep(-0.02,0.02,pet))*0.5);
    // Tiles smaller than a pixel crowd the rim: fade to their average.
    float tiny=smoothstep(gMpx*0.4, gMpx*4.0, ds*0.3);
    col=fill;
    col=mix(col, acc*1.1+0.12+uBeat*0.15, (1.0-smoothstep(lw,lw+gMpx*1.5,dsc))*tiny);
    col=mix(col, cpl*0.6+acc*0.2, petL*tiny*0.6);
    col=mix(acc*0.12+cpl*0.05, col, tiny*0.85+0.15);
    if(outside>0.5) col*=0.2;
    col+=acc*0.6*mLine(length(p*1.02)-1.0, gMpx);
  }
#endif
  return col;
}
#endif
// Endless zoom, as real functions in the 2D-ONLY block. These were macros in
// the shared header, which is what stopped the 2D scenes building at all:
// expanding zoomLoop2D pasted the five-way dispatch chain in twice, so the
// compiler saw ten inlined copies of the escape-time loops in what is already
// the largest program in the set (eighteen scenes through one shader) and the
// link failed. One function called three times compiles the chain once.
//
// The scale multiplier is exponential and only ever spans ONE octave: over a
// cycle layer A shrinks the frame to half its span (a 2x zoom in) while layer B,
// offset exactly one octave out, grows into the state A started from. Cross-fade
// A to B across the cycle and at the wrap B *is* the new A, so the phase resets
// with nothing on screen changing — no snap to hide, and no accumulating scale
// to lose float precision to. Idle (phase at a whole octave) costs one
// evaluation; only a cycle in progress pays for the second layer.

// Kaleido fold shared by the main pass, the parallax echo and the floor
// reflection, so all three layers of a synth scene agree on symmetry.
vec2 kfold(vec2 p,float sym){
  if(sym<0.5) return p;
  float a=atan(p.y,p.x), r=length(p);
  float seg=6.2831853/sym;
  a=abs(mod(a+seg*0.5,seg)-seg*0.5);
  return r*vec2(cos(a),sin(a));
}

// Audio-rig inputs, set by the host's synUpdate.
// uHist is the spectrum's recent past: 256 bins across, HN rows down, written
// as a ring one row per 1/30 s. REPEAT on T makes the ring continuous, and the
// read never reaches the seam (r stops two rows short), so linear filtering
// blends neighboring moments and the scroll is smooth between pushes.
//   uSynHist: window length in rows (History dial), fraction of a row since
//             the last push, row index of the newest push
//   uSynEv:   kick, hat, chord change, drop — decaying envelopes, already
//             scaled by the Events dial
//   uSynCam:  tilt, roll, push, figure/ground invert — the phrase variation
//   uSynVar:  hue shift, extra mirrors, chord turn (eased step count), breakdown
uniform sampler2D uHist;
uniform vec4 uSynHist, uSynEv, uSynCam, uSynVar;
const float HN=128.0;
// age 0 is now, 1 is the far end of the History window.
float histAt(float x,float age){
  float r=clamp(age*uSynHist.x-uSynHist.y,0.0,HN-2.0);
  return texture(uHist,vec2(clamp(x,0.0,1.0),(uSynHist.z-r+0.5)/HN)).r;
}
// Register: where a bin sits on a musical (log frequency) scale, 0 at ~40Hz
// to 1 at ~12kHz. The spectrum row is not log-spaced (the host packs bin x
// from FFT bin x^1.55 of the lower 62%), so bass is only the first few
// percent of x; rigs that spread shapes over the music pick a register and
// read the bin under it, or nearly every shape would be a treble shape.
float regOf(float x){ return clamp((1.55*log2(max(x,1e-3))+8.417)/8.23,0.0,1.0); }
float binOf(float r){ return exp2((r*8.23-8.417)/1.55); }
// Register color: bass red, through orange, yellow, green and cyan, to blue at
// the top. Fixed to the music rather than the palette, so a low note always
// reads red and a high one blue, at Hue 0. The Hue dial turns the whole map
// round the color wheel, one full turn over its range, so at 100 it is back
// to red; the order of the registers never changes. Then the color trim.
vec3 regCol(float r){
  vec3 k=clamp(abs(mod(clamp(r,0.0,1.0)*3.96+uHue*6.0+vec3(0.0,4.0,2.0),6.0)-3.0)-1.0,0.0,1.0);
  return palTrim(mix(vec3(1.0),k,0.96));
}
// Set by synF: the register of whatever covers this pixel, or -1 where nothing
// musical does (floors, traces), which keeps the palette there.
float gReg;
// Also set by synF: the scene's own light falling on the backdrop here (gAmb)
// and the register it comes from (gAmbR, -1 for palette). The background is
// built from this, so it is lit by what is playing instead of being a pattern
// of its own.
float gAmb, gAmbR;
// Also set by synF: how much of the backdrop here lies in a shape's shadow
// (0..1). The key light comes from the upper left, so a shape shades the
// backdrop below and to the right of it: each rig tests its own shapes once
// more at p-SHD, inside the loop it already runs, rather than evaluating the
// whole field a second time.
float gOcc;
const vec2 SHD=vec2(0.055,-0.065);
// Camera sway, set once per pixel in synth(). Layers read it through par():
// the nearer the layer (z toward 0) the further it slides, which is the
// parallax that makes stacked flat layers read as depth.
vec2 gSway;
vec2 par(float z){ return gSway*(1.0-z); }

// Polynomial smooth minimum. Two surfaces that approach bulge into each other
// instead of intersecting, which is what makes the Atom orbs squish off one
// another and off the frame walls.
float smin3(float a,float b,float k){ float h=clamp(0.5+0.5*(b-a)/k,0.0,1.0); return mix(b,a,h)-k*h*(1.0-h); }

// The shape field of every synth scene, factored out of the shading so it can
// be evaluated more than once per pixel: once for the subject, once for the
// reflection in the floor. Besides the mask (v), color (hue) and glow, each
// scene hands back a height (ht) the material pass lights as a surface, and a
// depth (z, 0 near to 1 far) that the shading fogs and dims.
void synF(vec2 p,int k,float dens,float amp,float t,out float v,out float hue,out float glo,out float ht,out float z){
  v=0.0; hue=0.0; glo=0.0; ht=0.0; z=0.0; gReg=-1.0; gAmb=0.0; gAmbR=-1.0; gOcc=0.0;
  // Each audio rig links as its own program with SYN_K defined, so the driver
  // is handed only that scene's branch. Folding k to a constant was not
  // enough: ANGLE's D3D compiler still parses and optimizes every branch
  // before it can drop the dead ones, and that link is synchronous.

#if !defined(SYN_K) || SYN_K==0
  if(k==0){
    // Spectrum: the analyzer and its own recent past, as a bar spectrogram
    // standing on a floor. Seven slices of the history stand in rows, the
    // newest at the front and low in the frame, each older one further back:
    // smaller, higher and fogged. The bars rise from each row's baseline, so a
    // loud moment in front hides the rows behind it and a quiet one lets the
    // past show over it. Painted front to back: the first slice that covers a
    // pixel owns it. Outside a slice's own span there is nothing, rather than
    // the end bins smeared sideways.
    float bars=floor(mix(24.0,96.0,dens));
    for(int i=0;i<7;i++){
      float zi=float(i)/6.0;
      // The kick shoves the front rows toward the viewer.
      float s=(1.0+zi*2.3)*(1.0-uSynEv.x*0.10*(1.0-zi));
      vec2 q=(p-vec2(0.0,-0.62+zi*0.86)-par(zi))*s;
      float x=q.x*0.26+0.5;
      if(x<0.0 || x>1.0 || q.y<-0.02) continue;
      float cx=fract(x*bars);
      float bx=floor(x*bars)/bars;
      // Bars evenly over the registers, a log analyzer: bass as wide as treble.
      float bin=binOf(0.03+bx*0.94);
      float sp=histAt(bin,zi);
      float h=0.02+sp*amp*0.8;
      float m=smoothstep(h,h-0.012*s,q.y)*smoothstep(-0.02,0.0,q.y)
             *smoothstep(0.0,0.12,abs(cx-0.5)*2.0-0.12);
      if(m>0.02){
        float fade=1.0-zi*0.5;
        v=m*fade;
        // Rounded column: a cylinder's profile across the bar is what the
        // material pass lights, so each bar turns a face to the key light.
        float cr=abs(cx-0.5)*2.2;
        ht=sqrt(max(1.0-cr*cr,0.0))*m;
        glo=smoothstep(0.03*s,0.0,abs(q.y-h))*m*(1.4+uSynEv.y*1.5)*fade;
        hue=bx*0.55+sp*0.35+zi*0.10;
        gReg=regOf(bin);
        z=zi;
        break;
      }
    }
    // Backdrop: the newest spectrum as a curtain of light standing behind the
    // rows, each column its register's color, brightest at the floor.
    vec2 qa=(p-vec2(0.0,-0.62)-par(0.0))*0.85;
    float xa=qa.x*0.26+0.5;
    if(xa>0.0 && xa<1.0){
      float ra=0.03+xa*0.94;
      gAmb=histAt(binOf(ra),0.0)*(0.35+0.65*exp(-max(qa.y,0.0)*0.9));
      gAmbR=ra;
    }
    // Shadow: the front row's bars, tested once more up and left of here.
    vec2 qs=(p-SHD-vec2(0.0,-0.62)-par(0.0))*(1.0-uSynEv.x*0.10);
    float xs=qs.x*0.26+0.5;
    if(xs>0.0 && xs<1.0 && qs.y>-0.02){
      float hs0=0.02+histAt(binOf(0.03+floor(xs*bars)/bars*0.94),0.0)*amp*0.8;
      gOcc=smoothstep(hs0,hs0-0.05,qs.y)*smoothstep(-0.02,0.04,qs.y)*0.8;
    }
  }
#endif
#if !defined(SYN_K) || SYN_K==1
  if(k==1){
    // Triangle emitter. For a regular polygon the boundary is r·cos(â) = const,
    // with â the bearing folded into one sector — so reading that value through
    // a logarithm gives nested equilateral triangles, each the same shape at a
    // larger scale. Scrolling the log phase throws them outward forever: an
    // emitter rather than a pulse that runs out of room.
    const float SEC=2.0943951;                    // 2π/3
    // Shells fly toward the camera, so the outer ones are the near ones and
    // slide furthest when the view sways.
    p-=par(1.0-smoothstep(0.1,1.1,length(p)))*0.8;
    // Each chord change turns the emitter 60°, which flips the triangles over.
    float a=atan(p.y,p.x)+t*0.16*uSpin+uSynVar.z*1.0471976;
    float r=length(p);
    float tri0=r*cos(mod(a+SEC*0.5,SEC)-SEC*0.5)*2.0;
    // A twist that grows with depth, so the nest winds away like a tunnel
    // instead of lying flat as a target.
    a+=log(max(tri0,1e-3))*0.35*sin(t*0.11);
    float aa=mod(a+SEC*0.5,SEC)-SEC*0.5;
    float tri=r*cos(aa)*2.0;                      // 1.0 on the inscribed triangle
    // Each shell carries the spectrum from the moment it left the center: the
    // bin under each point of its edge, read at the shell's own age, dents the
    // outline, so the music is printed on the shells and carried outward.
    float age=clamp(log(max(tri,0.12)/0.12)/log(9.0),0.0,1.0);
    float u=abs(aa)/(SEC*0.5);
    tri*=1.0-histAt(0.04+u*0.7,age)*amp*0.09;
    float rings=mix(1.1,3.0,dens);
    float lg=log(max(tri,1e-3))*rings;
    float zz=fract(lg - t*0.55);
    // Each shell is an outline whose edge softens as it grows, so the newest
    // triangles read as hard and the old ones as spent.
    float band=smoothstep(0.62,0.04,abs(zz-0.5)*2.0);
    v=band*smoothstep(0.0,0.16,tri);
    // Vertices catch more light than the flats — that is what makes the shape
    // read as a triangle and not a ring.
    float corner=smoothstep(0.62,1.0,u);
    v*=0.70+0.60*corner*(0.45+amp*0.55);
    // Emission on the kick: a shell leaves the center bright.
    float born=uSynEv.x;
    v+=band*exp(-tri*2.2)*born*0.55;
    glo=pow(band,3.0)*(0.45+uBass*uReact)+exp(-tri*3.0)*born*0.5+band*uSynEv.w*0.6;
    hue=zz*0.42+floor(lg)*0.06+t*0.01;
    gReg=regOf(0.04+u*0.7);                       // the bin this edge point carries
    // Backdrop: the emitter's light pooling outward in the shells' colors.
    gAmb=exp(-tri*1.4)*(0.3+uLoud*0.9)+band*0.15;
    gAmbR=gReg;
    ht=sqrt(band)*v;
    z=1.0-age;
  }
#endif
#if !defined(SYN_K) || SYN_K==2
  if(k==2){
    // Three layers of particles at different depths: the near layer large,
    // fast and sharp, the far one small, slow and late. Each layer reads the
    // spectrum a little further back in its history, so the sound appears to
    // travel away from the viewer. The kick throws the near layers outward.
    for(int j=0;j<3;j++){
      float zj=float(j)*0.5;
      vec2 q=(p-p*uSynEv.x*0.22*(1.0-zj)-par(zj))*(1.0+zj*1.4)
            +vec2(t*0.06*(1.5-zj),sin(t*0.13+zj*2.0)*0.2)+zj*7.31;
      vec2 g=q*mix(5.0,16.0,dens);
      vec2 id=floor(g), f=fract(g)-0.5;
      float h1=hash(id), h2b=hash(id+37.13);
      vec2 off=(vec2(h1,h2b)-0.5)*0.72;
      // Spread evenly over the registers, so bass particles swell on the kick.
      float rg=0.03+h1*0.94;
      float band=histAt(binOf(rg),zj*0.7+h2b*0.15);
      float rad=0.05+band*0.4*amp;
      float d=length(f-off);
      float m=smoothstep(rad,rad*0.15,d);
      // Backdrop: a wide soft halo round every particle, in its color.
      float aw0=smoothstep(rad*7.0,rad,d)*band*(1.0-zj*0.4);
      gAmb+=aw0; gAmbR=max(gAmbR,0.0)+aw0*rg;
      // Shadow: the particle up and left of here, in whichever cell holds it.
      vec2 gsh=g-SHD*mix(5.0,16.0,dens)*(1.0+zj*1.4);
      vec2 ish=floor(gsh);
      float hs1=hash(ish), hs2=hash(ish+37.13);
      float rsh=0.05+histAt(binOf(0.03+hs1*0.94),zj*0.7+hs2*0.15)*0.4*amp;
      float dsh=length(fract(gsh)-0.5-(vec2(hs1,hs2)-0.5)*0.72);
      gOcc=max(gOcc,smoothstep(rsh*1.4,rsh*0.3,dsh)*(1.0-zj*0.5));
      if(m>0.02 || j==2){
        float fade=1.0-zj*0.45;
        v=m*fade;
        float dr=d/rad;
        ht=sqrt(max(1.0-dr*dr,0.0))*m;           // a sphere's profile
        // Hats glitter the far layers.
        float tw=step(0.82,hash(id+floor(uTime*20.0)))*uSynEv.y*zj;
        glo=smoothstep(rad*2.6,0.0,d)*band*0.7*fade+tw*smoothstep(rad*1.6,0.0,d);
        hue=h1*0.7+band*0.25+zj*0.12;
        gReg=m>0.02 ? rg : -1.0;
        z=zj;
        if(m>0.02) break;
      }
    }
    gAmbR=gAmb>1e-3 ? gAmbR/gAmb : -1.0;
  }
#endif
#if !defined(SYN_K) || SYN_K==3
  if(k==3){
    // Atoms. Three of them drift around the frame, bounce off the walls and off
    // each other, and every particle is a soft radial blob so the shared
    // material pass lights it as a sphere. The whole scene is one distance
    // field joined by smooth minimum, so bodies that approach bulge into each
    // other instead of overlapping — the squish is the field, not an effect.
    // Element count per atom comes off the detected note and its own spectrum
    // band, so the shells fill and empty with the music: 2, then up to 8.
    // The orbits are tilted planes in 3D, projected: electrons swing in front
    // of the nucleus large and bright and pass behind it small, dim, and
    // hidden where the nucleus covers them.
    float wx=1.58, wy=0.96;
    // pt: which part is nearest — 0 proton, 1 neutron, 2 electron, 3 orbit,
    // 4 bond. Each part has its own color, from the palette or the music.
    float d=1e3, zb=0.5;
    int pt=4;
    vec2 cs[3];
    for(int m=0;m<3;m++){
      float fm=float(m);
      // Triangle-wave drift bounces exactly off the walls with no state to keep.
      vec2 tw=vec2(abs(fract(t*(0.13+fm*0.05)+fm*0.37)*2.0-1.0)*2.0-1.0,
                   abs(fract(t*(0.11+fm*0.06)+fm*0.61)*2.0-1.0)*2.0-1.0);
      // A low, a middle and a high atom.
      float rg=0.12+fm*0.38;
      float band=specAt(binOf(rg));
      float Z=clamp(3.0+floor(uNote*8.0)+fm*2.0+floor(band*4.0),2.0,10.0);
      float sc=(0.62+dens*0.5)*(0.8+band*0.4);
      vec2 c=vec2(tw.x*(wx-0.55*sc), tw.y*(wy-0.50*sc))+par(0.4);
      cs[m]=c;
      // Wall squash: the atom flattens along the axis it is pressing into.
      vec2 sq=vec2(1.0-0.30*smoothstep(wx-0.78*sc,wx-0.52*sc,abs(c.x)),
                   1.0-0.30*smoothstep(wy-0.72*sc,wy-0.46*sc,abs(c.y)));
      vec2 pl=(p-c)/sq;
      float nr=(0.13+uBass*uReact*0.07+uSynEv.w*0.05)*sc*(0.9+amp*0.3);
      float bt=1.0+uBeat*uReact*0.18;
      // Nucleus: seven nucleons packed in a cluster, a ring of six round one,
      // alternating protons and neutrons. Each stays its own ball (only a
      // slight join), so the parts read apart. Protons swell with the bass,
      // neutrons with the mids, and the bass jostles the pack.
      vec2 pn=vec2(pl.x/bt, pl.y*bt);
      float ja=t*0.4+fm*2.1;
      // Kept as a real loop (runtime-zero start): unrolled, seven nucleons in
      // each of three atoms was seconds more link time.
      for(int j=min(0,int(abs(uTime)));j<7;j++){
        float fj=float(j);
        bool pr=(j%2)==0;
        vec2 o=j==0 ? vec2(0.0) : vec2(cos(fj*1.0472+ja),sin(fj*1.0472+ja))*nr*0.78;
        o+=(vec2(hash(vec2(fj,fm)),hash(vec2(fm,fj+3.0)))-0.5)*nr*0.35*uBass*uReact;
        float nu=nr*0.5*(0.85+0.35*(pr?uBass:uMid)*uReact);
        float dj=length(pn-o)-nu;
        if(dj<d){ zb=0.5-(j==0?0.06:0.0); pt=pr?0:1; }
        d=smin3(d, dj, 0.012);
      }
      float rem=Z;
      for(int s=0;s<2;s++){
        float n=min(s==0?2.0:8.0, rem);
        if(n<=0.0) break;
        rem-=n;
        float rr=(0.34+float(s)*0.30)*sc*(1.0+band*amp*0.4);
        float spd=(s==0?1.0:-0.66)*(1.0+band*0.7)*uSpin;
        float er0=(0.078+band*0.05*amp)*sc;
        // Orbit plane: inclined, turned per shell and per atom, and nudged
        // round on every chord change.
        float inc=0.95+float(s)*0.55+fm*0.4;
        float phi=fm*1.3+float(s)*1.9+t*0.05+uSynVar.z*0.6;
        float ci=cos(inc), si=sin(inc);
        vec2 cr=vec2(cos(phi),sin(phi));
        for(int i=0;i<8;i++){
          if(float(i)>=n) break;
          float a=t*spd*1.6+float(i)*6.2831853/n+fm*1.7;
          vec3 e3=vec3(cos(a), sin(a)*ci, sin(a)*si)*rr;   // z toward the viewer
          vec2 e2=vec2(e3.x*cr.x-e3.y*cr.y, e3.x*cr.y+e3.y*cr.x);
          if(e3.z<0.0 && length(e2)<nr*1.3) continue;     // behind the nucleus
          float de=length(pl-e2)-er0*(1.0+e3.z/rr*0.35);
          if(de<d){ zb=0.5-e3.z/rr*0.4; pt=2; }
          d=smin3(d, de, 0.09);
        }
        // Shell trace, so the arrangement reads as orbits and not loose dots.
        // The inclined circle is an ellipse on screen.
        vec2 ql=vec2(pl.x*cr.x+pl.y*cr.y, -pl.x*cr.y+pl.y*cr.x);
        float ce=max(abs(ci),0.2);
        float dtr=abs(length(vec2(ql.x,ql.y/ce))-rr)*ce+0.045*sc;
        if(dtr<d) pt=3;
        d=min(d, dtr);
      }
    }
    // Bonds: nuclei that come close are joined by a capsule, so the atoms read
    // as reacting with each other rather than passing through.
    for(int b=0;b<3;b++){
      vec2 A=cs[b], B2=cs[b==2?0:b+1];
      vec2 ab=B2-A;
      float L2=max(dot(ab,ab),1e-4);
      float h2=clamp(dot(p-A,ab)/L2,0.0,1.0);
      float th=0.034*smoothstep(1.20,0.42,sqrt(L2));
      float db=length(p-A-ab*h2)-th;
      if(db<d) pt=4;
      d=smin3(d, db, 0.06);
    }
    // Each kick fires an electron off every atom, in a direction that changes
    // with the beat count; it shrinks as it flies.
    // The envelope is the flight clock, so it is capped at 1 (Events can push
    // it past that).
    float ev=min(uSynEv.x,1.0);
    if(ev>0.02){
      for(int m=0;m<3;m++){
        float ang=hash(vec2(floor(uBeatPh),float(m)))*6.2831853;
        float de=length(p-cs[m]-vec2(cos(ang),sin(ang))*(1.0-ev)*1.4)-0.055*ev;
        if(de<d){ zb=0.2; pt=2; }
        d=smin3(d, de, 0.05);
      }
    }
    // Backdrop: an electron cloud round each atom, the nucleus' red at the
    // core fading out through the electrons' teal, brighter on the highs.
    float cl=0.0, cr=0.0;
    for(int m=0;m<3;m++){
      float dd=length(p-cs[m]);
      float e=exp(-dd*dd*3.2);
      cl+=e; cr+=e*mix(0.05,0.72,smoothstep(0.04,0.6,dd));
      // Shadow: each atom drops a soft disc on the stage below and right.
      vec2 ds=p-SHD*1.4-cs[m];
      gOcc=max(gOcc,exp(-dot(ds,ds)*14.0)*0.7);
    }
    gAmb=cl*(0.35+uHigh*uReact*0.7);
    gAmbR=cr/max(cl,1e-4);
    // Edges crisp enough that neighboring nucleons stay separate balls.
    float w=0.020+0.030*(1.0-dens);
    v=smoothstep(w,-w*0.8,d);
    glo=smoothstep(w*6.0,0.0,d)*0.6;
    // Part colors. In the palette, each part sits at its own spot, spread
    // round the ramp; in audio color, its register: protons bass red,
    // neutrons mid green, electrons teal, orbits high blue, bonds warm.
    hue=(pt==0?0.0:pt==1?0.33:pt==2?0.55:pt==3?0.72:0.16)+t*0.01;
    gReg=pt==0?0.05:pt==1?0.5:pt==2?0.72:pt==3?0.95:0.25;
    ht=smoothstep(w,-0.10,d);
    z=zb;
  }
#endif
#if !defined(SYN_K) || SYN_K==4
  if(k==4){
    // Grid Pulse: the cells sit on a plane and extrude toward the viewer, so a
    // lit cell is a column rising out of the grid straight at the camera. With
    // the vanishing point at the center, a point raised by y projects outward
    // by 1/(1-y*e), so the inverse map for a screen point is q = p*(1-y*e).
    // Marching y downward from the tallest possible column and taking the
    // first cell whose height covers that level is a cheap depth test: the
    // first hit is the nearest surface.
    float gs=mix(3.5,11.0,dens);
    float e2=0.55;
    float hitY=-1.0, hband=0.0, cellf=0.0, hid=0.0, hreg=0.0;
    z=0.7;
    // Four march steps: each is a hash plus a history fetch.
    for(int s=0;s<4;s++){
      float y=(1.0-float(s)/3.0)*0.85;
      vec2 q=p*(1.0-y*e2);
      vec2 id=floor(q*gs);
      float bi=hash(id);
      // Every cell is a meter for one register and one note: the register is
      // its color and the band it reads, the note (C..B) lifts it further
      // while that note is sounding. A bass note raises red cells, a high
      // one blue. Registers are spread evenly, so each color is as common.
      float rg=0.03+bi*0.94;
      int nt=int(hash(id+17.31)*11.999);
      // Height from that register's past: the center is now and each ring of
      // cells outward is a little older, so the music rolls out across the
      // floor as a wave. The top of the spectrum carries less energy, so it
      // is lifted to read as tall as the bass for an equally loud part.
      float rc=length((id+0.5)/gs);
      float sp=histAt(binOf(rg),clamp(rc/1.6,0.0,1.0))*(1.0+rg*0.7);
      sp*=mix(1.0,0.45+0.9*uChroma[nt],uNoteConf);
      // The kick sends a shock ring out the same way.
      float sk=(rc-(1.0-min(uSynEv.x,1.0))*1.8)*5.0;
      sp+=exp(-sk*sk)*uSynEv.x*0.6;
      if(y<=sp*amp*0.8){
        vec2 f2=abs(fract(q*gs)-0.5)*2.0;
        float m=smoothstep(0.94,0.68,max(f2.x,f2.y));
        if(m>0.001){ hitY=y; hband=sp; cellf=m; hid=bi; hreg=rg; break; }
      }
    }
    if(hitY>=0.0){
      // Top faces catch the light; walls fall off down the column.
      float top=smoothstep(0.0,0.14,hitY);
      v=cellf*(0.35+hband*0.9)*(0.45+0.55*top);
      glo=cellf*hband*0.7*top;
      hue=hid*0.5+hband*0.3;
      gReg=hreg;
      ht=cellf*(0.3+hitY);
      z=0.6-hitY*0.6;
    }
    // Base grid so the floor plane stays legible under the columns.
    vec2 fb=abs(fract(p*gs)-0.5)*2.0;
    v+=smoothstep(0.88,1.0,max(fb.x,fb.y))*0.15;
    // Backdrop: the floor under each cell lit in that cell's color, as bright
    // as its meter reads, so the plane glows with what is playing.
    vec2 id0=floor(p*gs);
    float r0=0.03+hash(id0)*0.94;
    gAmb=histAt(binOf(r0),clamp(length((id0+0.5)/gs)/1.6,0.0,1.0))*(1.0+r0*0.7);
    gAmbR=r0;
    // Shadow: the column standing in the cell up and left of this patch of
    // floor, as dark as it is tall. A cell's own column never shades itself.
    vec2 id1=floor((p-SHD*1.2)*gs);
    if(any(notEqual(id1,id0))){
      float r1=0.03+hash(id1)*0.94;
      float h1=histAt(binOf(r1),clamp(length((id1+0.5)/gs)/1.6,0.0,1.0))*(1.0+r1*0.7);
      gOcc=clamp(h1*amp*1.2,0.0,0.85);
    }
  }
#endif
#if !defined(SYN_K) || SYN_K==5
  if(k==5){
    // Ribbons: each is one band's recent history drawn as a twisting strip.
    // The right edge is now and the past scrolls off to the left, so each
    // ribbon's shape is the last couple of seconds of its band. Width follows
    // the cosine of the twist and the back face is a darker, shifted hue —
    // that is what makes a line read as a ribbon turning in space. Higher
    // ribbons are farther away; they are painted first so nearer ones cover them.
    int N=int(mix(5.0,11.0,dens));
    z=1.0;
    float rr=-1.0;
    for(int i=0;i<11;i++){
      if(i>=N) break;
      float fi2=(float(N-1-i)+0.5)/float(N);
      vec2 q=(p-par(fi2)*0.9)*(1.0+fi2*0.5);
      // Bass at the bottom, treble at the top, evenly over the registers.
      float rg=0.05+fi2*0.9;
      float bx=binOf(rg);
      float band=specAt(bx);
      float hv=histAt(bx,clamp(0.5-q.x*0.24,0.0,1.0));
      float ry=(fi2-0.5)*1.7+(hv-0.25)*0.42*amp+sin(q.x*1.9+t*0.45+fi2*6.1)*0.08;
      // A chord change turns every ribbon a quarter twist.
      float tw=cos(q.x*1.4+t*0.6+fi2*5.0+uSynVar.z*1.5707963);
      float th=(0.010+band*0.06*amp+uSynEv.x*0.025*(1.0-fi2))*(0.22+0.78*abs(tw));
      float dy=abs(q.y-ry);
      float m=smoothstep(th,th*0.55,dy);
      if(m>0.001){
        float back=step(tw,0.0);
        float dr=dy/th;
        v=mix(v,(0.35+band)*(1.0-back*0.45)*(1.0-fi2*0.35),m);
        ht=mix(ht,sqrt(max(1.0-dr*dr,0.0))*abs(tw),m);
        hue=mix(hue,fi2*0.7+back*0.5,m);
        rr=rr<0.0 ? rg : mix(rr,rg,m);
        z=mix(z,fi2,m);
      }
      glo+=smoothstep(th*4.0,0.0,dy)*band*0.3*(1.0-fi2*0.5)+smoothstep(th*1.5,0.0,dy)*uSynEv.y*0.25;
      // Backdrop: a wide glow round each ribbon, in its color.
      float aw0=smoothstep(th*18.0+0.12,0.0,dy)*(0.2+band)*(1.0-fi2*0.4);
      gAmb+=aw0; gAmbR=max(gAmbR,0.0)+aw0*rg;
      // Shadow: the same ribbon shifted by the light offset. The ribbon bends
      // slowly along x, so only the vertical shift matters.
      float dys=abs(q.y-SHD.y*(1.0+fi2*0.5)-ry);
      gOcc=max(gOcc,smoothstep(th*1.6,th*0.3,dys)*(1.0-fi2*0.5));
    }
    gReg=rr;
    gAmbR=gAmb>1e-3 ? gAmbR/gAmb : -1.0;
  }
#endif
#if !defined(SYN_K) || SYN_K==6
  if(k==6){
    // Ink Blobs, as a lava pool. Each blob sits at its own depth: a far blob is
    // smaller and slides less when the view sways, and the field's height goes
    // to the material pass so the blobs are lit as domes. Between blobs the
    // field drops not to black but to a dim, fogged floor of the same ink that
    // fills the frame, so the blobs rise out of something. Hats split each blob in two; the halves
    // pull back together as the hit fades.
    float f=0.0, zs=0.0, ws=0.0, rs=0.0, fsh=0.0;
    float k2=mix(0.5,0.7,clamp(uSynEv.y,0.0,1.0));
    for(int i=0;i<7;i++){
      float fi2=(float(i)+0.5)/7.0;
      float rg=0.05+fi2*0.9;
      float band=histAt(binOf(rg),fi2*0.35);
      float zi=0.5+0.5*sin(t*(0.17+fi2*0.21)+fi2*7.7);
      vec2 c0=vec2(sin(t*(0.27+fi2*0.43)+fi2*9.2),cos(t*(0.21+fi2*0.37)+fi2*5.4))*vec2(1.9,0.95)*(1.0-zi*0.25)+par(zi);
      // Sized for the spread above: big enough that neighbors still meet and merge.
      float rr=(0.20+band*0.42*amp)*(1.0-zi*0.35);
      float sa=fi2*11.0+t*0.3;
      vec2 sd=vec2(cos(sa),sin(sa))*uSynEv.y*0.16;
      vec2 d1=p-c0-sd, d2=p-c0+sd;
      float wgt=rr*rr*k2*(1.0/max(dot(d1,d1),2e-4)+1.0/max(dot(d2,d2),2e-4));
      f+=wgt; zs+=wgt*zi; ws+=wgt; rs+=wgt*rg;
      // The same field sampled up and left: the blobs' shadow on the pool.
      vec2 e1=d1-SHD, e2=d2-SHD;
      fsh+=rr*rr*k2*(1.0/max(dot(e1,e1),2e-4)+1.0/max(dot(e2,e2),2e-4));
    }
    // Each blob is its band's color, and merging blobs mix like lava.
    gReg=rs/max(ws,1e-4);
    float thr=mix(1.9,0.65,dens)*(1.0-uSynEv.w*0.3);
    // Backdrop: the pool lit by the blobs above it.
    gAmb=smoothstep(0.0,thr*1.2,f)*0.8;
    gAmbR=gReg;
    gOcc=smoothstep(thr*0.5,thr*1.1,fsh)*0.7;
    float blob=smoothstep(thr*0.7,thr,f);
    v=max(blob, 0.09+smoothstep(thr*0.03,thr*0.7,f)*0.18);
    z=mix(0.85, zs/max(ws,1e-4), blob);
    ht=smoothstep(thr*0.6,thr*2.6,f);
    glo=(smoothstep(thr*0.95,thr*1.02,f)-smoothstep(thr*1.3,thr*1.8,f))*0.9;
    // Capped: the field climbs steeply toward each center, and an uncapped
    // ramp banded the inside of every blob into rainbow rings.
    hue=min(f,thr*2.2)*0.22+t*0.01;
  }
#endif
}

vec3 synth(vec2 uv,int k){
  float t=uTime*uSpeed;
  // Staging. Each scene gets its own set rather than all seven sharing one:
  // which ones stand on the wet floor, which get the beat ring, how much haze,
  // and a base lean (Grid Pulse is a floor running away from the viewer).
  float stTilt = k==4 ? 0.32 : 0.0;
  float stFloor= (k==0||k==5) ? 1.0 : (k==3 ? 0.6 : 0.0);
  float stRing = k==4 ? 1.0 : (k==2 ? 0.5 : (k==5 ? 0.4 : 0.0));
  float stHaze = k==2 ? 1.5 : (k==3 ? 0.35 : (k==6 ? 0.5 : 1.0));
  // A key light on the stage: Atom plays on a dark stage under a spot, Ink
  // Blobs gets a softer one over the pool. The spot drifts with the view.
  float stSpot = k==3 ? 1.0 : (k==6 ? 0.5 : 0.0);
  // The stage horizon, shared by the floor reflection and the floor glow.
  float hz=-0.58;
  float zs=mix(2.2,0.22,clamp(uZoom,0.0,1.0))*(1.0-uSynCam.z);
  // Audio camera. The frame pulls in on the low end, snaps on each beat and
  // rotates slowly across the bar, so the view is part of the performance
  // rather than a fixed window onto it.
  float bp=fract(max(uBeatPh,0.0));
  float kick=exp(-bp*5.0)*uReact;
  // Frame breathing runs off the smoothed low end and the strobe-gated beat, so
  // killing the strobe also stops the per-hit zoom snap rather than leaving the
  // frame pumping with the flashing switched off.
  float cz=1.0/(1.0+(uBass*0.09*uStrobe+uBeat*0.05)*uReact);
  float cang=(sin(uBeatPh*1.5707963)*0.045+uTonal.x*0.06)*uSpin*uReact+uSynCam.y;
  vec2 cs=vec2(cos(cang),sin(cang));
  uv=vec2(uv.x*cs.x-uv.y*cs.y, uv.x*cs.y+uv.y*cs.x)*cz;
  // Sway: a slow drift of the viewpoint that every layered scene reads through
  // par(), nudged on the kick. Driven off the scene clock, so AUTO off holds it.
  gSway=vec2(sin(t*0.23)*0.11+sin(t*0.61)*0.04, cos(t*0.19)*0.07+sin(t*0.47)*0.03)*(1.0+uSynEv.x*0.35);
  // Lean: the frame as a plane tipped away from the viewer, top receding. The
  // far part of the plane is fogged along with each scene's own depth.
  float tl=clamp(stTilt+uSynCam.x,-0.6,0.7);
  float pd=max(1.0-uv.y*tl,0.22);
  float zt=clamp((1.0-pd)/0.78,0.0,1.0);
  // Look controls shared by every synth scene, using the uniforms the
  // fractal families spend on geometry:
  //   uMorph -> mirror symmetry (0 = off, up to 8-fold kaleido); a phrase
  //             variant can raise the fold count but never stacks on top of it
  //   uCB    -> bloom weight
  //   uCC    -> edge contrast (soft wash vs hard line)
  float sym=max(floor(clamp(uMorph,0.0,1.0)*8.0),uSynVar.y);
  vec2 p=kfold((uv/pd)*zs+uPan*zs*1.6, sym);
  float dens=clamp(uDetail,0.0,1.0);
  float amp=(0.45+uCA*1.3)*(1.0+kick*0.22);   // shapes swell on the hit
  float v,hue,glo,ht,z;
  synF(p,k,dens,amp,t,v,hue,glo,ht,z);
  float reg=gReg, amb=gAmb, ambR=gAmbR, occ=gOcc; // the floor's second synF overwrites them
  z=1.0-(1.0-z)*(1.0-zt);

  // Figure/ground flip, one of the phrase variations: the shapes become holes
  // cut in a lit field.
  float inv=uSynCam.w;
  v=mix(v,(1.0-clamp(v,0.0,1.0))*0.85,inv);
  ht=mix(ht,1.0-clamp(ht,0.0,1.0),inv);
  glo*=1.0-inv*0.6;

  // Edge contrast: low uCC is a soft wash, high is a hard clipped line.
  float ctr=mix(1.9,0.34,clamp(uCC,0.0,1.0));
  v=pow(clamp(v,0.0,1.6),ctr)*(1.0+uBeat*0.35*uReact);
  float bl=0.25+clamp(uCB,0.0,1.0)*2.1;      // bloom weight

  // Screen-space contour: the derivative of the shape mask gives every synth
  // form a bright anti-aliased rim, which is what reads as "lit" rather than
  // flat fill. Cheap — no extra sampling.
  float edge=length(vec2(dFdx(v),dFdy(v)))/max(fwidth(length(p))*1.6,1e-4);
  edge=clamp(edge,0.0,1.0);

  // Harmony tint: the key center rotates the palette read and a chord change
  // nudges it, so a modulation in the music lands as a color shift.
  float hs=hue*0.85+uTonal.x*0.10+uChordChg*0.08+uSynVar.x;

  // Depth field: a slow fbm haze behind the shapes so the background is a
  // volume instead of pure black, and a floor bounce driven by the low bins.
  // A breakdown thickens the haze; the scene sinks into it until the drop.
  // The haze hangs behind the shapes: sampled unfolded (the kaleidoscope
  // mirrors the shapes, not the room) and moved by half the pan and against
  // the sway, so it slides less than anything in front of it.
  float bk=uSynVar.w;
  float haze=fbm(((uv/pd)*zs+uPan*zs*0.8-gSway*0.6)*1.25+vec2(t*0.05,-t*0.07));
  float disp=0.05+uHigh*uReact*0.09;

  // Every palette read of the shading, taken in one loop the compiler cannot
  // unroll (the start is a runtime zero). pal() is a sixteen-way branch and
  // ANGLE's D3D compiler inlines all of it at every call site: fifteen calls
  // made each audio rig a ~45s synchronous link on an integrated GPU. In a
  // loop the driver sees a single copy.
  float pt[12];
  pt[0]=0.62+haze*0.3; pt[1]=0.08; pt[2]=hs+0.6; pt[3]=hs; pt[4]=hs+0.44;
  pt[5]=hs+0.05; pt[6]=hs+0.28-disp; pt[7]=hs+0.28; pt[8]=hs+0.28+disp;
  pt[9]=hs+0.5; pt[10]=hs+0.18; pt[11]=hs+0.25;
  vec3 pc[12];
  for(int i=min(0,int(abs(uTime)));i<12;i++) pc[i]=pal(pt[i]);

  // Audio color (dial 12, Palette<->Audio). Up to 50% the shapes take on the
  // color of the register they are playing, bass red through to treble blue;
  // past 50% the haze, the floor glow, the beat ring and the drop follow the
  // music's overall pitch too (a level-weighted mean of the three bands).
  float aw=uSynHist.w;
  float wS=smoothstep(0.0,0.5,aw), wB=smoothstep(0.5,1.0,aw);
  float wR=wS*step(0.0,reg);
  float cent=(0.12*uBass+0.5*uMid+0.88*uHigh)/max(uBass+uMid+uHigh,1e-3);
  vec3 ccol=regCol(cent), scol=regCol(max(reg,0.0));
  pc[0]=mix(pc[0],ccol,wB); pc[1]=mix(pc[1],ccol,wS);

  // Background: lit by the scene itself. Each rig hands back the light its
  // own shapes throw on the backdrop and the register it comes from, so the
  // space round the shapes glows with what is playing, in the same colors.
  // The haze is only dust in that light; on its own it drew shapes of its
  // own that had nothing to do with the scene. A breakdown thickens it.
  vec3 acol=mix(pc[0], regCol(max(ambR,0.0)), wS*step(0.0,ambR));
  vec3 bg=acol*amb*(0.16+uLoud*uReact*0.30)*(0.45+0.9*haze)*stHaze*(1.0+bk*1.2);
  // Onsets light the room as well as the shapes: the kick flashes it in the
  // bass color, the hats in the treble one (the palette's below 50% Audio).
  // The envelopes come in strobe-gated, so the kill stops these too.
  vec3 kcol=mix(pc[2],regCol(0.06),wS), hcol=mix(pc[4],regCol(0.9),wS);
  bg+=(kcol*min(uSynEv.x,1.0)+hcol*min(uSynEv.y,1.0)*0.6)*(0.25+amb*0.6)*0.10*uReact*stHaze;
  // Floor glow on the stage horizon, so it meets the reflection instead of
  // sitting under it, stronger on the rigs that stand on the wet floor.
  bg+=pc[1]*exp(-abs(uv.y-hz)*3.4)*(0.03+uLoud*0.09)*(0.6+0.8*stFloor);
  bg+=pc[2]*exp(-dot(uv-gSway*0.8,uv-gSway*0.8)*1.6)*0.06*stSpot;
  // Shadows the shapes drop on the backdrop, then the far end of a leaned
  // stage fogs away with the shapes standing on it.
  bg*=(1.0-occ*0.75)*(1.0-0.62*zt);

  // The shape's own reads: key and depth tint in the register color, the
  // shadow side a darker shade of it, the bloom and rim from it as well.
  pc[2]=mix(pc[2],scol,wR); pc[3]=mix(pc[3],scol,wR);
  pc[4]=mix(pc[4],scol*0.6,wR); pc[5]=mix(pc[5],scol*0.85,wR);
  pc[6]=mix(pc[6],scol,wR); pc[7]=mix(pc[7],scol,wR); pc[8]=mix(pc[8],scol,wR);
  pc[9]=mix(pc[9],mix(scol,vec3(1.0),0.12),wR);
  pc[10]=mix(pc[10],ccol,wS); pc[11]=mix(pc[11],ccol,wS);

  // Thickness without a second field evaluation. The directional derivative of
  // the height against the light offset gives a one-sided band on the shadowed
  // side of every shape, which is what a side wall looks like.
  vec2 exo=normalize(vec2(0.030,-0.034));
  float gx=dFdx(ht), gy=dFdy(ht);
  float wall=clamp(-(gx*exo.x+gy*exo.y)*(9.0+uBass*uReact*6.0),0.0,1.0)*v;

  // Two-light material. The normal comes from the height each scene hands
  // back (a column's cylinder, a particle's sphere, a blob's dome), so the
  // forms are lit as surfaces and not as flat cut-outs. A key from the upper
  // left plus a complementary fill from below: lit faces run to the palette's
  // key color, shadowed ones toward its opposite.
  vec3 n=normalize(vec3(-gx*5.0,-gy*5.0,0.62));
  vec3 L=normalize(vec3(-0.52,0.60,0.72));
  float lam=max(dot(n,L),0.0);
  float spec=pow(max(dot(n,normalize(L+vec3(0.0,0.0,1.0))),0.0), mix(16.0,88.0,clamp(uCB,0.0,1.0)));

  // Atmospheric perspective: far things are dimmer, flatter and pulled toward
  // the haze color, which is most of what makes stacked layers read as depth.
  float df=1.0-0.62*z;
  vec3 key=pc[3];
  vec3 mat=mix(pc[4]*0.66, key*1.06, 0.28+0.72*lam);
  // Bounce: the backdrop's light falls back on the shapes, filling their
  // shadow side and wrapping round their rims in its own color, so a shape
  // sits in the lit room rather than in front of it.
  vec3 bnc=acol*min(amb,1.5)*(0.16+uLoud*uReact*0.30)*stHaze;
  mat+=bnc*(0.5-0.3*lam)+bnc*edge*0.6;
  // Low parts of a shape (Ink Blobs' pool, the grid lines) are floor, so
  // they take the shadows too; anything with height stands above them.
  float sh=1.0-occ*0.6*(1.0-clamp(ht*2.0,0.0,1.0));
  vec3 c=bg+mat*v*df*sh+pc[2]*v*z*0.10;
  c+=pc[5]*wall*(0.14+uMid*uReact*0.14)*df;

  // Dispersed bloom: the three channels bloom at slightly separated hues, so
  // hot cores fringe warm/cool at their edges the way real optics do.
  vec3 gcol=vec3(pc[6].r, pc[7].g, pc[8].b);
  c+=gcol*glo*bl*(0.4+uHigh*uReact*0.6)*(1.0-0.4*z);

  // Rim, then a tight specular that pumps on the hit: the light is the thing
  // that arrives, so a beat reads as the surface catching a flash.
  c+=pc[9]*edge*v*(0.45+uCB*0.7)*df;
  // Under audio color the highlights take half the register's color, so a
  // bass cell glints red-white instead of washing out to pink.
  vec3 hil=mix(vec3(1.0,0.97,0.92),scol,wR*0.5);
  c+=hil*spec*v*(0.30+uHigh*uReact*0.55+kick*0.5)*df;
  c+=hil*pow(edge,3.0)*v*(0.14+uBeat*0.3*uReact)*df;

  // Stage floor: the field mirrored under a horizon, hard-compressed and
  // rippled on the bass, so the scene sits on a wet surface instead of
  // floating in black. Only the scenes staged on it pay for the second field
  // evaluation, and only in the band below the horizon where it is visible.
  if(stFloor>0.0 && uv.y<hz && uv.y>hz-0.40){
    float dd=hz-uv.y;
    vec2 ruv=vec2(uv.x+sin(dd*19.0-t*1.05)*0.018*(0.45+uBass*uReact), hz+dd*0.34);
    float rv,rh,rg,rht,rz;
    synF(kfold((ruv/max(1.0-ruv.y*tl,0.22))*zs+uPan*zs*1.6, sym), k, dens, amp, t, rv,rh,rg,rht,rz);
    rv=pow(clamp(rv,0.0,1.6),ctr)*(1.0-0.6*rz);
    // Ease the reflection in from the horizon instead of starting it at full
    // strength: a hard onset at hz is what read as a line across the frame.
    float fade=exp(-dd*9.0)*(0.15+uLoud*0.07)*smoothstep(0.0,0.05,dd)*stFloor;
    // The reflection's two palette reads share one loop too: a second
    // inlined pair of pal() is most of what this band costs to compile.
    vec3 rc[2];
    for(int i=min(0,int(abs(uTime)));i<2;i++) rc[i]=pal(rh*0.85+float(i)*0.28+uSynVar.x);
    // The reflection keeps the color of what it reflects.
    float rw=wS*step(0.0,gReg);
    vec3 rcol=regCol(max(gReg,0.0));
    rc[0]=mix(rc[0],rcol,rw); rc[1]=mix(rc[1],rcol,rw);
    c+=(rc[0]*rv + rc[1]*rg*bl*0.14)*fade;
  }

  // Beat ring: a thin shock expanding from the center once per beat, on the
  // scenes staged with one.
  float rr=length(uv);
  // Squared by multiplication, not pow(): pow() with a negative base is
  // undefined in GLSL and this radius term is negative over most of the frame.
  float rw=(rr-bp*1.25)*9.0;
  float ring=exp(-rw*rw)*(1.0-bp)*uReact*stRing;
  c+=pc[10]*ring*(0.10+uLoud*0.22);

  // The drop: a hot flash of the palette over the shapes, and a brief white
  // one on the strobe gain.
  float dp=min(uSynEv.w,1.5);
  float dw=min(dp,1.0);
  c+=pc[11]*v*dp*0.35;
  c+=vec3(1.0)*dw*dw*dw*dw*0.30*uStrobe;

  c*=1.0-(k==3?0.42:0.22)*smoothstep(0.7,1.7,length(uv));
  return c;
}

vec3 sampleVid(vec2 t){
  t.x = mix(t.x, 1.0-t.x, uVidFlip);
  t.y = mix(t.y, 1.0-t.y, uVidFlipV);
  t = clamp(t, 0.0, 1.0);
  return texture(uTex, vec2(t.x, 1.0-t.y)).rgb;
}
float vidLuma(vec2 t){ return dot(sampleVid(t), vec3(0.299,0.587,0.114)); }
vec3 surfVid(vec3 p, vec3 n){
  // Triplanar projection: sample the frame down all three axes and blend by the
  // normal, so it wraps the surface without seams or edge-on stretching. The
  // coords are object-space, which is what locks the image to the geometry as
  // the camera orbits instead of sliding across the screen.
  // Mirrored repeat instead of a clamp, so the frame keeps tiling across the
  // whole form rather than smearing its edge pixels over everything past it.
  vec3 w=pow(abs(n),vec3(6.0));
  w/=max(w.x+w.y+w.z,1e-4);
  float s=0.42;
  vec2 a=p.zy*s+0.5, b=p.xz*s+0.5, c=p.xy*s+0.5;
  a=1.0-abs(1.0-mod(a,2.0)); b=1.0-abs(1.0-mod(b,2.0)); c=1.0-abs(1.0-mod(c,2.0));
  return sampleVid(a)*w.x + sampleVid(b)*w.y + sampleVid(c)*w.z;
}
float sobel(vec2 t, vec2 px){
  float l00=vidLuma(t+vec2(-px.x,-px.y)), l10=vidLuma(t+vec2(0.0,-px.y)), l20=vidLuma(t+vec2(px.x,-px.y));
  float l01=vidLuma(t+vec2(-px.x,0.0)),   l21=vidLuma(t+vec2(px.x,0.0));
  float l02=vidLuma(t+vec2(-px.x,px.y)),  l12=vidLuma(t+vec2(0.0,px.y)), l22=vidLuma(t+vec2(px.x,px.y));
  float gx=-l00-2.0*l01-l02+l20+2.0*l21+l22;
  float gy=-l00-2.0*l10-l20+l02+2.0*l12+l22;
  return length(vec2(gx,gy));
}
vec3 roto(vec2 t, vec2 px, bool inkOnly){
  vec3 c=sampleVid(t);
  float bands=floor(mix(2.0,7.0,uDetail));
  vec3 q=floor(c*bands+0.5)/bands;
  float l=dot(q,vec3(0.299,0.587,0.114));
  vec3 tint=pal(floor(l*bands)/bands*1.3+uHue*0.0);
  q=mix(q, tint*(0.35+l*0.9), 0.55+uMorph*0.35);
  float e=sobel(t, px*(1.0+uBass*2.5));
  float ink=smoothstep(0.16, 0.46, e*(0.7+uHigh*1.4));
  if(inkOnly) return pal(l*1.4+uHigh*0.3)*ink*1.5;
  return q*(1.0-ink);
}
// ASCII art. Letters and punctuation drawn as 5x7 bitmaps inside a 6x9 cell,
// so every glyph carries half a column of side bearing and a row of leading —
// that gutter is what stops the characters fusing into blocks. Ordered by ink
// coverage, lightest first; row-major 5-bit masks (bit 0 = leftmost column).
// The table itself lives in a 50x7 R8 texture built by the host (VJE.GLYPHS),
// not in a const int[350]. A constant array read at a computed index is not a
// memory read to a shader compiler: ANGLE expands it into a selection chain one
// branch per element, so 350 entries became 350 branches inside every program
// that includes this block — which is all of them. On the 2D families, already
// the largest programs in the set, that chain was what stalled the link long
// enough to freeze the whole app at boot. A texelFetch is one instruction and
// compiles in constant time no matter how many glyphs the ramp grows to.
uniform sampler2D uGly;
float glyphPix(int g, vec2 f){
  // 5x7 glyph centered in a 6x9 box: half a blank column each side, one blank
  // row above and below.
  ivec2 p = ivec2(floor(vec2(f.x*6.0-0.5, (1.0-f.y)*9.0-1.0)));
  if(p.x<0 || p.x>4 || p.y<0 || p.y>6) return 0.0;
  int mask = int(texelFetch(uGly, ivec2(g, p.y), 0).r*255.0 + 0.5);
  return float((mask >> p.x) & 1);

}
vec3 asciiArt(vec2 suv, vec3 col){
  // Cell width drives everything; height follows the 5:7 glyph box so the
  // characters stay square-ish and the grid reads as text, not as blocks.
  float cols = floor(mix(46.0, 168.0, uDetail));
  float cw = max(uRes.x/cols, 2.0);
  float rows = max(floor(uRes.y/(cw*1.5)), 3.0);
  vec2 n = vec2(cols, rows);
  vec2 idx = floor(suv*n), f = fract(suv*n);
  vec3 vv = sampleVid((idx+0.5)/n);
  float l = dot(vv, vec3(0.299,0.587,0.114));
  // Bass lifts the whole ramp, so the character set thickens on the beat.
  l = pow(clamp(l*(1.0+uBass*0.5), 0.0, 1.0), 1.1);
  int g = int(clamp(l*50.0, 0.0, 49.0));
  float m = glyphPix(g, f);
  // Video's own color by default, palette-mapped by luma as Morph goes up.
  vec3 tint = mix(vv/max(max(vv.r,max(vv.g,vv.b)),0.08)*(0.35+l*0.95),
                  pal(l*1.25+uHigh*0.25)*(0.4+l*0.9), uMorph);
  // Glyphs only: the fractal underneath stays as it is.
  return tint*m*(1.15+uLoud*0.35);
}
// Wireframe. The frame's luma is read as relief — bright is near, dark is far —
// and a quad mesh is laid over it in the surface's own coordinates rather than
// on the screen. Raising a region pushes its cells outward under perspective, so
// the lines bulge over a face and crowd together where the form turns away; that
// crowding is what a wireframe render's silhouette actually is. No geometry is
// built: the mesh is the warped grid, so any input becomes an approximated solid.
vec3 wireMesh(vec2 uv, vec2 suv, vec3 col){
  float gn  = floor(mix(24.0, 76.0, uDetail));
  float amp = 0.55 + uBass*0.45;
  vec3 neon = mix(vec3(0.30,1.0,0.55), pal(0.32+uHigh*0.2), uMorph);
  // Wide 5-tap so the relief follows the subject's form and not sensor noise.
  vec2 e = 2.2/uRes;
  float hx1=vidLuma(suv+vec2(e.x,0.0)), hx0=vidLuma(suv-vec2(e.x,0.0));
  float hy1=vidLuma(suv+vec2(0.0,e.y)), hy0=vidLuma(suv-vec2(0.0,e.y));
  float h = (vidLuma(suv)*2.0 + hx1+hx0+hy1+hy0)/6.0;
  h = smoothstep(0.04, 0.92, h);
  vec2 grad = vec2(hx1-hx0, hy1-hy0)/(2.0*max(e.x,1e-5));
  // Surface normal from the relief. facing goes to 0 at a silhouette, which is
  // where a real wireframe's lines pile up.
  vec3 n = normalize(vec3(-grad*amp*0.06, 1.0));
  float facing = clamp(n.z, 0.02, 1.0);
  // Perspective on the raised surface: a cell nearer the eye covers more screen.
  float z = h*amp*0.42;
  vec2 p = (suv - 0.5)*(1.0 + z*0.85) + vec2(z*0.09, -z*0.14);
  vec2 g = p*gn;
  vec2 fw = max(fwidth(g), 1e-4);
  vec2 df = abs(fract(g) - 0.5)/fw;
  float d = min(df.x, df.y);
  float line = 1.0 - smoothstep(0.35, 1.25, d);
  float glow = exp(-d*0.55);
  // Silhouette rim: steep relief reads as an edge turning away from the eye.
  float rim = smoothstep(0.6, 3.2, length(grad)*0.02);
  // The mesh only clads what the frame actually shows — flat dark ground keeps
  // its own faint grid so the subject sits in a world instead of floating.
  float solid = smoothstep(0.05, 0.30, h);
  float lit = (0.30 + facing*0.55 + h*0.55)*mix(0.35, 1.0, solid);
  vec3 c = neon*(line*1.45*lit + glow*0.30*lit + rim*0.75);
  c += neon*0.045*solid;                      // faint interior fill
  return c*(1.0 + uLoud*0.25);
}
vec3 videoLook(vec2 uv, vec2 suv, vec3 col, int vm){
  if(uSceneOff>0.5){
    // Vector-only: there is no scene image under the lines. Effects that are
    // built out of the scene's color (matte, surface projection) would draw
    // black, so those show the plain video instead.
    if(uHasTex<0.5 || uVidMix<=0.001) return vec3(0.0);
    if(vm==6 || vm==11 || vm==12) return sampleVid(suv)*uVidMix;
    col=vec3(0.0);
  }
  if(uHasTex<0.5 || uVidMix<=0.001) return col;
  if(vm>=11 && vm<=12){
#ifdef SURF3D
    return col;   // already projected onto the surface during shading
#else
    // No surface to project onto in 2D/synth, so map the frame along the
    // field's own iso-lines: the image follows the fractal's banding and
    // shears where the escape gradient is steep.
    float l=dot(col,vec3(0.299,0.587,0.114));
    vec2 g=vec2(dFdx(l),dFdy(l));
    vec2 t=suv+(length(g)>1e-6?normalize(g):vec2(0.0))*(0.03+l*0.22);
    vec3 vv=sampleVid(t);
    if(vm==11){
      // Shaded by the field's own relief so the bands read as folds the frame
      // is draped over, with a floor so dark bands do not swallow it.
      float sh=0.75+clamp(dot(g*40.0, vec2(0.6,0.8)),-0.35,0.45);
      return mix(col, vv*sh*(0.8+l*0.7)+col*0.18, uVidMix);
    }
    float vl=dot(vv,vec3(0.299,0.587,0.114));
    return mix(col, col*0.4+vv*vl*2.2, uVidMix);
#endif
  }
  vec2 px = 1.0/vec2(textureSize(uTex,0));
  vec3 v;
  if(vm==4){
    return mix(col, roto(suv, px, false), uVidMix);
  } else if(vm==5){
    vec3 ink = roto(suv, px, true);
    return col*(1.0-uVidMix*0.35) + ink*uVidMix*1.2;
  } else if(vm==6){
    float l=dot(col,vec3(0.299,0.587,0.114));
    float matte=smoothstep(0.03,0.32,l);
    vec3 vv=sampleVid(suv);
    return mix(col, mix(col*0.12, vv*(0.75+l*0.8), matte), uVidMix);
  } else if(vm==7){
    float rows=floor(mix(8.0,44.0,uDetail));
    float row=floor(suv.y*rows);
    float seed=hash(vec2(row, floor(uTime*(1.5+uBass*9.0))));
    float amp=0.05+uBass*0.4;
    vec3 vv=sampleVid(suv+vec2((seed-0.5)*amp,0.0));
    float keep=step(0.22,seed);
    return mix(col, mix(col,vv,keep), uVidMix);
  } else if(vm==8){
    float l=dot(col,vec3(0.33));
    vec2 g=vec2(l-0.5, dot(col,vec3(0.2,0.6,0.2))-0.5);
    float amt=0.02+uBass*0.07+uHigh*0.035;
    vec3 sp=vec3(sampleVid(suv+g*amt).r, sampleVid(suv).g, sampleVid(suv-g*amt).b);
    return mix(col, sp, uVidMix);
  } else if(vm==9){
    float l=dot(col,vec3(0.33));
    float cells=mix(18.0,130.0,uDetail)*(0.45+l*1.2);
    vec2 t=floor(suv*cells)/cells + 0.5/cells;
    vec3 vv=sampleVid(t)*(0.55+pal(l*1.5)*0.85);
    return mix(col, vv, uVidMix);
  } else if(vm==10){
    vec3 vv=sampleVid(suv);
    return mix(col, abs(vv-col)*1.45, uVidMix);
  } else if(vm==13){
    vec3 a=asciiArt(suv, col);
    float am=clamp(dot(a,vec3(0.4)),0.0,1.0);
    return mix(col, a, am*uVidMix);
  } else if(vm==14){
    vec3 wm=wireMesh(uv, suv, col);
    return 1.0-(1.0-col)*(1.0-clamp(wm*uVidMix,0.0,1.0));
  } else if(vm==15){
    // Void: the video lives only in the empty (black) parts of the scene; the
    // fractal itself is left untouched. Soft edge so it does not cut out hard.
    // Green screen: the fractal is the foreground, everything else is keyed
    // out and replaced by the frame. 3D scenes key on the ray miss itself; 2D
    // and canvas scenes key on near-black.
    float hole;
    if(gVoidK>=0.0) hole=gVoidK;
    else { float l=dot(col,vec3(0.299,0.587,0.114)); hole=1.0-smoothstep(0.02,0.10,l); }
    return mix(col, sampleVid(suv), hole*uVidMix);
  } else if(vm==16){
    // Quad: a screen in each corner. Detail sizes them, up to a full 2x2 wall.
    float sz=mix(0.26,0.49,uDetail), gp=0.012;
    vec2 cq=step(0.5,suv);
    vec2 o=mix(vec2(gp), vec2(1.0-gp-sz), cq);
    vec2 lc=(suv-o)/sz;
    float inside=step(0.0,lc.x)*step(lc.x,1.0)*step(0.0,lc.y)*step(lc.y,1.0);
    vec2 bw=vec2(1.5/(sz*uRes.x),1.5/(sz*uRes.y));
    float edge=inside*(1.0-step(bw.x,lc.x)*step(lc.x,1.0-bw.x)*step(bw.y,lc.y)*step(lc.y,1.0-bw.y));
    vec3 vv=sampleVid(lc);
    vec3 c2=mix(col, vv, inside*uVidMix);
    return mix(c2, pal(0.2+uHigh*0.2)*1.2, edge*uVidMix);
  } else if(vm==17){
    // Dream: diffusion filter. A wide soft copy of the frame is laid over the
    // sharp one, highlights bloom into halation, blacks lift into haze.
    vec2 r=(0.004+uDetail*0.018)*vec2(uRes.y/uRes.x,1.0)*(1.0+uBass*0.4);
    vec3 b=vec3(0.0); float ws=0.0;
    for(int i=0;i<16;i++){
      float fi2=float(i), a=fi2*2.39996, rr=sqrt((fi2+0.5)/16.0);
      float w=1.0-rr*0.6;
      b+=sampleVid(suv+vec2(cos(a),sin(a))*rr*r*3.0)*w; ws+=w;
    }
    b/=ws;
    vec3 sh=sampleVid(suv);
    vec3 soft=mix(sh,b,0.5+uMorph*0.4);
    vec3 bloom=pow(b,vec3(2.0))*(0.9+uLoud*0.6);
    vec3 dv=soft*0.88+bloom+vec3(0.035,0.03,0.045);
    vec3 cs=col*0.82+col*col*0.45+vec3(0.025,0.02,0.035);
    vec3 scr=1.0-(1.0-cs)*(1.0-clamp(dv,0.0,1.0));
    return mix(col, scr*vec3(1.03,0.99,1.02), uVidMix);
  } else if(vm==18){
    // Mirror: the frame folded on its center line, screened over the scene.
    vec2 t=vec2(0.5-abs(suv.x-0.5), suv.y);
    vec3 vv=sampleVid(t);
    return mix(col, 1.0-(1.0-col)*(1.0-vv), uVidMix);
  } else if(vm==19){
    // Grid: the frame tiled 2x2 up to 5x5 with Detail.
    float n=floor(mix(2.0,5.99,uDetail));
    vec3 vv=sampleVid(fract(suv*n));
    return mix(col, 1.0-(1.0-col)*(1.0-vv), uVidMix);
  } else if(vm==20){
    // Halftone: the frame as a dot screen in the scene's palette, over the scene.
    float cells=floor(mix(40.0,140.0,uDetail));
    vec2 asp=vec2(uRes.x/uRes.y,1.0);
    vec2 g=suv*asp*cells; g=mat2(0.7071,-0.7071,0.7071,0.7071)*g;
    vec2 id=floor(g)+0.5, f=fract(g)-0.5;
    vec2 cc=(mat2(0.7071,0.7071,-0.7071,0.7071)*id)/cells/asp;
    float l=vidLuma(cc);
    float rad=sqrt(l)*0.62*(1.0+uBass*0.25);
    float fw=fwidth(length(f))+1e-4;
    float dot1=1.0-smoothstep(rad-fw,rad+fw,length(f));
    vec3 ink=pal(l*1.3+uHigh*0.25)*1.2;
    return mix(col, ink, dot1*uVidMix);
  }
  if(vm==0){
    v = sampleVid(suv);
  } else if(vm==1){
    float a=atan(uv.y,uv.x), r=length(uv);
    float seg=floor(mix(4.0,12.0,uMorph));
    a=abs(mod(a*seg/6.28318,1.0)-0.5)*2.0;
    v = sampleVid(vec2(a, fract(r*0.8+uTime*0.02)));
  } else if(vm==2){
    float l=dot(col,vec3(0.33));
    vec2 d=vec2(l-0.5, dot(col,vec3(0.2,0.5,0.3))-0.5)*0.4*(0.35+uBass);
    v = sampleVid(suv+d);
  } else {
    v = sampleVid(suv);
    if(uSceneOff>0.5) return v*uVidMix;
    float l=dot(v,vec3(0.299,0.587,0.114));
    return col*mix(1.0, l*2.3, uVidMix) + pal(l*1.6+uHigh*0.3)*l*uVidMix*0.4;
  }
  return mix(col, 1.0-(1.0-col)*(1.0-v), uVidMix);
}

// Up to two looks at once: the second runs on what the first produced. With
// the scene switched off the first pass already owns the whole image, so the
// second is skipped rather than drawn over black.
// The second look is compiled in only under VID2 (the host sets it while Stack
// is on). Its call site inlines videoLook a second time, with every roto, ASCII,
// mesh and palette tap, and on Windows that copy was about half of every
// program's compile; one loop over both looks compiled slower still.
vec3 videoLayer(vec2 uv, vec2 suv, vec3 col){
  vec3 c=videoLook(uv,suv,col,uVidMode);
#ifdef VID2
  if(uVidMode2>0 && uVidMode2-1!=uVidMode && uSceneOff<0.5) c=videoLook(uv,suv,c,uVidMode2-1);
#endif
  return c;
}
void main(){
  palSetup();
  vec2 uv=(gl_FragCoord.xy*2.0-uRes)/uRes.y;
  vec2 suv=gl_FragCoord.xy/uRes;
  float plF=1.0;
  vec3 scn=vec3(0.0);
  // Declared ahead of the "vec3 col;" line: everything from there to the
  // videoLayer call is the per-family dispatch, which each program swaps out for
  // its own single call — anything declared inside it is gone from the others.
  // Every 3D preset mode must be listed. DNA Field, Romanesco and Cathedral
  // (43-45) were missing, so the clearance pass wrote a color instead of the
  // push's float bits and the frame decoded it as a push of ~1e38: black.
  bool is3 = (uMode<=5) || (uMode>=12 && uMode<=16) || (uMode>=30 && uMode<=36) || (uMode>=41 && uMode<=45) || uMode==53;
  // Text in the flat families is not drawn on top of the picture — it deforms
  // it. Pushing the sampling point along the field's gradient makes every
  // stripe, rib and filament bend around the letterforms, so the type is
  // legible as a shape in the pattern while the pattern itself stays continuous.
  if(!is3 && abs(uPlane.x)+abs(uPlane.y)>1e-4){
    // Plane basis = Ry(roll)*Rx(pitch); eye at (0,0,-F). At zero tilt this is
    // the identity, so an untilted frame is pixel-for-pixel what it was.
    float F=1.8, ca=cos(uPlane.x), sa=sin(uPlane.x), cb=cos(uPlane.y), sb=sin(uPlane.y);
    vec3 ex=vec3(cb,0.0,-sb), ey=vec3(sa*sb,ca,sa*cb), pn=vec3(ca*sb,-sa,ca*cb);
    vec3 d=vec3(uv,F);
    float dn=dot(pn,d);
    if(dn>1e-3){
      float t=F*pn.z/dn;
      vec3 hp=vec3(0.0,0.0,-F)+d*t;
      uv=vec2(dot(hp,ex),dot(hp,ey));
      // Horizon fade + distance haze: past a few plane-widths a pixel covers
      // more field than the escape loop can resolve, which reads as fizz.
      plF=smoothstep(0.0,0.08,dn/length(d))*exp(-max(t-1.0,0.0)*0.28);
    } else { uv=vec2(0.0); plF=0.0; }
  }
  vec2 tq=vec2(0.0);
  float tS=1e9;
  if(uTxtOn>0.5 && !is3){
    // Flat scenes have no depth to turn through: yaw and pitch foreshorten.
    tq=(uv-vec2(uTxtX,uTxtY))/max(uTxtScale,0.02); tq/=max(abs(vec2(cos(uTxtRy),cos(uTxtRx))),vec2(0.08)); tq*=rot(uTxtRot);
    tS=txtSD(tq);
    if(uTxtWarp>0.001){
      float hh=0.012;
      vec2 g=vec2(txtSD(tq+vec2(hh,0.0))-tS, txtSD(tq+vec2(0.0,hh))-tS);
      float gl2=length(g);
      // Falls off with distance from the letter edge, so the deformation is a
      // local bulge around the type and the rest of the frame is untouched.
      if(gl2>1e-6) uv += (g/gl2)*exp(-abs(tS)*5.0)*uTxtWarp*0.4*max(uTxtScale,0.02);
    }
    if(uTxtJit>0.001){
      float lj=txtLetter(tq);
      uv += (vec2(hash(vec2(lj,floor(uTime*22.0))),hash(vec2(lj+7.0,floor(uTime*22.0))))-0.5)*uTxtJit*0.05;
    }
  }
  if(uDepthOut>0.5) uv=vec2(0.0);
  vec3 col;
  if(is3) col=render3(uv);
  else if(uMode>=22 && uMode<30) col=synth(uv,uMode-22);
  else col=sc2(uv);
  col=videoLayer(uv,suv,scn=col);
  col*=plF;
  if(uClrPass>0.5 && is3){
    highp uint cb=floatBitsToUint(gProbe.x);
    fragColor=vec4(float(cb&255u),float((cb>>8)&255u),float((cb>>16)&255u),float(cb>>24))/255.0;
    return;
  }
  if(uCamProbe>0.5 && is3 && gProbeC.a>0.5){ fragColor=vec4(gProbeC.rgb,1.0); return; }
  if(uCamProbe>0.5 && is3){
    float e=clamp((log2(max(abs(gProbe.x),1e-12))+40.0)/64.0,0.0,1.0)*65535.0;
    fragColor=vec4(floor(e/256.0)/255.0, mod(floor(e),256.0)/255.0, gProbe.x<0.0?1.0:0.0, 1.0);
    return;
  }
  if(uDepthOut>0.5){
    // 16 bits per axis over a +/-32 world box: high bytes in the first column
    // of the probe, low bytes in the second.
    vec3 q=clamp(gPiv/32.0*0.5+0.5,0.0,1.0)*255.0;
    fragColor=vec4(gl_FragCoord.x<1.0?floor(q)/255.0:fract(q), gHit);
    return;
  }
  // Ink pass: the letterforms take the scene's own color down and lift a rim,
  // so the type reads as cut out of the material rather than laid over it.
  if(uTxtOn>0.5 && !is3 && tS<0.5){
    // Ink has a floor while the message is on. At a low Ink setting the flat
    // families showed nothing at all — the type is a deformation of the pattern
    // there, not a layer over it — so scenes looked like they had lost the text
    // while the 3D and canvas sets still showed it.
    float inkA=max(uTxtInk,0.28);
    float aa=0.02/max(uTxtScale,0.02);
    float m=smoothstep(aa,-aa,tS);
    float rim=smoothstep(aa*3.0,0.0,abs(tS));
    float li=txtLetter(tq);
    float onLit=1.0-smoothstep(0.0,0.9,abs(li-uTxtLit));
    vec3 ink=mix(col*0.18, pal(uTxtHue)*(0.7+onLit*1.2), 0.55);
    col=mix(col, ink, m*inkA);
    col+=pal(uTxtHue+0.1)*rim*inkA*(0.35+onLit*0.6);
  }
  col*=1.0+uLoud*0.5*uReact;
  col*=1.0-0.28*dot(uv,uv)*0.42;
  col=col/(1.0+col*0.7);
  col=pow(max(col,0.0),vec3(0.85));
  bool vOn=uHasTex>0.5 && uVidMix>0.001 && uFeed>0.002;
  if(uFeed>0.002){
    if(vOn){
      scn*=plF*(1.0+uLoud*0.5*uReact)*(1.0-0.28*dot(uv,uv)*0.42);
      scn=scn/(1.0+scn*0.7);
      scn=pow(max(scn,0.0),vec3(0.85));
    }
    vec2 cc=suv-0.5;
    float z=1.0+uDrift*(0.004+uBass*0.014);
    float a=uDrift*(0.0015+uHigh*0.005)*sin(uTime*0.13);
    vec2 t=(rot(a)*cc)/z+0.5;
    vec4 pv=texture(uPrev,t);
    // Alpha of the previous frame holds how much of it was fractal rather than
    // video, so only the fractal's share is fed back.
    float k=(vOn && uCoCOut<0.5) ? pv.a : 1.0;
    col=max(col, pv.rgb*k*uFeed);
    if(vOn) scn=max(scn, pv.rgb*k*uFeed);
  }
  // Scene transitions. The outgoing image is the previous COMPOSITED frame, so
  // whatever warp is applied here is re-applied to its own output next frame —
  // a tiny per-frame conformal step iterated over the fade becomes a large,
  // perfectly smooth motion, and the recursion is itself self-similar. That is
  // why every mode below is a small step rather than a big displacement.
  if(uXfade>0.002){
    float xf=clamp(uXfade,0.0,0.92);
    float age=xf/0.92;              // 1 at the cut, 0 when the fade has run out
    float ar=uRes.x/uRes.y;
    vec2 q=(suv-0.5)*vec2(ar,1.0);
    int xm=int(uXfMode+0.5);
    float bl=xf;
    if(xm==1){
      // Möbius: z -> (z+t)/(1+tz). Conformal, so the outgoing set is carried off
      // the frame with its angles intact — it reads as the same fractal moving,
      // not as one picture sliding over another.
      vec2 t=vec2(0.078,0.045)*age;
      vec2 nu=q+t;
      vec2 de=vec2(1.0+(t.x*q.x-t.y*q.y), t.x*q.y+t.y*q.x);
      q=vec2(nu.x*de.x+nu.y*de.y, nu.y*de.x-nu.x*de.y)/max(dot(de,de),1e-6);
    } else if(xm==2){
      // z -> z^p. Multiplying the argument is exactly what one step of z²+c does
      // to the angle, so the outgoing frame folds onto itself the way the set it
      // depicts does.
      float r=length(q), th=atan(q.y,q.x);
      float p=1.0+0.068*age;
      r=pow(max(r,1e-5),p); th*=p;
      q=vec2(cos(th),sin(th))*r;
    } else if(xm==3){
      // No warp: the old frame erodes along its own escape-time banding, so the
      // dissolve follows the level sets of the fractal instead of a noise field.
      vec3 pc=texture(uPrev,suv).rgb;
      float lp=dot(pc,vec3(0.299,0.587,0.114));
      float band=fract(lp*7.0)*0.45+lp*0.55;
      bl=xf*smoothstep(0.94-age, 1.10-age, band+0.08);
    } else if(xm==4){
      // Droste: log-spiral zoom with rotation. Self-similar, so the outgoing set
      // appears to fall into itself while the new one arrives.
      float r=length(q), th=atan(q.y,q.x);
      float k=0.052*age;
      r*=1.0-k; th+=k*2.2;
      q=vec2(cos(th),sin(th))*r;
    } else if(xm==5){
      // A fractional step of the quadratic map itself, seeded by the scene's own
      // constants, so the old frame is pulled through the map it was drawn from.
      vec2 c=vec2(uCA*0.62-0.5, uCB*0.62-0.31);
      vec2 z2=vec2(q.x*q.x-q.y*q.y, 2.0*q.x*q.y)+c*0.25;
      q=mix(q, z2, 0.082*age);
    } else if(xm==6){
      // Wipe whose edge is bent by the outgoing frame's own brightness, so the
      // new scene arrives through the dark parts of the old one first. A straight
      // line crossing the frame reads as two pictures; this reads as one
      // dissolving into the next along its own structure.
      vec3 pc=texture(uPrev,suv).rgb;
      float lp=dot(pc,vec3(0.299,0.587,0.114));
      float x=suv.x*0.72+lp*0.28;
      bl=xf*smoothstep(1.05-age-0.24, 1.05-age+0.24, x);
    } else if(xm==7){
      // Slice: horizontal bands shear by their own amount and reseed a few times
      // a second, so the outgoing frame comes apart in strips. Band count rides
      // Detail, which keeps the transition in the same register as the scene.
      float rows=mix(8.0,34.0,uDetail);
      float bi=floor(suv.y*rows);
      float j=hash(vec2(bi,floor(uTime*9.0)))-0.5;
      q.x+=j*0.55*age;
    } else if(xm==8){
      // Zoom-through: the outgoing frame accelerates toward the viewer and
      // smears radially as it goes. Four taps along the ray are enough to read
      // as motion blur without a real blur pass.
      q*=1.0-0.16*age;
      vec3 acc=vec3(0.0);
      for(int si=0;si<4;si++){
        vec2 pv2=(q*(1.0+float(si)*0.024*age))/vec2(ar,1.0)+0.5;
        acc+=texture(uPrev,pv2).rgb;
      }
      col=mix(col, acc*0.25, clamp(xf,0.0,0.92));
      bl=0.0;
    }
    vec2 pv=q/vec2(ar,1.0)+0.5;
    col=mix(col, texture(uPrev,pv).rgb, clamp(bl,0.0,0.92));
  }
  col+=(hash(gl_FragCoord.xy+fract(uTime))-0.5)*0.016;
  float oA=1.0;
  if(vOn) oA=clamp(dot(scn,vec3(0.333))/max(dot(col,vec3(0.333)),1e-3),0.0,1.0);
  fragColor=vec4(col,oA);
#ifdef SURF3D
  // Alpha carries the circle of confusion for the post pass to size its gather
  // — but ONLY when that pass is going to run. Otherwise this frame is the one
  // being composited and alpha has to mean opacity.
  if(uCoCOut>0.5) fragColor.a=gCoC;
#endif
}`;

const PRESETS = [
  // 3D raymarched distance estimators
  {name:'Mandelbulb',   grp:'BULB', kind:'3D', mode:0,  p:{morph:0.45,detail:0.55,speed:0.9,zoom:0.42,hue:0.08,cc:0.25}},
  {name:'Menger',       grp:'LATT', kind:'3D', mode:1,  p:{morph:0.30,detail:0.60,speed:0.8,zoom:0.50,hue:0.55,cc:0.4}},
  {name:'Kaleido IFS',  grp:'SPHR', kind:'3D', mode:2,  p:{morph:0.40,detail:0.65,speed:1.0,zoom:0.55,hue:0.72,cc:0.35}},
  {name:'Apollonian',   grp:'SPHR', kind:'3D', mode:3,  p:{morph:0.35,detail:0.70,speed:0.7,zoom:0.35,hue:0.30,cc:0.3}},
  {name:'Quat Julia',   grp:'BULB', kind:'3D', mode:4,  p:{morph:0.50,detail:0.60,speed:0.8,zoom:0.45,hue:0.86,cc:0.45}},
  {name:'Sierpinski',   grp:'LATT', kind:'3D', mode:5,  p:{morph:0.40,detail:0.60,speed:0.6,zoom:0.50,hue:0.48,cc:0.3}},
  {name:'Mandelbox',    grp:'LATT', kind:'3D', mode:12, p:{morph:0.4,detail:0.72,speed:0.7,zoom:0.4,hue:0.15,ca:0.5,cb:0.4,cc:0.35,iter:0.62}},
  {name:'Kleinian',     grp:'SPHR', kind:'3D', mode:13, p:{morph:0.4,detail:0.65,speed:0.6,zoom:0.45,hue:0.6,ca:0.5,cb:0.5,cc:0.5}},
  {name:'Juliabulb',    grp:'BULB', kind:'3D', mode:14, p:{morph:0.5,detail:0.6,speed:0.8,zoom:0.4,hue:0.8,ca:0.42,cb:0.58,cc:0.5}},
  {name:'Octa Flake',   grp:'LATT', kind:'3D', mode:15, p:{morph:0.4,detail:0.6,speed:0.7,zoom:0.5,hue:0.35,ca:0.5,cb:0.3,cc:0.3}},
  {name:'Hybrid Box',   grp:'LATT', kind:'3D', mode:16, p:{morph:0.4,detail:0.6,speed:0.6,zoom:0.42,hue:0.5,ca:0.5,cb:0.5,cc:0.4}},
  {name:'Pseudo-Klein', grp:'SPHR', kind:'3D', mode:30, p:{morph:0.4,detail:0.62,speed:0.6,zoom:0.4,hue:0.66,ca:0.5,cb:0.5,cc:0.4,iter:0.5}},
  {name:'Amazing Surf', grp:'BULB', kind:'3D', mode:31, p:{morph:0.45,detail:0.6,speed:0.5,zoom:0.42,hue:0.12,ca:0.5,cb:0.5,cc:0.5,iter:0.55}},
  {name:'Tetra Fold',   grp:'LATT', kind:'3D', mode:32, p:{morph:0.4,detail:0.6,speed:0.7,zoom:0.45,hue:0.4,ca:0.5,cb:0.5,cc:0.35,iter:0.55}},
  {name:'Menger Rot',   grp:'LATT', kind:'3D', mode:33, p:{morph:0.4,detail:0.62,speed:0.6,zoom:0.45,hue:0.78,ca:0.5,cb:0.5,cc:0.5,iter:0.5}},
  {name:'Gyroid',       grp:'BULB', kind:'3D', mode:34, p:{morph:0.5,detail:0.62,speed:0.55,zoom:0.44,hue:0.02,ca:0.45,cb:0.32,cc:0.4,iter:0.6}},
  {name:'DNA',          grp:'LATT', kind:'3D', mode:43, p:{morph:0.45,detail:0.55,speed:0.5,zoom:0.4,hue:0.55,ca:0.62,cb:0,cc:0.62,iter:0.6}},
  {name:'Spudsville',   grp:'BULB', kind:'3D', mode:35, p:{morph:0.45,detail:0.62,speed:0.55,zoom:0.28,hue:0.7,ca:0.5,cb:0.5,cc:0.4,iter:0.5}},
  {name:'Quat Mandel',  grp:'BULB', kind:'3D', mode:36, p:{morph:0.4,detail:0.6,speed:0.7,zoom:0.42,hue:0.9,ca:0.5,cb:0.5,cc:0.35,iter:0.58}},
  {name:'HexKochMosely',grp:'LATT',kind:'3D', mode:42, p:{morph:0.42,detail:0.60,speed:0.6,zoom:0.30,hue:0.45,ca:0.5,cb:0.45,cc:0.2,iter:0.5}},
  {name:'Tesseract',    grp:'LATT', kind:'3D', mode:41, p:{morph:0.45,detail:0.55,speed:0.5,zoom:0.22,hue:0.60,ca:0.5,cb:0.3,cc:0.34,iter:0.5}},
  // 2D escape-time
  {name:'Mandelbrot',   grp:'FLD', kind:'2D', mode:6,  p:{morph:0.85,detail:0.35,speed:0.6,zoom:0,hue:0.2,ca:0.5,cb:0.5,cc:0.71,iter:0.64}},
  {name:'Julia',        grp:'FLD', kind:'2D', mode:7,  p:{morph:0.5,detail:0.6,speed:1.0,zoom:0.05,hue:0.42,ca:0.2,cb:0.13,cc:0.35,iter:0.64}},
  {name:'Sine Lambda',  grp:'FLD', kind:'2D', mode:8,  p:{morph:0.08,detail:0.22,speed:0.5,zoom:0,hue:0.05,ca:0.9,cb:0.31,cc:0.65,iter:0.33}},
  {name:'Mirror Tunnel',grp:'TUN', kind:'2D', mode:10, p:{morph:0.55,detail:0.50,speed:1.1,zoom:0.40,hue:0.62,cc:0.3}},
  {name:'Flow',         grp:'TUN', kind:'2D', mode:11, p:{morph:0.42,detail:0.45,speed:1.0,zoom:0.45,hue:0.90,cc:0.5}},
  {name:'Magnet',       grp:'FLD', kind:'2D', mode:17, p:{morph:0.23,detail:0.81,speed:0.5,zoom:0,hue:0.25,ca:0.42,cb:0.69,cc:0.22,iter:0.61}},
  {name:'Phoenix',      grp:'FLD', kind:'2D', mode:18, p:{morph:0.46,detail:0.14,speed:0.6,zoom:0,hue:0.55,ca:0.69,cb:0.31,cc:0.21,iter:0.13}},
  {name:'Ship Julia',   grp:'FLD', kind:'2D', mode:20, p:{morph:0.67,detail:0.72,speed:0.6,zoom:0,hue:0.08,ca:0.49,cb:0.8,cc:0.72,iter:0.85}},
  {name:'Celtic',       grp:'FLD', kind:'2D', mode:21, p:{morph:0.53,detail:0.66,speed:0.5,zoom:0.09,hue:0.45,ca:0.71,cb:0.8,cc:0.81,iter:0.44}},
  {name:'Newton',       grp:'FLD', kind:'2D', mode:19, p:{morph:0.41,detail:0.43,speed:0.45,zoom:0.31,hue:0.62,ca:0.43,cb:0.5,cc:0.2,iter:0.6}},
  {name:'Lyapunov',     grp:'FLD', kind:'2D', mode:37, p:{morph:0.4,detail:0.6,speed:0.4,zoom:0.28,hue:0.3,ca:0.5,cb:0.5,cc:0.3,iter:0.6}},
  {name:'Harmony',      grp:'FLD', kind:'2D', mode:39, p:{morph:0.5,detail:0.6,speed:0.35,zoom:0.02,hue:0.55,ca:0.5,cb:0.5,cc:0.3,iter:0.59}},
  {name:'Spider',       grp:'FLD', kind:'2D', mode:38, p:{morph:0.35,detail:0.55,speed:0.5,zoom:0,hue:0.48,ca:0.5,cb:0.5,cc:0.35,iter:0.55}},
  // Synth / audio-reactive shaders
  {name:'Spectrum',     grp:'SYN', kind:'SYN', mode:22, p:{morph:0.3,detail:0.62,speed:0.8,zoom:0.5,hue:0,ca:0.55,cb:0.5,cc:0.3}},
  {name:'Tri Emitter',  grp:'SYN', kind:'SYN', mode:23, p:{morph:0.0,detail:0.55,speed:0.9,zoom:0.45,hue:0,ca:0.5,cb:0.5,cc:0.45}},
  {name:'Particles',    grp:'SYN', kind:'SYN', mode:24, p:{morph:0.4,detail:0.72,speed:0.9,zoom:0.5,hue:0,ca:0.5,cb:0.5,cc:0.4}},
  {name:'Atom',         grp:'SYN', kind:'SYN', mode:25, p:{morph:0.0,detail:0.6,speed:1.0,zoom:0.5,hue:0,ca:0.5,cb:0.5,cc:0.3}},
  {name:'Grid Pulse',   grp:'SYN', kind:'SYN', mode:26, p:{morph:0.35,detail:0.68,speed:0.8,zoom:0.5,hue:0,ca:0.6,cb:0.5,cc:0.25}},
  {name:'Ribbons',      grp:'SYN', kind:'SYN', mode:27, p:{morph:0.4,detail:0.75,speed:0.9,zoom:0.5,hue:0,ca:0.55,cb:0.5,cc:0.4}},
  {name:'Ink Blobs',    grp:'SYN', kind:'SYN', mode:28, p:{morph:0.45,detail:0.66,speed:0.7,zoom:0.45,hue:0,ca:0.55,cb:0.5,cc:0.45}},
  // Canvas-drawn scenes (modes >= 90): no shader family, no raymarch pass.
  {name:'Spectrum Mesh',grp:'SYN', kind:'2DC', mode:90, p:{morph:0.4,detail:0.6,speed:0.9,zoom:0.5,hue:0.2,ca:0.5,cb:0.5,cc:0.3}},
  {name:'Outrun',       grp:'SCN', kind:'2DC', mode:91, p:{morph:0.5,detail:0.6,speed:0.9,zoom:0.5,hue:0.55,ca:0.5,cb:0.5,cc:0.3}},
  {name:'Code Tunnel',  grp:'TUN', kind:'2DC', mode:92, p:{morph:0.5,detail:0.6,speed:0.9,zoom:0.5,hue:0.35,ca:0.5,cb:0.5,cc:0.3}},
  {name:'Half Pipe',    grp:'SCN', kind:'2DC', mode:93, p:{morph:0.5,detail:0.6,speed:0.85,zoom:0.5,hue:0.55,ca:0.5,cb:0.45,cc:0.4,iter:0.5}},
  {name:'Shorebreak',   grp:'SCN', kind:'2DC', mode:94, p:{morph:0.5,detail:0.6,speed:0.7,zoom:0.5,hue:0.5,ca:0.55,cb:0.5,cc:0.5,iter:0.5}},
  {name:'Pascal Weave',  grp:'ATTR', kind:'2DC', mode:95, p:{morph:0.5,detail:0.55,speed:0.6,zoom:0.5,hue:0.42,ca:0.5,cb:0.45,cc:0.5,iter:0.35}},
  {name:'Chaos Sequence',grp:'ATTR', kind:'2DC', mode:96, p:{morph:0.5,detail:0.55,speed:0.6,zoom:0.5,hue:0.62,ca:0.42,cb:0.5,cc:0.2,iter:0.4}},
  {name:'Lerp Polygon',  grp:'ATTR', kind:'2DC', mode:97, p:{morph:0.5,detail:0.55,speed:0.55,zoom:0.5,hue:0.18,ca:0.5,cb:0.5,cc:0.7,iter:0.35}},
  {name:'Bird',          grp:'ATTR', kind:'2DC', mode:98, p:{morph:0.42,detail:0.55,speed:0.45,zoom:0.5,hue:0.09,ca:0.5,cb:0.45,cc:0.66,iter:0.4}},
  {name:'Lorenz',        grp:'ATTR', kind:'2DC', mode:99, p:{morph:0.42,detail:0.55,speed:0.5,zoom:0.5,hue:0.55,ca:0.5,cb:0.45,cc:0.55,iter:0.35}},
  {name:'Thomas',        grp:'ATTR', kind:'2DC', mode:100,p:{morph:0.5,detail:0.55,speed:0.5,zoom:0.5,hue:0.28,ca:0.45,cb:0.45,cc:0.62,iter:0.6}},
  {name:'Hypno Swirl',   grp:'TUN', kind:'2DC', mode:101,p:{morph:0.42,detail:0.4,speed:0.45,zoom:0.5,hue:0.6,ca:0.14,cb:0.4,cc:1.0,iter:0.0}},
  {name:'Black Hole',    grp:'TUN', kind:'2DC', mode:102,p:{morph:0.72,detail:0.3,speed:0.5,zoom:0.5,hue:0.08,ca:0.5,cb:0.5,cc:0.45,iter:0.45}},
  {name:'Disco Robot',   grp:'SCN', kind:'2DC', mode:103,p:{morph:0.5,detail:0.6,speed:0.85,zoom:0.5,hue:0.5,ca:0.55,cb:0.5,cc:0.45,iter:0.5}},
  {name:'Aizawa',        grp:'ATTR', kind:'2DC', mode:104,p:{morph:0.46,detail:0.5,speed:0.5,zoom:0.5,hue:0.62,ca:0.5,cb:0.5,cc:0.72,iter:0.45}},
  // Fractal flames: IFS point scatter, log-density tone map.
  {name:'Spiral Flame',  grp:'FLM', kind:'2DC', mode:105,p:{morph:0.5,detail:0.55,speed:0.4,zoom:0.5,hue:0.5,ca:0.5,cb:0.5,cc:0.2,iter:0}},
  {name:'Dragon Flame',  grp:'FLM', kind:'2DC', mode:106,p:{morph:0.5,detail:0.55,speed:0.4,zoom:0.5,hue:0.5,ca:0.5,cb:0.5,cc:0.2,iter:0}},
  {name:'Fern Flame',    grp:'FLM', kind:'2DC', mode:107,p:{morph:0.5,detail:0.55,speed:0.4,zoom:0.5,hue:0.5,ca:0.5,cb:0.5,cc:0.2,iter:0}},
  {name:'Galaxy Flame',  grp:'FLM', kind:'2DC', mode:108,p:{morph:0.5,detail:0.55,speed:0.4,zoom:0.5,hue:0.5,ca:0.5,cb:0.5,cc:0.3,iter:0.4}},
  // Video scenes: the clip is part of the set (color bars stand in without one).
  {name:'Drive-in',grp:'SCN', kind:'2DC', mode:109,p:{morph:0.5,detail:0.5,speed:0.6,zoom:0.5,hue:0.62,ca:0.5,cb:0.5,cc:0.3,iter:0.5}},
  {name:'Billboard City',grp:'SCN', kind:'2DC', mode:110,p:{morph:0.5,detail:0.5,speed:0.6,zoom:0.5,hue:0.58,ca:0.5,cb:0.5,cc:0.3,iter:0.5}},
  {name:'TV Wall',grp:'SCN', kind:'2DC', mode:111,p:{morph:0.5,detail:0.5,speed:0.6,zoom:0.5,hue:0.5,ca:0.5,cb:0.5,cc:0.3,iter:0.5}},
  {name:'Mirage',grp:'SCN', kind:'2DC', mode:112,p:{morph:0.5,detail:0.5,speed:0.6,zoom:0.5,hue:0.08,ca:0.5,cb:0.5,cc:0.3,iter:0.5}},
  {name:'Frame Corridor',grp:'SCN', kind:'2DC', mode:113,p:{morph:0.5,detail:0.5,speed:0.6,zoom:0.5,hue:0.1,ca:0.5,cb:0.5,cc:0.3,iter:0.5}},
  {name:'Reflection Pool',grp:'SCN', kind:'2DC', mode:114,p:{morph:0.5,detail:0.5,speed:0.6,zoom:0.5,hue:0.55,ca:0.5,cb:0.5,cc:0.3,iter:0.5}},
  {name:'Starfield Warp',grp:'SCN', kind:'2DC', mode:115,p:{morph:0.5,detail:0.5,speed:0.6,zoom:0.5,hue:0.66,ca:0.5,cb:0.5,cc:0.3,iter:0.5}},
  {name:'Sphere',grp:'SCN', kind:'2DC', mode:116,p:{morph:0.5,detail:0.5,speed:0.5,zoom:0.5,hue:0.75,ca:0.3,cb:0.5,cc:0.3,iter:0.5}},
  // Added last so the stored slots and cues, which name scenes by index, keep theirs.
  {name:'Cathedral',grp:'LATT', kind:'3D', mode:45,p:{morph:0.45,detail:0.75,speed:0.4,zoom:0.58,hue:0.08,ca:0.5,cb:0.5,cc:0.3,iter:0.7}},
  {name:'Romanesco',grp:'BULB', kind:'3D', mode:44,p:{morph:0.6,detail:0.55,speed:0.5,zoom:0.42,hue:0.25,ca:0.2,cb:0.45,cc:0.35,iter:0.5}},
  {name:'Quadratic Map', grp:'ATTR', kind:'2DC', mode:117,p:{morph:0.3,detail:0.5,speed:0.3,zoom:0.5,hue:0.02,ca:0.0,cb:0.45,cc:0.85,iter:0.3}},
  {name:'Clifford',      grp:'ATTR', kind:'2DC', mode:118,p:{morph:0.5,detail:0.5,speed:0.4,zoom:0.5,hue:0.55,ca:0.5,cb:0.45,cc:0.8,iter:0.4}},
  {name:'Halvorsen',     grp:'ATTR', kind:'2DC', mode:119,p:{morph:0.5,detail:0.55,speed:0.5,zoom:0.5,hue:0.75,ca:0.5,cb:0.45,cc:0.6,iter:0.45}},
  {name:'Rössler',       grp:'ATTR', kind:'2DC', mode:120,p:{morph:0.55,detail:0.55,speed:0.5,zoom:0.5,hue:0.12,ca:0.4,cb:0.45,cc:0.7,iter:0.45}},
  // Mandalas: dihedral symmetry over seven pattern sources (shader family
  // P_MND, one program each) and two orbit scenes drawn on the canvas.
  {name:'Mandala Rings', grp:'MND', kind:'2D',  mode:46, p:{morph:0.33,detail:0.5,speed:0.5,zoom:0,hue:0.08,ca:0.5,cb:0.35,cc:0.45,iter:0.5}},
  {name:'Droste',        grp:'MND', kind:'2D',  mode:47, p:{morph:0.33,detail:0.5,speed:0.5,zoom:0,hue:0.6,ca:0.4,cb:0.3,cc:0.5,iter:0.5}},
  {name:'Chladni',       grp:'MND', kind:'2D',  mode:48, p:{morph:0.3,detail:0.5,speed:0.5,zoom:0,hue:0.12,ca:0.5,cb:0.4,cc:0.4,iter:0.3}},
  {name:'Quasicrystal',  grp:'MND', kind:'2D',  mode:49, p:{morph:0.25,detail:0.4,speed:0.45,zoom:0,hue:0.55,ca:0.3,cb:0,cc:0.4,iter:0.6}},
  {name:'Julia Mandala', grp:'MND', kind:'2D',  mode:50, p:{morph:0.33,detail:0.5,speed:0.4,zoom:0,hue:0.8,ca:0.8,cb:0.2,cc:0.5,iter:0.5}},
  {name:'Rosette',       grp:'MND', kind:'2D',  mode:51, p:{morph:0.27,detail:0.5,speed:0.45,zoom:0,hue:0.3,ca:0.4,cb:0.45,cc:0.35,iter:0.5}},
  {name:'Hyperbolic',    grp:'MND', kind:'2D',  mode:52, p:{morph:0.33,detail:0.5,speed:0.45,zoom:0,hue:0.66,ca:0.6,cb:0.5,cc:0.3,iter:0.6}},
  {name:'Spirograph',    grp:'MND', kind:'2DC', mode:121,p:{morph:0.4,detail:0.5,speed:0.5,zoom:0.5,hue:0.1,ca:0.6,cb:0.4,cc:0.5,iter:0.5}},
  {name:'Symmetric Chaos',grp:'MND',kind:'2DC', mode:122,p:{morph:0.3,detail:0.5,speed:0.35,zoom:0.5,hue:0.75,ca:0.2,cb:0.45,cc:0.85,iter:0.3}},
  // Procedural landscapes: a 3D floating island and a 2D reaction-diffusion
  // field simulated on the canvas.
  {name:'Sky Island',    grp:'SCN', kind:'3D',  mode:53, p:{morph:0.5,detail:0.6,speed:0.4,zoom:0.42,hue:0.3,ca:0.6,cb:0.45,cc:0.4,iter:0.55}},
  {name:'Reaction-Diffusion',grp:'SCN',kind:'2DC',mode:123,p:{morph:0.35,detail:0.5,speed:0.5,zoom:0.5,hue:0.55,ca:0.5,cb:0.4,cc:0.5,iter:0.5}}
];

const SLIDER_DEFS = [
  {key:'morph',  label:'Morph'},
  {key:'detail', label:'Detail'},
  {key:'speed',  label:'Speed'},
  {key:'zoom',   label:'Zoom'},
  {key:'react',  label:'React'},
  {key:'hue',    label:'Hue'}
];

const SOURCES = [
  {id:'off',  tag:'—'},
  {id:'lfo',  tag:'LFO'},
  {id:'bass', tag:'BAS'},
  {id:'mid',  tag:'MID'},
  {id:'high', tag:'HGH'},
  {id:'lvl',  tag:'LVL'}
];

const VID_MODES = [
  {id:0, name:'Blend'},
  {id:1, name:'Kaleido'},
  {id:2, name:'Warp'},
  {id:3, name:'Luma'},
  {id:4, name:'Roto'},
  {id:5, name:'Ink'},
  {id:6, name:'Portal'},
  {id:7, name:'Slice'},
  {id:8, name:'Chroma'},
  {id:9, name:'Cells'},
  {id:10, name:'Diff'},
  {id:11, name:'Surface'},
  {id:12, name:'Emit'},
  {id:13, name:'Ascii'},
  {id:14, name:'Wire'},
  {id:15, name:'Void'},
  {id:16, name:'Quad'},
  {id:17, name:'Dream'},
  {id:18, name:'Mirror'},
  {id:19, name:'Grid'},
  {id:20, name:'Halftone'}
];

const KEYMAP = ['1','2','3','4','5','6','7','8','9','q','w','e'];


const _SDBOX = FRAG.indexOf('float sdBox(');
const _E2G = FRAG.indexOf('#ifdef P_E2A');
const _E2 = _E2G >= 0 ? _E2G : FRAG.indexOf('vec3 escape2(');
// Start of the synth chunk: kfold/synF are synth-only helpers that live just
// above synth() itself, so the split has to begin there or the syn program
// loses them to the 2D chunk.
const _SYN_A = FRAG.indexOf('vec2 kfold(');
const _SYN_B = FRAG.indexOf('vec3 sampleVid(vec2 t){');
const _MAIN = FRAG.indexOf('void main(){');
const _HEAD = FRAG.slice(0, _SDBOX);
// Per-cell variation for Repeat space. The 3D estimators read uMorph/uCA/uCB
// directly, so on the 3D programs those names are re-pointed at uniform +
// offset; map() sets the offsets from the cell hash around each mapG call and
// zeroes them again, so shading and everything outside the estimator sees the
// plain uniforms. A self-referencing macro is not re-expanded, and it is
// defined after the uniform declarations in _HEAD, so they are untouched.
const _VARY3 = 'float gVM=0.0,gVA=0.0,gVB=0.0,gVC=0.0,gVZ=0.0,gVS=0.0,gVP=0.0,gVF=1.0;\n#define uMorph (uMorph+gVM)\n#define uCA (uCA+gVA)\n#define uCB (uCB+gVB)\n#define uCC (uCC+gVC)\n#define uZoom (uZoom+gVZ)\n#define uSpin (uSpin+gVS)\n#define uSpeed (uSpeed+gVP)\n#define fi() (fi()*gVF)\n';
const _B3 = FRAG.slice(_SDBOX, _E2);
const _B2 = FRAG.slice(_E2, _SYN_A);
const _BS = FRAG.slice(_SYN_A, _SYN_B);
const _VID = FRAG.slice(_SYN_B, _MAIN);
const _TAILSRC = FRAG.slice(_MAIN);
const _DISPATCH = FRAG.slice(FRAG.indexOf('  vec3 col;'), FRAG.indexOf('  col=videoLayer('));
const _tail = d => _TAILSRC.replace(_DISPATCH, '  vec3 col=' + d + ';\n');
// Vector output encoding: r hit, g/b depth as d/(d+2) in 16 bits, a = trap.
const _VEC_DISPATCH = "  vec3 col=render3(uv);\n#ifdef VEC_OUT\n  { float z=clamp(gVec.y/(gVec.y+2.0),0.0,1.0)*65535.0; fragColor=vec4(gVec.x, floor(z/256.0)/255.0, mod(floor(z),256.0)/255.0, clamp(gVec.z,0.0,1.0)); fragPts=gPts; fragNrm=gNrm; return; }\n#endif\n";
const VEC_FOR = m => {
  if(FAM_OF(m).slice(0,3) !== '3d:') return null;
  const src = _HEAD + '#define SURF3D 1\n#define VEC_OUT 1\nvec4 gVec;\nvec4 gPts;\nvec4 gNrm;\nuniform float uVEdge;\n' + _VARY3 + _B3.replace(_MAPSRC, _mapFor(m)) + _VID + _TAILSRC.replace(_DISPATCH, _VEC_DISPATCH);
  return _slim(src.replace(/uniform\s+int\s+uMode\s*;/, 'const int uMode = ' + (m|0) + ';')
    .replace(/out vec4 fragColor;/, 'layout(location=0) out vec4 fragColor;\nlayout(location=1) out vec4 fragPts;\nlayout(location=2) out vec4 fragNrm;'));
};
// Vector compositor: reads the encoded march buffer and draws edge lines,
// depth contours and a point cloud in the accent color, pulsing on the beat.
const VEC_POST = `#version 300 es
precision highp float;
out vec4 o;
uniform sampler2D uV, uP;
uniform vec2 uRes, uVRes;
uniform vec3 uAcc;
uniform float uStyle, uOnly, uBeat, uLoud, uTime, uVHue;
uniform sampler2D uN;
uniform float uVK;
vec3 N(vec2 p){ return texture(uN,p).rgb*2.0-1.0; }
vec3 hsv(float h,float s,float v){ vec3 k=clamp(abs(mod(h*6.0+vec3(0,4,2),6.0)-3.0)-1.0,0.0,1.0); return v*mix(vec3(1.0),k,s); }
float H(vec2 p){ return texture(uV,p).r; }
float Z(vec2 p){ vec4 t=texture(uV,p); return (t.g*65280.0+t.b*255.0)/65535.0; }
float h2(vec2 p){ return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453); }
void main(){
  vec2 uv=gl_FragCoord.xy/uRes, px=1.0/uVRes;
  vec4 c0=texture(uV,uv);
  float hit=c0.r, z=Z(uv);
  int st=int(uStyle+0.5);
  float pulse=1.0+uBeat*1.6+uLoud*0.6;
  float ink=0.0, glow=0.0;
  // Edges: outer silhouette, occlusion edges (depth jumps) and creases
  // (normal turns), all read off the march buffers. Was: plus the outer silhouette from the hit mask.
  if((st&1)!=0){
    float sil=abs(H(uv-vec2(px.x,0))-H(uv+vec2(px.x,0)))+abs(H(uv-vec2(0,px.y))-H(uv+vec2(0,px.y)));
    float wr=0.0;
    float cr=0.0;
    if(hit>0.5){
      float zl=Z(uv-vec2(px.x,0)), zr=Z(uv+vec2(px.x,0)), zd=Z(uv-vec2(0,px.y)), zu=Z(uv+vec2(0,px.y));
      float zs=max(z,0.03);
      float curv=(abs(zl+zr-2.0*z)+abs(zd+zu-2.0*z))/zs;
      float jump=max(abs(zl-zr),abs(zd-zu))/zs;
      float occ=smoothstep(0.08*uVK,0.2*uVK,jump);
      // Creases: the smoothed normal turning sharply across two pixels. Only
      // between surface pixels at similar depth, so it never doubles an
      // occlusion edge. Sparser density needs a sharper turn.
      vec3 n0=N(uv);
      float hl=H(uv-vec2(px.x,0)), hr=H(uv+vec2(px.x,0)), hd=H(uv-vec2(0,px.y)), hu=H(uv+vec2(0,px.y));
      float nd=0.0;
      if(hl>0.5 && hr>0.5) nd=max(nd, 1.0-dot(N(uv-vec2(px.x,0)),N(uv+vec2(px.x,0))));
      if(hd>0.5 && hu>0.5) nd=max(nd, 1.0-dot(N(uv-vec2(0,px.y)),N(uv+vec2(0,px.y))));
      float crs=smoothstep(0.10*uVK,0.24*uVK,nd)*(1.0-occ);
      cr=max(occ, crs);
    }
    float e=max(max(clamp(sil,0.0,1.0), cr), wr);
    ink=max(ink, e*(0.8+0.2*pulse*0.5));
    glow+=e*0.2*pulse;
  }
  vec4 P=texture(uP,uv);
  // Location value for edge pixels: a silhouette pixel can be a miss, so take
  // the surface neighbor's value.
  float loc=P.x;
  if(hit<0.5 && P.x==0.0){ vec4 a1=texture(uP,uv+vec2(px.x,0)), a2=texture(uP,uv-vec2(px.x,0)), a3=texture(uP,uv+vec2(0,px.y)), a4=texture(uP,uv-vec2(0,px.y));
    loc=H(uv+vec2(px.x,0))>0.5?a1.x:H(uv-vec2(px.x,0))>0.5?a2.x:H(uv+vec2(0,px.y))>0.5?a3.x:a4.x; }
  // Depth fade for this pixel; a silhouette miss takes its surface neighbor's.
  float df=P.w;
  if(df<=0.0){ df=max(max(texture(uP,uv+vec2(px.x,0)).w,texture(uP,uv-vec2(px.x,0)).w),max(texture(uP,uv+vec2(0,px.y)).w,texture(uP,uv-vec2(0,px.y)).w)); if(df<=0.0) df=1.0; }
  bool combo=(st&5)==5;
  // Edge+Points: the lines step back to a thin guide so the points carry it.
  float eK=df*(combo?0.5:1.0);
  float eInk=ink*eK, eGlow=glow*eK; ink=0.0; glow=0.0;
  // Contours: computed in world space by the march pass (topo lines + shells).
  float cInk=0.0;
  if((st&2)!=0 && hit>0.5){ cInk=P.y*(0.8+uBeat*0.4); }
  // Points: world-anchored nodes from the march pass.
  float pInk=0.0;
  float pz=P.x;
  if((st&4)!=0){
    // Points: world-lattice dots from the march pass (fixed spots on the
    // geometry). Edge+Points keeps only the dots near a line: a ring of
    // normal and hit samples three pixels out has to see a fold or the rim.
    float best=c0.a;
    if(combo && best>0.0){
      vec3 n0=N(uv); float near=0.0;
      for(int k=0;k<8;k++){
        float an=float(k)*0.7853982;
        vec2 o=vec2(cos(an),sin(an))*3.0*px;
        float hk=H(uv+o);
        if(hk<0.5){ near=1.0; break; }
        near=max(near, smoothstep(0.10*uVK,0.24*uVK,1.0-dot(n0,N(uv+o))));
      }
      best*=near;
    }
    best*=1.0+uBeat*0.25;
    pInk=best;
  }
  // Depth fade so far structure recedes.
  float fade=1.0;   // depth falloff is done along the ray in the march pass
  // Color follows the Hue slider: base hue from Hue, shifted along the
  // fractal's orbit trap and depth so structure reads as bands of color.
  // Color by location on the object, offset by the Hue slider.
  vec3 tE=hsv(fract(uVHue + loc*0.6 + uBeat*0.04), 0.82, 1.0);
  // Points take the complementary hue so they read apart from the lines.
  vec3 tP=hsv(fract(uVHue + 0.5 + pz*0.3 + uBeat*0.04), 0.55, 1.0);
  float bw=uBeat*0.35;
  tE=mix(tE,vec3(1.0),bw); tP=mix(tP,vec3(1.0),bw);
  float pg=pInk*0.35*pulse;
  vec3 col=mix((tE*(eInk+eGlow) + tE*(cInk*(1.0+0.15*pulse))), tP*(1.0+pg), clamp(pInk,0.0,1.0))*fade;
  float a=clamp(eInk+eGlow+cInk+pInk+pg,0.0,1.0)*fade;
  // Always blended: in vector-only the frame underneath is black or the
  // video drawn over black, and an opaque write here was wiping the video.
  // Tap target ink from the march pass, in the accent color, over everything.
  float tz=P.z;
  // Colored from the line hue (Hue slider) so it sits with the lines.
  if(tz>0.002){ vec3 tc=mix(hsv(fract(uVHue),0.6,1.0),vec3(1.0),0.15); col+=tc*tz*1.3; a=clamp(a+tz,0.0,1.0); }
  o=vec4(col,a);
}`;


const _MAPSRC = _B3.slice(_B3.indexOf('float map(vec3 p,out float trap){'), _B3.indexOf('vec3 nrm('));
const _BRANCH = {};
{
  const re = /if\(uMode==(\d+)\)\{\n([\s\S]*?)\n  \}/g;
  let m;
  while((m = re.exec(_MAPSRC))) _BRANCH[m[1]] = m[2];
  const el = /\} else \{\n([\s\S]*?)\n  \}\n\}/.exec(_MAPSRC);
  if(el) _BRANCH['5'] = el[1];
}
// Per-mode fill-in for controls a given distance estimator ignores, injected
// before its branch:
//   twist - Morph shears the solid around Y, a shape change every DE responds to
//   split - Cst A mirrors on X through a moving plane. abs() is 1-Lipschitz and the
//           offset is a translation, so the distance bound holds.
//   bend  - Cst B rotates about X by an amount that grows along Z. A rotation is an
//           isometry, so the DE is untouched; it arcs the solid over instead of
//           twisting it about the vertical, which is Morph's axis.
//   warp  - Cst C displaces along a sine lattice, adding surface relief
//
// WHICH MODES NEED WHICH IS READ OFF THE SOURCE, not listed by hand. The lists
// were written from memory of what each estimator does and were wrong in both
// directions: the gyroid reads uMorph as its isosurface threshold and uCC as its
// bounding radius, yet sat in both dead lists, so Morph moved the threshold AND
// twisted space while the strip named only the first. A hand-kept list of "what
// this code does" drifts from the code by construction — asking the code is the
// only version that stays true as scenes are added.
//
// A branch often reads a uniform inside a helper it calls (mode 0's uCB lives in
// bulb, not in the branch), so the text searched is the branch plus the body of
// every helper named in it.
const _HELPERS = {};
{
  const re = /\nfloat (\w+)\(([\s\S]*?)\n\}/g;
  let m;
  while((m = re.exec(_B3))) _HELPERS[m[1]] = m[2];
}
// Controls bound somewhere other than map() — the shading block, say — which a
// search of the estimator cannot see. Mode 42 colors its lattice from uCB in
// render3, so an injected bend there would be a second binding again.
const _BOUND_ELSEWHERE = {42:['uCA','uCB','uCC']};
const _readsU = (mode, name) => {
  const k = String(mode);
  if((_BOUND_ELSEWHERE[mode] || []).indexOf(name) >= 0) return true;
  let src = _BRANCH[k] || '';
  Object.keys(_HELPERS).forEach(h => {
    if(src.indexOf(h + '(') >= 0) src += '\n' + _HELPERS[h];
  });
  return src.indexOf(name) >= 0;
};
const _fillFor = m => {
  let pre = '';
  if(!_readsU(m,'uMorph')) pre += '  p.xz*=rot((uMorph-0.5)*1.9*p.y);\n';
  if(!_readsU(m,'uCA'))    pre += '  p.x=abs(p.x)-(uCA-0.5)*0.95;\n';
  if(!_readsU(m,'uCB'))    pre += '  p.xy*=rot((uCB-0.5)*1.5*p.z);\n';
  if(!_readsU(m,'uCC'))    pre += '  p+=sin(p.zxy*mix(1.0,7.0,uCC))*(uCC-0.28)*0.13;\n';
  return pre;
};
// Text is unioned in at the map level rather than composited afterwards: that
// is what buys real occlusion (a fractal arm in front of a letter hides it) and
// correct normals, since nrm() differences this same function. trap=-1 marks a
// text hit so the shader can give it its own material.
// Measured bounding box of every bounded 3D object at its preset settings
// (64^3 occupancy grid, 2nd-98th percentile): extent x,y,z and center. Each is
// rescaled per axis to the Mandelbulb's 2.06 cube and recentered, so every
// object arrives the same size in all three dimensions and all share one
// framing distance. The distance stays a safe bound: d(q)/max(scale).
// Space-filling scenes (Apollonian, Kleinian, Pseudo-Klein) have no box and
// keep their own framing.
const _NORM = {
  0:[2.06,2.06,2.44,0,0,0], 1:[2.06,2.06,2.06,0,0,0], 2:[2.63,2.44,2.63,-1.03,-0.94,-1.03],
  4:[2.44,2.06,2.06,0,0,0], 5:[2.06,2.06,2.06,0,0,0], 12:[16.88,15.63,16.88,0,0,0],
  14:[2.06,2.06,2.06,0,0,0], 15:[1.69,1.69,1.69,0,0,0], 16:[4.69,4.31,4.69,0.09,0,0.09],
  31:[2.9,2.9,2.9,0,0,0], 32:[2.06,2.06,2.06,0,0,0], 33:[4.69,4.31,4.69,0,0,0],
  34:[6.88,6.88,6.88,0,0,0], 35:[15.63,15.63,15.63,0,0,0], 36:[2.63,2.44,2.44,-0.66,0,0],
  41:[2.06,2.06,2.06,0,0,0], 42:[2.06,2.06,2.06,0,0,0],
};
const _NT = 2.06;
const _normFor = m => {
  const n = _NORM[m]; const f = v => (+v).toFixed(4);
  if(!n) return {def:'', a:'vec3(1.0)', c:'vec3(0.0)', k:'1.0'};
  const a = [n[0]/_NT, n[1]/_NT, n[2]/_NT];
  return {def:'#define NORM3D 1\n', a:'vec3('+a.map(f).join(',')+')', c:'vec3('+[n[3],n[4],n[5]].map(f).join(',')+')', k:f(Math.max(...a))};
};
// Per-scene color stretch: trap*K+B, applied to the estimator's trap before
// anything reads it. Measured (trap at the 10th/50th/90th percentile of the
// surface at the scene's defaults): the scenes listed here used a sliver of
// the palette, so the surface came out in one color at any Hue. K spreads the
// middle 80% of the surface over one full palette cycle (0.385 of trap, at
// pal(trap*2.6)); B keeps the median on the color the scene showed before.
// mode: [K, B]. Kaleido IFS, Kleinian, Juliabulb and Spudsville record a real
// closest approach now but in a thin band; Amazing Surf, Tetra Fold and Quat
// Mandel spread on their own and only take the shift back to their old color.
// Tesseract is left out: its glass is meant to sit on one value. K is kept to
// 12 or less: much steeper, the color turns faster than a pixel can show.
const _TRAPN = {
  2:[10.0,-10.387], 13:[12.0,-3.915], 14:[8.0,-7.028], 35:[5.03,-7.852],
  31:[1.0,0.4776], 32:[1.0,0.1808], 36:[1.0,-0.5372],
  1:[1.736,-0.3207], 15:[4.05,-0.9583], 30:[3.365,-0.2481], 43:[1.713,-0.0952], 45:[1.17,-0.0221]
};
// Wrapped to one palette period (0.769 of trap = 2.0 of pal's argument, a
// whole cycle of every palette shape), so a stretched value never leaves 0..1
// (Repeat clamps there, and below -0.5 reads as the text layer) and the colors
// stay continuous across the wrap.
const _trapFor = m => _TRAPN[m] ? '  trap=mod(trap*' + _TRAPN[m][0].toFixed(4) + '+(' + _TRAPN[m][1].toFixed(4) + '),0.769231);\n' : '';
const _mapFor = m => _normFor(m).def + 'float mapG(vec3 p,out float trap){\n  trap=0.0; gLv=0.0; gLvN=0.0;\n' + _fillFor(m) + (_BRANCH[String(m)] || _BRANCH['0']) + '\n}\n'
  // Repeat space with per-cell variation: each tile hashes its cell id into a
  // turn (any angle about a tilted axis), a size (26-100%, biased small, and
  // off-center in its cell so small ones don't sit in a grid), a mirror fold on a
  // third of the cells, and a small color shift. All are isometries or a
  // uniform scale, so the distance stays valid; the cap at the cell wall stops
  // a step from carrying the ray into a neighbor that is turned differently.
// Invert maps each point through a sphere before the family sees it. With x, y
// measured from the center, |x'-y'| = R^2|x-y|/(|x||y|), so a field value D in
// the inverted space bounds the true distance by D|x|^2/(R^2+D|x|): exact, not
// a fudge, and it stays finite at the center, where the image runs to infinity.
  + 'float map(vec3 p,out float trap){\n  vec3 pq=p; float ks=1.0, bnd=1e9, csh=0.0;\n  if(uRep>0.0){\n    vec3 cid=floor(p/uRep+0.5); vec3 lp=p-cid*uRep;\n    vec3 hr=fract(sin(vec3(dot(cid,vec3(127.1,311.7,74.7)),dot(cid,vec3(269.5,183.3,246.1)),dot(cid,vec3(113.5,271.9,124.6))))*43758.5453);\n    bnd=uRep*0.5-max(abs(lp.x),max(abs(lp.y),abs(lp.z)));\n    pq=lp;\n    pq.xz*=rot(hr.x*6.2831853*uRepV.y); pq.xy*=rot((hr.y-0.5)*1.4*uRepV.y);\n    if(hr.z<0.33*uRepV.y) pq.x=abs(pq.x);\n    ks=mix(clamp(uRepV.x,0.08,1.0),1.0,pow(fract(hr.y*7.13+hr.z),1.3)); pq-=(fract(hr.zxy*vec3(5.3,8.9,3.7))-0.5)*(1.0-ks)*uRep*0.84*uRepV.w; pq/=ks;\n    csh=(hr.z-0.5)*0.5;\n    vec3 hv=fract(hr*vec3(13.7,29.3,7.9)+hr.zxy);\n    vec3 hw=fract(hv*vec3(41.3,17.9,23.1)+hr.yzx);\n    vec3 hx=fract(hw*vec3(11.1,37.7,19.3)+hv.zxy);\n    float vk=uRepV.z;\n    gVM=(hv.x-0.5)*1.1*vk; gVA=(hv.y-0.5)*1.0*vk; gVB=(hv.z-0.5)*1.0*vk; gVC=(hw.x-0.5)*0.8*vk;\n    gVZ=(hw.y-0.5)*0.6*vk; gVS=(hw.z-0.5)*2.4*uSpin*vk; gVP=(hx.x-0.5)*1.2*vk; gVF=mix(1.0,mix(0.55,1.45,hx.y),vk);\n    csh=(hx.z-0.5)*0.7*vk;\n  }\n  float ir=0.0;\n  if(INV_ON){ vec3 iq=pq-uInv.xyz; float ir2=max(dot(iq,iq),1e-8); ir=sqrt(ir2); pq=uInv.xyz+iq*(uInv.w/ir2); }\n  float lod0=gLod; gLod*=' + _normFor(m).k + ';\n  float d=mapG(pq*' + _normFor(m).a + '+' + _normFor(m).c + ',trap)/' + _normFor(m).k + ';\n' + _trapFor(m) + '  if(INV_ON) d=d*ir*ir/(uInv.w+abs(d)*ir);\n  d*=ks;\n  gLod=lod0;\n  gVM=0.0; gVA=0.0; gVB=0.0; gVC=0.0; gVZ=0.0; gVS=0.0; gVP=0.0; gVF=1.0;\n  gDR=d;\n  if(CAVE_ON){ d=uCave-d; gDR=d; }\n  if(uRep>0.0){ d=min(d,max(bnd,0.0)+uRep*0.04); trap=clamp(trap+csh,0.0,1.0); }\n  float dt=sdText3(p);\n  if(dt<d){ trap=-1.0; gDR=dt; return dt; }\n  return d;\n}\n';

const _2D_PATH = m => m<=9 ? ['P_E2A','escape2(uv,uMode-6)']
  : m===10 ? ['P_TUN','tunnel(uv)']
  : m===11 ? ['P_FLW','flow(uv)']
  : (m>=37 && m<=39) ? ['P_E2C','escape2c(uv,'+(m-37)+')', 'P_E2C'+m]
  : (m>=46 && m<=52) ? ['P_MND','mandala(uv)', 'P_MND'+m]
           : ['P_E2B','escape2b(uv,E2B_K)', 'P_E2B'+m];
const _frag2D = m => {
  const [def, call] = _2D_PATH(m);
  // Single call site. A two-copy blend here doubled the inlined escape loop and
  // hung the driver's compile (the reload loop). The endless loop for these
  // scenes zooms the view by uZX and the host crossfades at the wrap.
  // Repeat goes on the screen point before the family sees it (rep2), and its
  // per-copy hue and border on the color after — still one call site.
  return _HEAD + '#define '+def+' 1\n' + (def==='P_E2C' ? '#define E2C_K '+(m-37)+'\n' : '')
    + (def==='P_MND' ? '#define MND_K '+(m-46)+'\n' : '')
    + (def==='P_E2B' ? '#define E2B_K '+(m-17)+'\n' : '') + _B2 + _VID
    + _TAILSRC.replace(_DISPATCH, '  vec3 col='+call.replace('(uv', '((inv2(rep2(uv))-uFocus)*exp2(-uZX.x*uZX.y*uZX.z)')+';\n'
      + '  if(uRep>0.0) col=hueRot(col,gRepH*6.2831853)*gRepB;\n');
};
const FRAG_SYN = _HEAD + _BS + _VID + _tail('synth(uv,uMode-22)');
const FAM_OF = m => m>=90 ? 'can'
  : (m<=5 || (m>=12 && m<=16) || (m>=30 && m<=36) || m===41 || m===42 || m===43 || m===44 || m===45 || m===53) ? ('3d:'+m)
  : (m>=22 && m<30 ? 'syn:'+(m-22) : '2d:'+(_2D_PATH(m)[2] || _2D_PATH(m)[0]));
// Drop every function main() can never reach. Each program carries the whole
// helper library (every family's estimator, every 2D shader), and on Windows the
// D3D11 compiler optimizes all of it at link time whether called or not — on an
// Iris Xe that link of ~86k characters never came back.
const _stripDead = src => {
  try{
    const fns = []; let depth = 0, segStart = 0, i = 0, n = src.length;
    while(i < n){
      const ch = src[i];
      if(ch === '/' && src[i+1] === '/'){ const e = src.indexOf('\n', i); i = e < 0 ? n : e; continue; }
      if(ch === '/' && src[i+1] === '*'){ const e = src.indexOf('*/', i+2); i = e < 0 ? n : e+2; continue; }
      if(ch === '#' && depth === 0){ const e = src.indexOf('\n', i); i = e < 0 ? n : e; segStart = i; continue; }
      if(ch === '{'){
        if(depth === 0){
          const seg = src.slice(segStart, i);
          const mm = /(^|\n)[ \t]*((?:highp|mediump|lowp)\s+)?(\w+)\s+(\w+)\s*\(([^()]*)\)\s*$/.exec(seg);
          if(mm && mm[3] !== 'struct'){
            let d = 1, j = i+1;
            while(j < n && d > 0){ if(src[j]==='{') d++; else if(src[j]==='}') d--; j++; }
            fns.push({name: mm[4], start: segStart + mm.index + mm[1].length, end: j, body: src.slice(i, j)});
            i = j; segStart = j; continue;
          }
        }
        depth++;
      } else if(ch === '}'){ depth--; if(depth === 0) segStart = i+1; }
      else if(ch === ';' && depth === 0) segStart = i+1;
      i++;
    }
    if(!fns.some(f => f.name === 'main')) return src;
    const names = new Set(fns.map(f => f.name));
    const calls = t => { const s = new Set(); t.replace(/\b(\w+)\s*\(/g, (_, w) => { if(names.has(w)) s.add(w); return _; }); return s; };
    let rest = ''; let p = 0;
    fns.forEach(f => { rest += src.slice(p, f.start); p = f.end; }); rest += src.slice(p);
    rest = rest.replace(/\/\/[^\n]*/g, '').replace(/\b\w+\s+\w+\s*\([^()]*\)\s*;/g, '');
    const live = new Set(['main']); const q = ['main', ...calls(rest)];
    q.forEach(x => live.add(x));
    while(q.length){
      const nm = q.pop();
      fns.filter(f => f.name === nm).forEach(f => calls(f.body).forEach(c => { if(!live.has(c)){ live.add(c); q.push(c); } }));
    }
    let out = ''; p = 0;
    fns.forEach(f => { out += src.slice(p, f.start); if(live.has(f.name)) out += src.slice(f.start, f.end); p = f.end; });
    return out + src.slice(p);
  }catch(e){ return src; }
};
// Second video look on or off for every program built from here on (see
// videoLayer). Every builder goes through _slim, so the define is added there.
// The other build flags work the same way: CAMV (Fly, Surface and Inside),
// CAVE (Cave in Inside) and INV (Invert). flagKey() names the combination, so
// the host can tell a program built for another one and rebuild it.
let _vid2 = false;
const _fl = {CAMV:false, CAVE:false, INV:false};
const setVid2 = on => { _vid2 = !!on; };
const getVid2 = () => _vid2;
const setFlag = (k, on) => { if(k in _fl) _fl[k] = !!on; };
const getFlag = k => !!_fl[k];
const flagKey = () => (_vid2 ? 'V2 ' : '') + Object.keys(_fl).filter(k => _fl[k]).join(' ');
// Which flags a built source actually reacts to. Every program carries the
// defines' #ifdef blocks in its head, but a 2D scene never calls the camera,
// cave or (for most families) invert code, so a flag it does not use must not
// make the host rebuild it: toggling a camera view used to recompile the 2D
// scene on screen, flashing "Upgrading shading" for nothing. A flag counts
// when its macro is used past its own two #define lines.
const _FMAC = {CAMV:'FC_ON', CAVE:'CAVE_ON', INV:'INV_ON'};
const flagRel = src => {
  const r = [];
  if(/#ifdef VID2\b/.test(src)) r.push('V2');
  for(const k in _FMAC) if((src.match(new RegExp('\\b' + _FMAC[k] + '\\b', 'g')) || []).length > 2) r.push(k);
  return r;
};
// flagKey() restricted to the flags in rel (a flagRel() result).
const flagKeyIn = rel => !rel ? flagKey()
  : (_vid2 && rel.includes('V2') ? 'V2 ' : '') + Object.keys(_fl).filter(k => _fl[k] && rel.includes(k)).join(' ');
const _defs = () => (_vid2 ? '#define VID2 1\n' : '') + Object.keys(_fl).filter(k => _fl[k]).map(k => '#define ' + k + ' 1\n').join('');
const _slim = src => _stripDead((_defs() ? src.replace(/^(#version[^\n]*\n)/, '$1' + _defs()) : src)
  .replace(/\/\*[\s\S]*?\*\//g, '').replace(/[ \t]*\/\/[^\n]*/g, '').replace(/\n\s*\n+/g, '\n'));
// Safe variant for drivers that reject the optimized program (seen on a Pixel):
// the palette table goes back to direct pal() calls, no derivative normals, no
// const-int mode folding. Same picture, the pre-optimization code shape.
const _unPal = src => {
  const T = [];
  const ml = /\/\/ gP\[\d+\] terms: ([^\n]*)/.exec(src);
  if(ml) ml[1].split(' ').forEach(p => { const j = p.indexOf('='); T[+p.slice(0, j)] = p.slice(j + 1); });
  if(!T.length) return src;
  const a = src.indexOf('vec3 gP['), b = src.indexOf('\n}', src.indexOf('void palPre()')) + 1;
  if(a >= 0 && b > a) src = src.slice(0, a) + src.slice(b + 1);
  return src.replace(/[ \t]*palPre\(\);\n/, '').replace(/gP\[(\d+)\]/g, (_, i) => 'pal(' + T[+i] + ')');
};
const FRAG_FOR = (m, fast, safe) => {
  const f = FAM_OF(m);
  // One program per audio rig, carrying only its own scene's branch of synF
  // (SYN_K) and the mode folded to a constant like the 3D families, so the set
  // can grow without one ever-larger link that a weak GPU has to sit through.
  if(f.slice(0,4) === 'syn:'){
    const src = _HEAD + '#define SYN_K ' + (m - 22) + '\n' + _BS + _VID + _tail('synth(uv,uMode-22)');
    if(safe) return _slim(_unPal(src));
    return _slim(src.replace(/uniform\s+int\s+uMode\s*;/, 'const int uMode = ' + (m|0) + ';'));
  }
  if(f.slice(0,3) === '2d:') return _slim(_frag2D(m));
  // One program per 3D mode, so the mode is a compile-time constant: every
  // uMode branch for other scenes folds away before the driver sees it.
  let src = _HEAD + '#define SURF3D 1\n' + (fast && !safe ? '#define FAST_SHADE 1\n' : '') + _VARY3 + _B3.replace(_MAPSRC, _mapFor(m)) + _VID + _tail('render3(uv)');
  if(safe) return _slim(_unPal(src));
  return _slim(src.replace(/uniform\s+int\s+uMode\s*;/, 'const int uMode = ' + (m|0) + ';'));
};

// Build preview: the SAME distance estimator as the scene (map() for this mode,
// Repeat included), behind a bare march with no lighting, AO, shadows, text or
// video. Normals and shading are done on the CPU from the depth it returns, so
// the driver only ever sees one inlined copy of the estimator: a fraction of
// the full program's compile cost, and it is the actual fractal, not a sketch.
// Output: r = hit, g/b = depth (16 bit), a = orbit trap.
const _LITE_MAIN = `uniform vec4 uLiteCam;
void main(){
  palSetup();
  vec2 uv=(gl_FragCoord.xy*2.0-uRes)/uRes.y;
  float dist=liteDfar()*uLiteCam.x;
  vec3 ro=vec3(0.0,0.0,-dist), cup=vec3(0.0,1.0,0.0);
  ro.yz*=rot(uLiteCam.z); cup.yz*=rot(uLiteCam.z);
  ro.xz*=rot(uLiteCam.y); cup.xz*=rot(uLiteCam.y);
  vec3 f=normalize(-ro), r=normalize(cross(cup,f)), u=cross(f,r);
  vec3 rd=normalize(uv.x*r+uv.y*u+1.7*f);
  float far=dist*2.5, t=0.0, tr=0.0; bool hit=false;
  for(int i=min(0,int(abs(uTime)));i<110;i++){
    float h=map(ro+rd*t,tr);
    if(h<max(0.0009*t,1e-4)){hit=true;break;}
    t+=h*0.85;
    if(t>far) break;
  }
  float d=clamp(t/far,0.0,1.0)*65535.0;
  fragColor=vec4(hit?1.0:0.0, floor(d/256.0)/255.0, mod(floor(d),256.0)/255.0, clamp(tr,0.0,1.0));
}
`;
// The scene's own framing distance, lifted out of render3 so the preview sees
// the object the way the scene will, not a guess.
const _DFAR = (() => { const a = FRAG.indexOf('  float dfar;'), b = FRAG.indexOf('  const float ZRANGE'); return a > 0 && b > a ? FRAG.slice(a, b) : '  float dfar=4.85;\n'; })();
const LITE_FOR = m => {
  if(FAM_OF(m).slice(0,3) !== '3d:') return null;
  const src = _HEAD + '#define SURF3D 1\n' + _VARY3 + _B3.replace(_MAPSRC, _mapFor(m)) + 'float liteDfar(){\n' + _DFAR + '  return dfar*0.82;\n}\n' + _LITE_MAIN;
  return _slim(src.replace(/uniform\s+int\s+uMode\s*;/, 'const int uMode = ' + (m|0) + ';'));
};

function ifsCenter(ang, scale, iter){
  const off = [1.0, 0.92, 1.08];
  const ii = Math.max(7, Math.min(16, Math.round((10.0 + 0.55*5.0) * iter)));
  const ca = Math.cos(ang), sa = Math.sin(ang);
  const de = (px,py,pz) => {
    let x = px + off[0], y = py + off[1], z = pz + off[2], sum = 0;
    for(let i=0;i<ii;i++){
      x = Math.abs(x); y = Math.abs(y); z = Math.abs(z);
      let t;
      if(x < y){ t = x; x = y; y = t; }
      if(x < z){ t = x; x = z; z = t; }
      if(y < z){ t = y; y = z; z = t; }
      const nx = x*ca - z*sa, nz = x*sa + z*ca;
      x = nx; z = nz;
      x = x*scale - off[0]*(scale-1);
      y = y*scale - off[1]*(scale-1);
      z = z*scale - off[2]*(scale-1);
      sum += 1;
      if(x*x+y*y+z*z > 4096) break;
    }
    return Math.sqrt(x*x+y*y+z*z) * Math.pow(scale, -sum);
  };
  const G = 13, R = 2.2, step = (R*2)/(G-1);
  let sx=0, sy=0, sz=0, w=0;
  for(let i=0;i<G;i++) for(let j=0;j<G;j++) for(let k=0;k<G;k++){
    const x = -R + i*step, y = -R + j*step, z = -R + k*step;
    const d = de(x,y,z);
    if(!isFinite(d)) continue;
    const m = Math.exp(-Math.max(0,d)*3.2);
    if(m < 0.002) continue;
    sx += x*m; sy += y*m; sz += z*m; w += m;
  }
  return w > 0.001 ? [sx/w, sy/w, sz/w] : [0,0,0];
}

const XF_NAMES = ['Dissolve','Möbius','Power','Contour','Droste','Quadratic','Wipe','Slice','Zoom'];

const GLYPHS = new Uint8Array([0,0,0,0,0,0,0,0,0,0,0,0,4,0,0,0,0,0,0,4,2,4,4,0,0,0,0,0,0,4,0,0,4,0,0,4,10,17,0,0,0,0,4,4,4,4,0,4,0,16,16,8,4,2,1,1,1,1,2,4,8,16,16,4,4,4,4,4,4,4,8,4,2,2,2,4,8,2,4,8,8,8,4,2,16,8,4,2,4,8,16,1,2,4,8,4,2,1,8,4,4,2,4,4,8,2,4,4,8,4,4,2,12,4,4,4,4,4,12,6,4,4,4,4,4,6,1,17,8,4,2,17,16,1,1,1,1,1,15,0,17,17,10,4,4,4,0,28,8,8,8,9,6,0,31,4,4,4,4,4,0,14,4,4,4,4,14,0,0,4,21,14,21,4,0,17,17,17,17,10,4,0,17,17,10,4,10,17,0,14,17,1,1,17,14,0,17,9,5,5,9,17,0,31,1,1,15,1,1,0,17,17,17,17,17,14,0,31,16,8,4,2,31,0,30,1,14,16,17,14,0,15,17,17,15,1,1,0,14,17,17,17,17,14,0,6,9,6,25,21,9,22,17,17,17,21,27,17,0,17,17,17,31,17,17,0,17,19,21,25,17,17,0,17,27,21,17,17,17,0,14,17,1,29,17,14,0,14,17,17,21,9,22,0,14,17,17,31,17,17,0,15,17,17,15,9,17,0,15,17,17,17,17,15,0,4,30,5,14,20,15,4,31,1,1,15,1,31,0,15,17,15,17,17,15,0,10,10,31,10,31,10,10,14,17,23,21,23,17,14]);
// Map library for one mode with a caller-supplied main (used by the size probe).
const MAPLIB_FOR = (m, main) => FAM_OF(m).slice(0,3) !== '3d:' ? null
  : _slim((_HEAD + '#define SURF3D 1\n' + _VARY3 + _B3.replace(_MAPSRC, _mapFor(m)) + main).replace(/uniform\s+int\s+uMode\s*;/, 'const int uMode = ' + (m|0) + ';'));
// Video effects over a canvas scene: the canvas frame arrives as a texture
// and stands in for the scene color, so every video mode works on them too.
const VIDFX_FRAG = () => _slim(_HEAD + _VID + `uniform sampler2D uCanv;
void main(){
  palSetup();
  vec2 suv=gl_FragCoord.xy/uRes;
  vec2 uv=(gl_FragCoord.xy*2.0-uRes)/uRes.y;
  vec3 col=texture(uCanv,vec2(suv.x,1.0-suv.y)).rgb;
  col=videoLayer(uv,suv,col);
  fragColor=vec4(col,1.0);
}
`);
window.VJE = {_TRAPN,VIDFX_FRAG,setVid2,getVid2,setFlag,getFlag,flagKey,flagRel,flagKeyIn,ifsCenter,VERT,FRAG_FOR,LITE_FOR,VEC_FOR,VEC_POST,MAPLIB_FOR,FAM_OF,POST,PAL_NAMES,XF_NAMES,PRESETS,SLIDER_DEFS,SOURCES,VID_MODES,KEYMAP,GLYPHS};
})();
