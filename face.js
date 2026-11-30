// Cursor-driven 3D view of the profile photo.
//
// The photo is drawn onto a WebGL mesh whose vertices are pushed forward or
// back using a depth map (static/profile-depth.png, white = near). Moving the
// cursor over the photo orbits the camera around the face, so the bottom-left
// corner shows the face as seen from the bottom-left, and so on.
//
// If WebGL is unavailable, or the visitor prefers reduced motion, the plain
// <img> underneath is left as it is.
(function () {
  "use strict";

  var MAX_YAW = 0.26; // radians of camera orbit at the left/right edges
  var MAX_PITCH = 0.2; // radians at the top/bottom edges
  var RELIEF = 0.8; // depth of the scene, in half-widths of the photo
  var PIVOT = 0.6; // depth value that stays still (roughly the face)
  var ZOOM = 1.1; // slight crop, keeps the framing close to the plain photo
  var FAR = 0.34; // depth values below this are pulled in, so the backdrop drifts less
  var GRID = 200; // mesh resolution
  // The mesh reaches past the photo on every side and the texture mirrors
  // there, so orbiting never uncovers an empty edge.
  var OVERSCAN = 0.3;

  var VERT =
    "attribute vec2 aUv; attribute float aDepth;" +
    "uniform vec2 uRot; varying vec2 vUv;" +
    "void main(){" +
    "  vUv = aUv;" +
    "  vec3 p = vec3((aUv * 2.0 - 1.0) * vec2(1.0, -1.0), (aDepth - " + PIVOT.toFixed(3) + ") * " + RELIEF.toFixed(3) + ");" +
    "  float cy = cos(uRot.x), sy = sin(uRot.x);" +
    "  p = vec3(p.x * cy + p.z * sy, p.y, -p.x * sy + p.z * cy);" +
    "  float cx = cos(uRot.y), sx = sin(uRot.y);" +
    "  p = vec3(p.x, p.y * cx + p.z * sx, -p.y * sx + p.z * cx);" +
    "  float w = 1.0 - p.z * 0.22;" +
    "  gl_Position = vec4(p.xy * " + ZOOM.toFixed(3) + ", -p.z * 0.5 * w, w);" +
    "}";
  var FRAG =
    "precision mediump float; uniform sampler2D uTex; varying vec2 vUv;" +
    "void main(){ gl_FragColor = texture2D(uTex, vUv); }";

  function loadImage(src) {
    return new Promise(function (resolve, reject) {
      var img = new Image();
      img.onload = function () { resolve(img); };
      img.onerror = reject;
      img.src = src;
    });
  }

  function init(frame) {
    var reduce = window.matchMedia("(prefers-reduced-motion: reduce)");
    if (reduce.matches) return;

    var canvas = document.createElement("canvas");
    canvas.className = "profile-canvas";
    canvas.setAttribute("aria-hidden", "true");
    var gl = canvas.getContext("webgl", { antialias: true, alpha: false });
    if (!gl) return;

    Promise.all([
      loadImage(frame.getAttribute("data-photo")),
      loadImage(frame.getAttribute("data-depth")),
    ]).then(function (imgs) {
      start(frame, canvas, gl, imgs[0], imgs[1]);
    }).catch(function () {});
  }

  function start(frame, canvas, gl, photo, depthImg) {
    // Read the depth map into an array, one value per mesh vertex.
    var n = GRID + 1;
    var scratch = document.createElement("canvas");
    var D = 256;
    scratch.width = scratch.height = D;
    var ctx = scratch.getContext("2d");
    ctx.drawImage(depthImg, 0, 0, D, D);
    var px = ctx.getImageData(0, 0, D, D).data;

    var verts = new Float32Array(n * n * 3);
    for (var y = 0, i = 0; y < n; y++) {
      for (var x = 0; x < n; x++, i++) {
        var u = (x / GRID) * (1 + 2 * OVERSCAN) - OVERSCAN;
        var v = (y / GRID) * (1 + 2 * OVERSCAN) - OVERSCAN;
        // Outside the photo, reuse the depth at the nearest edge.
        var sx = Math.round(Math.max(0, Math.min(1, u)) * (D - 1));
        var sy = Math.round(Math.max(0, Math.min(1, v)) * (D - 1));
        verts[i * 3] = u;
        verts[i * 3 + 1] = v;
        var dv = px[(sy * D + sx) * 4] / 255;
        verts[i * 3 + 2] = dv < FAR ? FAR - (FAR - dv) * 0.25 : dv;
      }
    }
    var idx = new Uint16Array(GRID * GRID * 6);
    for (var gy = 0, k = 0; gy < GRID; gy++) {
      for (var gx = 0; gx < GRID; gx++) {
        var a = gy * n + gx, b = a + 1, c = a + n, d = c + 1;
        idx[k++] = a; idx[k++] = c; idx[k++] = b;
        idx[k++] = b; idx[k++] = c; idx[k++] = d;
      }
    }

    function shader(type, src) {
      var s = gl.createShader(type);
      gl.shaderSource(s, src);
      gl.compileShader(s);
      return s;
    }
    var prog = gl.createProgram();
    gl.attachShader(prog, shader(gl.VERTEX_SHADER, VERT));
    gl.attachShader(prog, shader(gl.FRAGMENT_SHADER, FRAG));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return;
    gl.useProgram(prog);

    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, verts, gl.STATIC_DRAW);
    var aUv = gl.getAttribLocation(prog, "aUv");
    var aDepth = gl.getAttribLocation(prog, "aDepth");
    gl.enableVertexAttribArray(aUv);
    gl.vertexAttribPointer(aUv, 2, gl.FLOAT, false, 12, 0);
    gl.enableVertexAttribArray(aDepth);
    gl.vertexAttribPointer(aDepth, 1, gl.FLOAT, false, 12, 8);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, idx, gl.STATIC_DRAW);

    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, photo);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    // Mirroring and mipmaps need a power-of-two image in WebGL 1 (the shipped
    // photo is 1024px); anything else falls back to stretching the edge.
    var pot = function (v) { return (v & (v - 1)) === 0; };
    var ok = pot(photo.width) && pot(photo.height);
    var wrap = ok ? gl.MIRRORED_REPEAT : gl.CLAMP_TO_EDGE;
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrap);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrap);
    if (ok) gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, ok ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR);
    gl.enable(gl.DEPTH_TEST);
    var uRot = gl.getUniformLocation(prog, "uRot");

    function resize() {
      var size = Math.round(frame.clientWidth * Math.min(window.devicePixelRatio || 1, 2));
      if (size && canvas.width !== size) {
        canvas.width = canvas.height = size;
        gl.viewport(0, 0, size, size);
      }
    }

    // Current and target camera position, each axis in -1..1, eased with a
    // lightly damped spring so the head settles instead of snapping.
    var cur = { x: 0, y: 0 }, vel = { x: 0, y: 0 }, target = { x: 0, y: 0 };
    var raf = 0, last = 0;

    function draw() {
      resize();
      // Cursor on the left puts the camera on the left, which shows the near
      // parts of the face shifted right; the same for up and down.
      gl.uniform2f(uRot, -cur.x * MAX_YAW, cur.y * MAX_PITCH);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.drawElements(gl.TRIANGLES, idx.length, gl.UNSIGNED_SHORT, 0);
    }

    function tick(now) {
      var dt = Math.min((now - last) / 1000, 0.05);
      last = now;
      var moving = false;
      ["x", "y"].forEach(function (ax) {
        var accel = (target[ax] - cur[ax]) * 90 - vel[ax] * 15;
        vel[ax] += accel * dt;
        cur[ax] += vel[ax] * dt;
        if (Math.abs(target[ax] - cur[ax]) > 0.0005 || Math.abs(vel[ax]) > 0.0005) moving = true;
      });
      draw();
      raf = moving ? requestAnimationFrame(tick) : 0;
    }

    function wake() {
      if (!raf) {
        last = performance.now();
        raf = requestAnimationFrame(tick);
      }
    }

    function aim(e) {
      var r = frame.getBoundingClientRect();
      var clamp = function (v) { return Math.max(-1, Math.min(1, v)); };
      target.x = clamp(((e.clientX - r.left) / r.width) * 2 - 1);
      target.y = clamp(((e.clientY - r.top) / r.height) * 2 - 1);
      wake();
    }
    function rest() {
      target.x = target.y = 0;
      wake();
    }

    frame.addEventListener("pointermove", aim);
    frame.addEventListener("pointerdown", aim);
    frame.addEventListener("pointerleave", rest);
    frame.addEventListener("pointercancel", rest);
    window.addEventListener("resize", draw);
    canvas.addEventListener("webglcontextlost", function () {
      canvas.classList.remove("is-ready");
    });

    frame.appendChild(canvas);
    draw();
    canvas.classList.add("is-ready");
  }

  document.addEventListener("DOMContentLoaded", function () {
    var frames = document.querySelectorAll(".profile-frame");
    for (var i = 0; i < frames.length; i++) init(frames[i]);
  });
})();
