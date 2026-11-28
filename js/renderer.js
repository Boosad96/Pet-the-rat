// Draws one frame of the scene with WebGL: the room, soft contact shadows,
// the rat's tail and body meshes, the hand(s) and the optional moonlight.
import { compile, texture, RenderTarget } from './gl.js';

const MESH_VS = `
attribute vec2 aPosition; attribute vec2 aTexel; attribute vec2 aShade;
uniform vec2 uViewport; uniform vec2 uOffset;
varying vec2 vTexel; varying vec2 vShade;
void main(){
  vTexel=aTexel; vShade=aShade;
  vec2 p=(aPosition+uOffset)/uViewport;
  gl_Position=vec4(p.x*2.-1.,1.-p.y*2.,0.,1.);
}`;

// Lit surface: the photo brightened or darkened by the per-vertex shade, with
// the fur detail texture adding a sheen that follows the stroked nap.
const MESH_FS = `
precision mediump float;
uniform sampler2D uImage; uniform sampler2D uDetail; uniform float uUseDetail;
uniform float uSilhouette; uniform float uAlpha;
varying vec2 vTexel; varying vec2 vShade;
void main(){
  vec4 p=texture2D(uImage,vTexel);
  if(uSilhouette>.5){ gl_FragColor=vec4(p.a*uAlpha); return; }
  float strand=(texture2D(uDetail,vTexel).r*2.-1.)*uUseDetail;
  float shade=vShade.x, sheen=vShade.y;
  vec3 c=p.rgb*(1.+shade+strand*sheen*.5)
        +p.a*vec3(1.,.95,.88)*(.05*shade+abs(sheen)*(.01+.03*strand));
  gl_FragColor=vec4(clamp(c,0.,p.a),p.a)*uAlpha;
}`;

const QUAD_VS = `
attribute vec2 aCorner; uniform vec4 uRect; uniform vec2 uViewport; uniform vec4 uSource;
varying vec2 vTexel;
void main(){
  vTexel=uSource.xy+aCorner*uSource.zw;
  vec2 p=(uRect.xy+aCorner*uRect.zw)/uViewport;
  gl_Position=vec4(p.x*2.-1.,1.-p.y*2.,0.,1.);
}`;

const QUAD_FS = `
precision mediump float;
uniform sampler2D uImage; uniform vec4 uTint; uniform float uMode;
varying vec2 vTexel;
void main(){
  vec4 p=texture2D(uImage,vTexel);
  gl_FragColor = uMode<.5 ? p*uTint.a : vec4(uTint.rgb,1.)*p.a*uTint.a;
}`;

// Separable 9 tap Gaussian blur for shadow masks.
const BLUR_FS = `
precision mediump float;
uniform sampler2D uImage; uniform vec2 uStep;
varying vec2 vTexel;
void main(){
  vec4 s=texture2D(uImage,vTexel)*.2270;
  s+=(texture2D(uImage,vTexel+uStep*1.385)+texture2D(uImage,vTexel-uStep*1.385))*.3162;
  s+=(texture2D(uImage,vTexel+uStep*3.231)+texture2D(uImage,vTexel-uStep*3.231))*.0703;
  gl_FragColor=s;
}`;

// Night mode: cool ambient light with two soft window beams falling across
// the cushion from the upper left, computed per pixel.
const MOON_FS = `
precision mediump float;
uniform vec4 uRoom; uniform vec2 uSize;
varying vec2 vTexel;
float band(float x,float a,float b,float soft){return smoothstep(a-soft,a+soft,x)*(1.-smoothstep(b-soft,b+soft,x));}
void main(){
  vec2 px=vTexel*uSize;
  vec2 q=(px-uRoom.xy)/uRoom.zw;
  float soft=.03+.085*q.y;
  float slant=q.x-.64*q.y;
  float beams=(.75*band(slant,-.25,-.08,soft)+band(slant,-.03,.21,soft))*exp(-1.3*q.y);
  float glow=exp(-3.6*q.x*q.x-5.4*q.y*q.y);
  float light=min(1.,.37*glow+.82*beams);
  float spill=.045+.07*(1.-q.y)*(1.-.62*q.x);
  vec3 c=vec3(.2,.28,.41)+light*vec3(.44,.49,.49)+spill;
  gl_FragColor=vec4(c,1.);
}`;

export class Renderer {
  constructor(canvas) {
    const gl = canvas.getContext('webgl', { alpha: false, antialias: true, premultipliedAlpha: true, preserveDrawingBuffer: false, depth: false, stencil: false });
    if (!gl) throw new Error('WebGL unavailable');
    this.gl = gl; this.canvas = canvas;
    this.mesh = compile(gl, MESH_VS, MESH_FS);
    this.quad = compile(gl, QUAD_VS, QUAD_FS);
    this.blur = compile(gl, QUAD_VS, BLUR_FS);
    this.moon = compile(gl, QUAD_VS, MOON_FS);
    this.corners = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.corners);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
    this.targets = [new RenderTarget(gl), new RenderTarget(gl), new RenderTarget(gl), new RenderTarget(gl)];
    this.blank = texture(gl, { width: 1, height: 1, data: new Uint8Array([128, 128, 128, 255]) }, { premultiply: false, format: gl.LUMINANCE });
    gl.enable(gl.BLEND);
  }

  image(source) { return texture(this.gl, source); }
  detail(data) { return texture(this.gl, data, { premultiply: false, format: this.gl.LUMINANCE }); }

  begin(view) {
    const gl = this.gl;
    this.view = view;
    const w = Math.round(view.width * view.dpr), h = Math.round(view.height * view.dpr);
    if (this.canvas.width !== w || this.canvas.height !== h) { this.canvas.width = w; this.canvas.height = h; }
    this.toScreen();
    gl.clearColor(0, 0, 0, 1); gl.clear(gl.COLOR_BUFFER_BIT);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  }

  toScreen() {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
  }

  toTarget(t) {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, t.framebuffer);
    gl.viewport(0, 0, t.width, t.height);
    gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
  }

  drawQuad(shader, tex, rect, { tint = [1, 1, 1, 1], mode = 0, source = [0, 0, 1, 1], step } = {}) {
    const gl = this.gl, u = shader.uniforms, a = shader.attributes.aCorner;
    gl.useProgram(shader.program);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.corners);
    gl.enableVertexAttribArray(a);
    gl.vertexAttribPointer(a, 2, gl.FLOAT, false, 0, 0);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.uniform1i(u.uImage, 0);
    gl.uniform2f(u.uViewport, this.view.width, this.view.height);
    gl.uniform4f(u.uRect, rect[0], rect[1], rect[2], rect[3]);
    gl.uniform4f(u.uSource, source[0], source[1], source[2], source[3]);
    if (u.uTint) gl.uniform4f(u.uTint, tint[0], tint[1], tint[2], tint[3]);
    if (u.uMode) gl.uniform1f(u.uMode, mode);
    if (u.uStep && step) gl.uniform2f(u.uStep, step[0], step[1]);
    if (u.uSize) gl.uniform2f(u.uSize, this.view.width, this.view.height);
    if (u.uRoom) gl.uniform4f(u.uRoom, this.view.roomX, this.view.roomY, this.view.roomW, this.view.roomH);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  drawImage(tex, x, y, w, h) {
    this.drawQuad(this.quad, tex, [x, y, w, h]);
  }

  // Draw meshes (each {mesh, image, detail}) as lit surfaces or as silhouettes.
  drawMeshes(list, { silhouette = false, alpha = 1, offset = [0, 0] } = {}) {
    const gl = this.gl, s = this.mesh, u = s.uniforms;
    gl.useProgram(s.program);
    gl.uniform2f(u.uViewport, this.view.width, this.view.height);
    gl.uniform2f(u.uOffset, offset[0], offset[1]);
    gl.uniform1f(u.uSilhouette, silhouette ? 1 : 0);
    gl.uniform1i(u.uImage, 0); gl.uniform1i(u.uDetail, 1);
    for (const item of list) {
      gl.uniform1f(u.uAlpha, (item.alpha ?? 1) * alpha);
      gl.uniform1f(u.uUseDetail, item.detail ? 1 : 0);
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, item.image);
      gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, item.detail || this.blank);
      item.mesh.draw(s);
    }
  }

  // Soft shadow: silhouettes rendered small, blurred twice, then laid over
  // the frame tinted, once per layer ({alpha, dx, dy}).
  shadow(list, { scale, blur, color, layers }) {
    const v = this.view, gl = this.gl;
    const [a, b] = this.targets;
    const w = v.width * scale, h = v.height * scale;
    a.resize(w, h); b.resize(w, h);
    this.toTarget(a);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    this.drawMeshes(list, { silhouette: true });
    const px = blur * scale;
    this.toTarget(b);
    this.drawQuad(this.blur, a.texture, [0, 0, v.width, v.height], { step: [px / a.width, 0], source: [0, 1, 1, -1] });
    this.toTarget(a);
    this.drawQuad(this.blur, b.texture, [0, 0, v.width, v.height], { step: [0, px / b.height], source: [0, 1, 1, -1] });
    this.toScreen();
    for (const layer of layers) {
      if (layer.alpha <= 0.001) continue;
      this.drawQuad(this.quad, a.texture, [layer.dx, layer.dy, v.width, v.height], { tint: [...color, layer.alpha], mode: 1, source: [0, 1, 1, -1] });
    }
  }

  moonlight() {
    const gl = this.gl, v = this.view;
    gl.blendFunc(gl.DST_COLOR, gl.ZERO);           // multiply
    this.drawQuad(this.moon, this.blank, [0, 0, v.width, v.height]);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_COLOR);  // screen
    this.drawQuad(this.quad, this.blank, [0, 0, v.width, v.height], { tint: [0.024, 0.04, 0.075, 1], mode: 1 });
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  }
}
