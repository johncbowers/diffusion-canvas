// WebGPU renderer: progressive, view-dependent ray tracing of diffusion curves.
import { TRACE_WGSL, BLIT_WGSL } from './shaders.js';

export const MAX_LAYERS = 16;
export const TEX_SIZE = 512;
const UNIFORM_BYTES = 112;
const INTERACT_MS = 160;

export class Renderer {
  constructor(canvas) {
    this.canvas = canvas;
    this.ready = false;
    this.error = null;
    this.maxSamples = 256;
    this.raysPerFrame = 4;
    this.samples = 0;
    this.dprCap = 2;
    this.view = { scale: 1, tx: 0, ty: 0 };
    this.art = [1200, 800];
    this.bg = [1, 1, 1];
    this.paste = [0.925, 0.93, 0.945];
    this.falloff = 1;
    this.scene = null;
    this.sceneDirty = false;
    this.reset = true;
    this.busy = false;
    this.exporting = false;
    this.onStats = null;
    this.onError = null;
    this.stride = 1;
    this.lastInteract = -1e9;
    this.exportAbort = false;
    this.buffers = {};
    this.tick = this.tick.bind(this);
  }

  async init() {
    try {
      if (!navigator.gpu) throw new Error('This browser does not support WebGPU.');
      const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
      if (!adapter) throw new Error('No compatible GPU adapter was found.');
      const device = await adapter.requestDevice({
        requiredLimits: {
          maxStorageBufferBindingSize: adapter.limits.maxStorageBufferBindingSize,
          maxBufferSize: adapter.limits.maxBufferSize,
        },
      });
      this.device = device;
      this.maxBuffer = Math.min(adapter.limits.maxBufferSize, adapter.limits.maxStorageBufferBindingSize);
      device.lost.then((info) => {
        this.ready = false;
        this.error = `The GPU device was lost (${info.message || info.reason}). Reload the page to continue.`;
        this.onError?.(this.error);
      });

      const traceModule = device.createShaderModule({ code: TRACE_WGSL });
      const blitModule = device.createShaderModule({ code: BLIT_WGSL });
      for (const m of [traceModule, blitModule]) {
        const info = await m.getCompilationInfo();
        const errs = info.messages.filter((x) => x.type === 'error');
        if (errs.length) throw new Error('Shader error: ' + errs.map((e) => `${e.lineNum}:${e.linePos} ${e.message}`).join('; '));
      }
      this.ctx = this.canvas.getContext('webgpu');
      this.format = navigator.gpu.getPreferredCanvasFormat();
      this.ctx.configure({ device, format: this.format, alphaMode: 'opaque' });
      this.tracePipe = await device.createComputePipelineAsync({ layout: 'auto', compute: { module: traceModule, entryPoint: 'trace' } });
      this.blitPipe = await device.createRenderPipelineAsync({
        layout: 'auto',
        vertex: { module: blitModule, entryPoint: 'vs' },
        fragment: { module: blitModule, entryPoint: 'fs', targets: [{ format: this.format }] },
        primitive: { topology: 'triangle-list' },
      });
      this.tex = device.createTexture({
        size: [TEX_SIZE, TEX_SIZE, MAX_LAYERS], format: 'rgba8unorm',
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT,
      });
      this.texView = this.tex.createView({ dimension: '2d-array' });
      this.sampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear', addressModeU: 'repeat', addressModeV: 'repeat' });
      this.uniform = device.createBuffer({ size: UNIFORM_BYTES, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
      for (const name of ['segs', 'curves', 'cellStart', 'cellItems']) this.ensure(name, 256);
      this.ready = true;
      this.resize();
      requestAnimationFrame(this.tick);
      return true;
    } catch (e) {
      this.error = e.message || String(e);
      return false;
    }
  }

  ensure(name, bytes) {
    const need = Math.max(256, bytes);
    const cur = this.buffers[name];
    if (cur && cur.size >= need) return cur;
    cur?.destroy();
    let size = 256;
    while (size < need) size *= 2;
    this.buffers[name] = this.device.createBuffer({ size, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    this.bindDirty = true;
    return this.buffers[name];
  }

  resize() {
    if (!this.ready) return;
    const dpr = Math.min(window.devicePixelRatio || 1, this.dprCap);
    const w = Math.max(1, Math.round(this.canvas.clientWidth * dpr));
    const h = Math.max(1, Math.round(this.canvas.clientHeight * dpr));
    if (w === this.canvas.width && h === this.canvas.height && this.accum && dpr === this.dpr) return;
    this.dpr = dpr;
    this.canvas.width = w;
    this.canvas.height = h;
    this.accum?.destroy();
    this.accum = this.device.createBuffer({ size: w * h * 16, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    this.bindDirty = true;
    this.reset = true;
  }

  rebind() {
    this.traceBG = this.makeTraceBG(this.uniform, this.accum);
    this.blitBG = this.device.createBindGroup({
      layout: this.blitPipe.getBindGroupLayout(0),
      entries: [{ binding: 0, resource: { buffer: this.uniform } }, { binding: 1, resource: { buffer: this.accum } }],
    });
    this.bindDirty = false;
  }

  makeTraceBG(uniform, accum) {
    const B = this.buffers;
    return this.device.createBindGroup({
      layout: this.tracePipe.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: uniform } },
        { binding: 1, resource: { buffer: B.segs } },
        { binding: 2, resource: { buffer: B.curves } },
        { binding: 3, resource: { buffer: B.cellStart } },
        { binding: 4, resource: { buffer: B.cellItems } },
        { binding: 5, resource: { buffer: accum } },
        { binding: 6, resource: this.texView },
        { binding: 7, resource: this.sampler },
      ],
    });
  }

  setScene(scene) { this.scene = scene; this.sceneDirty = true; }
  setView(view) { this.view = { ...view }; this.reset = true; }
  // Call while the user is dragging or scrubbing: renders a smooth low-resolution preview.
  interacting() { this.lastInteract = performance.now(); }
  cancelExport() { this.exportAbort = true; }
  setDocParams({ art, bg, falloff }) {
    this.art = art; this.bg = bg; this.falloff = falloff; this.reset = true;
  }
  setMaxSamples(n) { if (n < this.samples) this.reset = true; this.maxSamples = n; }
  setDprCap(c) { this.dprCap = c; this.resize(); }

  uploadLayer(layer, canvas) {
    if (!this.ready || layer >= MAX_LAYERS) return;
    this.device.queue.copyExternalImageToTexture({ source: canvas }, { texture: this.tex, origin: [0, 0, layer] }, [TEX_SIZE, TEX_SIZE]);
    this.reset = true;
  }

  upload() {
    const s = this.scene;
    const q = this.device.queue;
    q.writeBuffer(this.ensure('segs', s.segBuf.byteLength), 0, s.segBuf);
    q.writeBuffer(this.ensure('curves', s.curveBuf.byteLength), 0, s.curveBuf);
    q.writeBuffer(this.ensure('cellStart', s.grid.start.byteLength), 0, s.grid.start);
    q.writeBuffer(this.ensure('cellItems', s.grid.items.byteLength), 0, s.grid.items);
  }

  packUniform({ scale, tx, ty, dpr, width, height, rays, base, stride = 1 }) {
    const ab = new ArrayBuffer(UNIFORM_BYTES);
    const f = new Float32Array(ab);
    const u = new Uint32Array(ab);
    const s = this.scene;
    f[0] = scale; f[1] = tx; f[2] = ty; f[3] = dpr;
    f[4] = this.art[0]; f[5] = this.art[1]; f[6] = this.falloff; u[7] = s ? s.maxHits : 1;
    u[8] = width; u[9] = height; u[10] = s ? s.grid.gw : 1; u[11] = s ? s.grid.gh : 1;
    u[12] = rays; u[13] = base; u[14] = s ? s.segCount : 0; u[15] = stride;
    f.set([...this.bg, 1], 16);
    f.set([...this.paste, 1], 20);
    f.set(s ? s.grid.rect : [0, 0, this.art[0], this.art[1]], 24);
    return ab;
  }

  visibleArtPixels() {
    const v = this.view, d = this.dpr;
    const x0 = Math.max(0, v.tx * d), y0 = Math.max(0, v.ty * d);
    const x1 = Math.min(this.canvas.width, (v.tx + this.art[0] * v.scale) * d);
    const y1 = Math.min(this.canvas.height, (v.ty + this.art[1] * v.scale) * d);
    return Math.max(0, x1 - x0) * Math.max(0, y1 - y0);
  }

  tick() {
    requestAnimationFrame(this.tick);
    if (!this.ready || this.busy || this.exporting) return;
    const dpr = Math.min(window.devicePixelRatio || 1, this.dprCap);
    if (Math.round(this.canvas.clientWidth * dpr) !== this.canvas.width ||
        Math.round(this.canvas.clientHeight * dpr) !== this.canvas.height || dpr !== this.dpr) this.resize();
    if (this.sceneDirty && this.scene) { this.upload(); this.sceneDirty = false; this.reset = true; }
    if (this.bindDirty) this.rebind();

    const stride = performance.now() - this.lastInteract < INTERACT_MS ? (this.dpr >= 1.5 ? 3 : 2) : 1;
    if (stride !== this.stride) { this.stride = stride; this.reset = true; }

    let clear = false;
    if (this.reset) { clear = true; this.samples = 0; this.reset = false; }
    const segs = this.scene ? this.scene.segCount : 0;
    const trace = segs > 0 && this.samples < this.maxSamples;
    if (!trace && !clear) return;

    const rays = trace ? Math.min(this.raysPerFrame, this.maxSamples - this.samples) : 0;
    const v = this.view;
    this.device.queue.writeBuffer(this.uniform, 0, this.packUniform({
      scale: v.scale, tx: v.tx, ty: v.ty, dpr: this.dpr,
      width: this.canvas.width, height: this.canvas.height, rays, base: this.samples, stride,
    }));
    const enc = this.device.createCommandEncoder();
    if (clear) enc.clearBuffer(this.accum);
    if (trace) {
      const pass = enc.beginComputePass();
      pass.setPipeline(this.tracePipe);
      pass.setBindGroup(0, this.traceBG);
      pass.dispatchWorkgroups(Math.ceil(this.canvas.width / stride / 8), Math.ceil(this.canvas.height / stride / 8));
      pass.end();
    }
    const rp = enc.beginRenderPass({
      colorAttachments: [{ view: this.ctx.getCurrentTexture().createView(), loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 1] }],
    });
    rp.setPipeline(this.blitPipe);
    rp.setBindGroup(0, this.blitBG);
    rp.draw(3);
    rp.end();
    this.device.queue.submit([enc.finish()]);
    if (trace) this.samples += rays;

    this.busy = true;
    const t0 = performance.now();
    this.device.queue.onSubmittedWorkDone().then(() => {
      this.busy = false;
      const dt = performance.now() - t0;
      if (trace) {
        if (dt < 9 && rays === this.raysPerFrame) this.raysPerFrame = Math.min(64, this.raysPerFrame * 2);
        else if (dt > 24) this.raysPerFrame = Math.max(1, this.raysPerFrame >> 1);
        this.raysPerSec = (this.visibleArtPixels() / (stride * stride) * rays) / (dt / 1000);
      }
      this.onStats?.({ samples: this.samples, max: this.maxSamples, raysPerSec: this.raysPerSec || 0, preview: stride > 1, done: stride === 1 && (this.samples >= this.maxSamples || segs === 0) });
    });
  }

  // Offline render of the whole artboard for export. Returns ImageData.
  async renderImage({ scale, samples, onProgress }) {
    const width = Math.round(this.art[0] * scale), height = Math.round(this.art[1] * scale);
    if (width * height * 16 > this.maxBuffer) throw new Error('That export size is too large for this GPU. Try a smaller scale.');
    this.exporting = true;
    this.exportAbort = false;
    while (this.busy) await new Promise((r) => setTimeout(r, 5));
    const dev = this.device;
    const accum = dev.createBuffer({ size: width * height * 16, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST });
    const uni = dev.createBuffer({ size: UNIFORM_BYTES, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    const staging = dev.createBuffer({ size: width * height * 16, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    try {
      if (this.sceneDirty && this.scene) { this.upload(); this.sceneDirty = false; }
      const bg = this.makeTraceBG(uni, accum);
      const segs = this.scene ? this.scene.segCount : 0;
      const per = 8;
      let enc = dev.createCommandEncoder();
      enc.clearBuffer(accum);
      dev.queue.submit([enc.finish()]);
      for (let base = 0; segs > 0 && base < samples; base += per) {
        if (this.exportAbort) throw new Error('cancelled');
        const rays = Math.min(per, samples - base);
        dev.queue.writeBuffer(uni, 0, this.packUniform({ scale, tx: 0, ty: 0, dpr: 1, width, height, rays, base }));
        enc = dev.createCommandEncoder();
        const pass = enc.beginComputePass();
        pass.setPipeline(this.tracePipe);
        pass.setBindGroup(0, bg);
        pass.dispatchWorkgroups(Math.ceil(width / 8), Math.ceil(height / 8));
        pass.end();
        dev.queue.submit([enc.finish()]);
        if ((base / per) % 4 === 3) { await dev.queue.onSubmittedWorkDone(); onProgress?.(Math.min(1, (base + rays) / samples)); }
      }
      await dev.queue.onSubmittedWorkDone();
      if (this.exportAbort) throw new Error('cancelled');
      enc = dev.createCommandEncoder();
      enc.copyBufferToBuffer(accum, 0, staging, 0, width * height * 16);
      dev.queue.submit([enc.finish()]);
      await staging.mapAsync(GPUMapMode.READ);
      const a = new Float32Array(staging.getMappedRange());
      const img = new ImageData(width, height);
      const px = img.data;
      const bgc = this.bg.map((c) => Math.round(c * 255));
      for (let i = 0, n = width * height; i < n; i++) {
        const w = a[i * 4 + 3];
        const o = i * 4;
        if (w > 0) {
          px[o] = Math.min(255, Math.max(0, Math.round((a[i * 4] / w) * 255)));
          px[o + 1] = Math.min(255, Math.max(0, Math.round((a[i * 4 + 1] / w) * 255)));
          px[o + 2] = Math.min(255, Math.max(0, Math.round((a[i * 4 + 2] / w) * 255)));
        } else { px[o] = bgc[0]; px[o + 1] = bgc[1]; px[o + 2] = bgc[2]; }
        px[o + 3] = 255;
      }
      staging.unmap();
      onProgress?.(1);
      return img;
    } finally {
      accum.destroy(); uni.destroy(); staging.destroy();
      this.exporting = false;
      this.reset = true;
    }
  }
}
