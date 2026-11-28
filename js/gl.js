// Small WebGL 1 toolkit used by the renderer: shader programs, textures,
// dynamic triangle meshes and render targets for soft shadows.

export function compile(gl, vertexSource, fragmentSource) {
  const program = gl.createProgram();
  for (const [type, source] of [[gl.VERTEX_SHADER, vertexSource], [gl.FRAGMENT_SHADER, fragmentSource]]) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader));
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program));
  const attributes = {}, uniforms = {};
  const attributeCount = gl.getProgramParameter(program, gl.ACTIVE_ATTRIBUTES);
  for (let i = 0; i < attributeCount; i++) {
    const info = gl.getActiveAttrib(program, i);
    attributes[info.name] = gl.getAttribLocation(program, info.name);
  }
  const uniformCount = gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS);
  for (let i = 0; i < uniformCount; i++) {
    const info = gl.getActiveUniform(program, i);
    uniforms[info.name.replace(/\[0\]$/, '')] = gl.getUniformLocation(program, info.name);
  }
  return { program, attributes, uniforms };
}

export function texture(gl, source, { premultiply = true, format } = {}) {
  const t = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, t);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, premultiply);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  if (source && source.data) {
    const f = format ?? gl.RGBA;
    gl.texImage2D(gl.TEXTURE_2D, 0, f, source.width, source.height, 0, f, gl.UNSIGNED_BYTE, source.data);
  } else if (source) {
    // Photos are drawn much smaller than their native size, so give them a
    // mip chain (WebGL 1 needs power-of-two sizes for that).
    const pot = n => Math.min(4096, 2 ** Math.ceil(Math.log2(Math.max(1, n))));
    const w = source.naturalWidth || source.width, h = source.naturalHeight || source.height;
    let img = source;
    if (w !== pot(w) || h !== pot(h)) {
      img = document.createElement('canvas'); img.width = pot(w); img.height = pot(h);
      const g = img.getContext('2d'); g.imageSmoothingQuality = 'high';
      g.drawImage(source, 0, 0, img.width, img.height);
    }
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  }
  if (!(source && !source.data)) gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
  return t;
}

// A triangle mesh whose positions and shading change every frame.
// Layout per vertex: x, y (CSS px), u, v (texture), shade, sheen.
export class Mesh {
  constructor(gl, vertexCount, indices) {
    this.gl = gl;
    this.stride = 6;
    this.data = new Float32Array(vertexCount * this.stride);
    this.buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
    gl.bufferData(gl.ARRAY_BUFFER, this.data.byteLength, gl.DYNAMIC_DRAW);
    this.indexBuffer = gl.createBuffer();
    this.setIndices(indices);
  }
  setIndices(indices) {
    const gl = this.gl;
    this.count = indices.length;
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.indexBuffer);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW);
  }
  upload() {
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.data);
  }
  bind(shader) {
    const gl = this.gl, a = shader.attributes, bytes = this.stride * 4;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.indexBuffer);
    const use = (name, size, offset) => {
      if (a[name] === undefined || a[name] < 0) return;
      gl.enableVertexAttribArray(a[name]);
      gl.vertexAttribPointer(a[name], size, gl.FLOAT, false, bytes, offset * 4);
    };
    use('aPosition', 2, 0);
    use('aTexel', 2, 2);
    use('aShade', 2, 4);
  }
  draw(shader) {
    this.bind(shader);
    this.gl.drawElements(this.gl.TRIANGLES, this.count, this.gl.UNSIGNED_SHORT, 0);
  }
}

// Builds index data for a (cols x rows) cell grid, skipping cells the
// caller marks as empty so transparent areas cost nothing to draw.
export function gridIndices(cols, rows, keep = () => true) {
  const out = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      if (!keep(c, r)) continue;
      const a = r * (cols + 1) + c, b = a + 1, d = a + cols + 1, e = d + 1;
      out.push(a, b, d, b, e, d);
    }
  }
  return new Uint16Array(out);
}

export class RenderTarget {
  constructor(gl) {
    this.gl = gl;
    this.texture = texture(gl, null);
    this.framebuffer = gl.createFramebuffer();
    this.width = 0; this.height = 0;
  }
  resize(width, height) {
    width = Math.max(1, Math.round(width)); height = Math.max(1, Math.round(height));
    if (width === this.width && height === this.height) return;
    const gl = this.gl;
    this.width = width; this.height = height;
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.framebuffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.texture, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }
}
