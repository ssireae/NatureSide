import { useEffect, useRef, useState } from 'react';

const VERT_SRC = `
  attribute vec2 a_pos;
  void main() {
    gl_Position = vec4(a_pos, 0.0, 1.0);
  }
`;

// Domain-warped Lusion-style fluid plasma shader over pitch obsidian
const FRAG_SRC = `
  precision mediump float;
  uniform vec2 u_res;
  uniform float u_time;
  uniform float u_energy;
  uniform vec2 u_mouse;
  uniform vec3 u_col1;
  uniform vec3 u_col2;
  uniform vec3 u_col3;

  vec2 hash2(vec2 p) {
    p = vec2(dot(p, vec2(127.1, 311.7)), dot(p, vec2(269.5, 183.3)));
    return -1.0 + 2.0 * fract(sin(p) * 43758.5453123);
  }

  float noise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(
      mix(dot(hash2(i + vec2(0.0, 0.0)), f - vec2(0.0, 0.0)),
          dot(hash2(i + vec2(1.0, 0.0)), f - vec2(1.0, 0.0)), u.x),
      mix(dot(hash2(i + vec2(0.0, 1.0)), f - vec2(0.0, 1.0)),
          dot(hash2(i + vec2(1.0, 1.0)), f - vec2(1.0, 1.0)), u.x),
      u.y
    );
  }

  float fbm(vec2 p) {
    float v = 0.0;
    float a = 0.5;
    mat2 rot = mat2(0.8, 0.6, -0.6, 0.8);
    for (int i = 0; i < 4; i++) {
      v += a * noise(p);
      p = rot * p * 2.02;
      a *= 0.5;
    }
    return v;
  }

  void main() {
    vec2 uv = gl_FragCoord.xy / u_res.xy;
    float aspect = u_res.x / max(u_res.y, 1.0);
    vec2 p = (uv - 0.5) * vec2(aspect, 1.0);

    vec2 pointerOffset = (u_mouse - 0.5) * vec2(aspect, 1.0);
    float ptrDist = length(p - pointerOffset);
    vec2 ripple = normalize(p - pointerOffset + 0.0001) * exp(-ptrDist * 2.6) * 0.14;

    float t = u_time * (0.14 + u_energy * 0.1);
    vec2 q = vec2(fbm(p * 1.35 + t * 0.35), fbm(p * 1.35 - t * 0.28 + 3.1));
    vec2 r = vec2(fbm(p * 1.4 + 2.2 * q + ripple + t * 0.22), fbm(p * 1.4 + 1.9 * q - t * 0.18 + 5.7));
    float f = clamp(fbm(p * 1.2 + 1.8 * r) * 0.5 + 0.5, 0.0, 1.0);

    vec3 base = vec3(0.015, 0.016, 0.028);
    vec3 col = mix(base, u_col1, smoothstep(0.18, 0.68, f) * (0.55 + u_energy * 0.25));
    col = mix(col, u_col2, smoothstep(0.42, 0.88, length(q)) * (0.45 + u_energy * 0.22));
    col += u_col3 * pow(clamp(1.0 - ptrDist * 1.15, 0.0, 1.0), 2.2) * 0.24;

    // Subtle organic vignette & contrast floor for crisp 4.5:1 foreground text
    float vig = 1.0 - smoothstep(0.35, 1.25, length(p * vec2(0.8, 1.0)));
    col *= mix(0.45, 0.92, vig);

    gl_FragColor = vec4(col, 1.0);
  }
`;

// Derive cohesive Lusion x Apple palette from track seed
function paletteForSeed(seed = '') {
  let hash = 0;
  for (let i = 0; i < seed.length; i++) {
    hash = ((hash << 5) - hash + seed.charCodeAt(i)) | 0;
  }
  const palettes = [
    // Lusion Electric Cobalt + Violet + Emerald
    [[0.08, 0.28, 0.72], [0.42, 0.16, 0.78], [0.13, 0.77, 0.37]],
    // Deep Crimson + Tangerine + Indigo
    [[0.62, 0.12, 0.28], [0.22, 0.14, 0.58], [0.95, 0.38, 0.22]],
    // Cyan Glacier + Midnight Navy + Mint
    [[0.05, 0.42, 0.68], [0.12, 0.15, 0.45], [0.20, 0.83, 0.60]],
    // Emerald Aurora + Deep Sapphire + Violet
    [[0.06, 0.48, 0.32], [0.16, 0.22, 0.65], [0.55, 0.32, 0.92]],
  ];
  return palettes[Math.abs(hash) % palettes.length];
}

export default function AmbientFluidCanvas({ isPlaying = false, seed = '' }) {
  const canvasRef = useRef(null);
  const stateRef = useRef({
    isPlaying,
    targetPalette: paletteForSeed(seed),
    mouseX: 0.5,
    mouseY: 0.5,
    curMouseX: 0.5,
    curMouseY: 0.5,
  });
  const [webglFailed, setWebglFailed] = useState(false);

  useEffect(() => {
    stateRef.current.isPlaying = isPlaying;
    stateRef.current.targetPalette = paletteForSeed(seed);
  }, [isPlaying, seed]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const prefersReduced =
      typeof window !== 'undefined' &&
      window.matchMedia &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    const gl = canvas.getContext('webgl', {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      powerPreference: 'low-power',
    });

    if (!gl) {
      setWebglFailed(true);
      return;
    }

    const compile = (type, src) => {
      const sh = gl.createShader(type);
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
        gl.deleteShader(sh);
        return null;
      }
      return sh;
    };

    const vs = compile(gl.VERTEX_SHADER, VERT_SRC);
    const fs = compile(gl.FRAGMENT_SHADER, FRAG_SRC);
    if (!vs || !fs) {
      setWebglFailed(true);
      return;
    }

    const prog = gl.createProgram();
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      setWebglFailed(true);
      return;
    }

    gl.useProgram(prog);

    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);

    const posLoc = gl.getAttribLocation(prog, 'a_pos');
    gl.enableVertexAttribArray(posLoc);
    gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, 0, 0);

    const uRes = gl.getUniformLocation(prog, 'u_res');
    const uTime = gl.getUniformLocation(prog, 'u_time');
    const uEnergy = gl.getUniformLocation(prog, 'u_energy');
    const uMouse = gl.getUniformLocation(prog, 'u_mouse');
    const uCol1 = gl.getUniformLocation(prog, 'u_col1');
    const uCol2 = gl.getUniformLocation(prog, 'u_col2');
    const uCol3 = gl.getUniformLocation(prog, 'u_col3');

    // Render at reduced resolution scale (0.55x) so gradient blurs stay crisp at minimal GPU load
    const resize = () => {
      const scale = Math.min(window.devicePixelRatio || 1, 1.5) * 0.55;
      const w = Math.max(160, Math.floor(window.innerWidth * scale));
      const h = Math.max(160, Math.floor(window.innerHeight * scale));
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
        gl.viewport(0, 0, w, h);
      }
    };
    resize();

    const onPointerMove = (e) => {
      if (prefersReduced) return;
      stateRef.current.mouseX = e.clientX / Math.max(window.innerWidth, 1);
      stateRef.current.mouseY = 1.0 - e.clientY / Math.max(window.innerHeight, 1);
    };

    window.addEventListener('resize', resize, { passive: true });
    window.addEventListener('pointermove', onPointerMove, { passive: true });

    let rafId = null;
    let currentEnergy = stateRef.current.isPlaying ? 1.0 : 0.2;
    const curCols = stateRef.current.targetPalette.map((c) => [...c]);
    const start = performance.now();

    const drawFrame = (now) => {
      const st = stateRef.current;
      const targetEnergy = st.isPlaying ? 1.0 : 0.22;
      currentEnergy += (targetEnergy - currentEnergy) * 0.04;

      st.curMouseX += (st.mouseX - st.curMouseX) * 0.06;
      st.curMouseY += (st.mouseY - st.curMouseY) * 0.06;

      for (let i = 0; i < 3; i++) {
        for (let ch = 0; ch < 3; ch++) {
          curCols[i][ch] += (st.targetPalette[i][ch] - curCols[i][ch]) * 0.03;
        }
      }

      gl.uniform2f(uRes, canvas.width, canvas.height);
      gl.uniform1f(uTime, (now - start) / 1000);
      gl.uniform1f(uEnergy, currentEnergy);
      gl.uniform2f(uMouse, st.curMouseX, st.curMouseY);
      gl.uniform3fv(uCol1, curCols[0]);
      gl.uniform3fv(uCol2, curCols[1]);
      gl.uniform3fv(uCol3, curCols[2]);

      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    };

    const tick = (now) => {
      drawFrame(now);
      if (!prefersReduced && !document.hidden) {
        rafId = requestAnimationFrame(tick);
      } else {
        rafId = null;
      }
    };

    const onVisibility = () => {
      if (document.hidden && rafId) {
        cancelAnimationFrame(rafId);
        rafId = null;
      } else if (!document.hidden && !prefersReduced && !rafId) {
        rafId = requestAnimationFrame(tick);
      }
    };
    document.addEventListener('visibilitychange', onVisibility);

    if (prefersReduced) {
      drawFrame(performance.now());
    } else {
      rafId = requestAnimationFrame(tick);
    }

    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      window.removeEventListener('resize', resize);
      window.removeEventListener('pointermove', onPointerMove);
      document.removeEventListener('visibilitychange', onVisibility);
      try {
        gl.deleteBuffer(buf);
        gl.deleteProgram(prog);
        gl.deleteShader(vs);
        gl.deleteShader(fs);
      } catch {
        // Ignore cleanup errors on context loss
      }
    };
  }, []);

  if (webglFailed) {
    return (
      <div
        aria-hidden="true"
        className="fixed inset-0 pointer-events-none z-0 bg-[radial-gradient(circle_at_20%_20%,rgba(37,99,235,0.24),transparent_48%),radial-gradient(circle_at_80%_75%,rgba(124,58,237,0.22),transparent_50%),radial-gradient(circle_at_50%_50%,rgba(34,197,94,0.12),transparent_60%),#040407]"
      />
    );
  }

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className="fixed inset-0 w-full h-full pointer-events-none z-0"
    />
  );
}
