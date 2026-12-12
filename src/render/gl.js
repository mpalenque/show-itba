// Ayudas mínimas de WebGL2 para el render: programas, destinos (FBO) y texturas.
//
// Nada de esto guarda estado global: todo recibe el `gl`. Si el contexto se pierde, los objetos
// viejos quedan inválidos y Render vuelve a crear todo con estas mismas funciones.

// Compila y enlaza varios programas a la vez. Primero manda a compilar TODOS los shaders y recién
// después pregunta el estado: con KHR_parallel_shader_compile el driver compila en paralelo y
// mientras tanto no se traba la página (se espera de a un cuadro).
//
//   const progs = await compilarProgramas(gl, { fuego: { vs, fs }, ... });
//   progs.fuego → { p, u } | { error: 'texto' }
export async function compilarProgramas(gl, fuentes) {
  const ext = gl.getExtension('KHR_parallel_shader_compile');
  const pendientes = [];
  for (const [nombre, { vs, fs }] of Object.entries(fuentes)) {
    const p = gl.createProgram();
    const sv = shader(gl, gl.VERTEX_SHADER, vs);
    const sf = shader(gl, gl.FRAGMENT_SHADER, fs);
    gl.attachShader(p, sv);
    gl.attachShader(p, sf);
    gl.linkProgram(p);
    pendientes.push({ nombre, p, sv, sf, fs });
  }
  if (ext) {
    // Espera (sin bloquear) a que el driver termine. Tope 20 s por si algo raro pasa.
    const t0 = performance.now();
    while (performance.now() - t0 < 20000) {
      if (gl.isContextLost()) break;
      if (pendientes.every(x => gl.getProgramParameter(x.p, ext.COMPLETION_STATUS_KHR))) break;
      await new Promise(r => setTimeout(r, 16));
    }
  }
  const salida = {};
  for (const { nombre, p, sv, sf, fs } of pendientes) {
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
      const log = gl.getShaderInfoLog(sf) || gl.getShaderInfoLog(sv) || gl.getProgramInfoLog(p) || 'sin detalle';
      salida[nombre] = { error: `${nombre}: ${resumirLog(log, fs)}` };
      gl.deleteProgram(p);
    } else {
      salida[nombre] = { p, u: uniformes(gl, p) };
    }
    gl.deleteShader(sv);
    gl.deleteShader(sf);
  }
  return salida;
}

function shader(gl, tipo, fuente) {
  const s = gl.createShader(tipo);
  gl.shaderSource(s, fuente);
  gl.compileShader(s);
  return s;
}

// El log de error con la línea del shader al lado (para entender el error sin abrir nada).
function resumirLog(log, fuente) {
  const m = /ERROR: \d+:(\d+)/.exec(log);
  if (!m) return log.trim().slice(0, 400);
  const linea = fuente.split('\n')[Number(m[1]) - 1] ?? '';
  return `${log.trim().split('\n')[0].slice(0, 300)}  ← «${linea.trim().slice(0, 120)}»`;
}

// Mapa nombre → location de todos los uniformes activos. Los arrays quedan con su nombre sin [0]
// (se cargan enteros con uniform4fv etc.).
function uniformes(gl, p) {
  const u = {};
  const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
  for (let i = 0; i < n; i++) {
    const info = gl.getActiveUniform(p, i);
    if (!info) continue;
    u[info.name.replace(/\[0\]$/, '')] = gl.getUniformLocation(p, info.name);
  }
  return u;
}

// Destino de dibujo: textura RGBA8 + framebuffer. null si el driver no lo acepta (tamaño absurdo,
// memoria): quien llama lo trata como capa negra.
export function crearDestino(gl, ancho, alto) {
  const w = Math.max(1, Math.round(ancho)), h = Math.max(1, Math.round(alto));
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, w, h);
  parametros(gl, gl.LINEAR, gl.LINEAR);
  const fb = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
  const ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
  if (ok) {
    // Arranca en negro: si algo lee fuera de la zona dibujada (tijera) ve negro, no basura.
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
  }
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  if (!ok) { gl.deleteFramebuffer(fb); gl.deleteTexture(tex); return null; }
  return { tex, fb, w, h };
}

export function borrarDestino(gl, d) {
  if (!d) return;
  gl.deleteFramebuffer(d.fb);
  gl.deleteTexture(d.tex);
}

export function parametros(gl, min, mag, envolver = gl.CLAMP_TO_EDGE) {
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, min);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, mag);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, envolver);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, envolver);
}

// Textura 1×1 de un color (la "capa negra" y el relleno de las unidades que no se usan).
export function texturaColor(gl, r, g, b, a = 255) {
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([r, g, b, a]));
  parametros(gl, gl.NEAREST, gl.NEAREST);
  return tex;
}

// Sube una imagen (ImageBitmap) con mipmaps: las fotos grandes achicadas a pantalla no titilan.
// Sin FLIP_Y: las texturas de medios quedan con la fila 0 arriba y el shader lo compensa (FLIP_Y con
// video o ImageBitmap es lento o se ignora según la plataforma).
export function subirImagen(gl, tex, fuente) {
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, fuente);
  gl.generateMipmap(gl.TEXTURE_2D);
  parametros(gl, gl.LINEAR_MIPMAP_LINEAR, gl.LINEAR);
}

// Sube el cuadro actual de un video. Si el tamaño no cambió usa texSubImage2D (no realoca).
// Devuelve el tamaño subido o null si el video todavía no tiene imagen.
export function subirVideo(gl, tex, video, previo) {
  const w = video.videoWidth | 0, h = video.videoHeight | 0;
  if (!w || !h || video.readyState < 2) return null;
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
  if (previo && previo.w === w && previo.h === h) {
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, video);
  } else {
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, video);
    parametros(gl, gl.LINEAR, gl.LINEAR);
  }
  return { w, h };
}
