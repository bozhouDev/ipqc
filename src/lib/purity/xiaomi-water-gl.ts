import { ORB_ASPECT, ORB_CANVAS_SIZE, ORB_CX, ORB_CY, ORB_RADIUS, type Rgb } from './xiaomi-orb';

const VERT_SRC = `
attribute vec2 a_pos;
varying vec2 v_uv;
void main() {
  v_uv = a_pos * 0.5 + 0.5;
  gl_Position = vec4(a_pos, 0.0, 1.0);
}
`;

const FRAG_SRC = `
precision highp float;

varying vec2 v_uv;

uniform float u_time;
uniform float u_wave;
uniform float u_dark;
uniform float u_tint;
uniform vec3 u_color;
uniform vec4 u_bounds;

float glow(float distance, float width) {
  float x = distance / width;
  return exp(-x * x);
}

// 对每个像素直接求球面位置，在球面上用三组不同方向的行波扰动法线。
// 法线由波函数的解析导数得到，水纹随球面压缩，光环本身不跟着变形。
vec3 waterNormal(vec3 n, float t) {
  vec3 k1 = vec3(6.5, 3.1, 8.0);
  vec3 k2 = vec3(-4.2, 8.4, 6.4);
  vec3 k3 = vec3(10.4, -7.6, 9.2);
  vec3 grad = k1 * (0.016 * cos(dot(n, k1) - t * 1.8))
            + k2 * (0.013 * cos(dot(n, k2) + t * 2.2))
            + k3 * (0.006 * cos(dot(n, k3) - t * 1.4));
  return normalize(n - u_wave * (grad - n * dot(grad, n)));
}

void main() {
  vec2 p = (v_uv - u_bounds.xy) / u_bounds.zw;
  float r = length(p);
  float t = u_time;
  float a = atan(p.y, p.x + 0.00001);
  float tilt = 0.75 + 0.25 * p.y;
  float w = u_wave * tilt;

  // 两道透明水膜绕光环交错，波峰在轮廓外稍稍隆起。
  float h1 = 0.053 * sin(5.0*a + 2.4*t) + 0.031 * sin(8.0*a + 4.0*t + 0.9)
           + 0.021 * sin(3.0*a - 1.7*t);
  float h2 = 0.045 * sin(4.0*a - 1.9*t) + 0.035 * sin(7.0*a - 2.8*t + 2.1)
           + 0.018 * sin(11.0*a + 2.0*t);
  float d1 = r - 0.972 - w * h1;
  float d2 = r - 0.944 - w * h2;
  float body = 1.0 - smoothstep(-0.025, 0.012, min(d1, d2));
  float side = smoothstep(0.48, 0.97, r);

  float shadow = glow(p.x, 0.59) * glow(p.y + 1.145, 0.067);
  if (u_dark > 0.5) {
    // 黑玻璃球略小于轨道。顶部有一抹棚灯反射，球心和底部压暗。
    float top = smoothstep(-0.45, 1.0, p.y);
    float radius = 0.922 + 0.015 * u_tint;
    float coverage = 1.0 - smoothstep(radius - 0.015, radius + 0.004, r);
    float bevel = pow(clamp(r / radius, 0.0, 1.0), 7.0);
    float softbox = glow(r - radius + 0.028, 0.11) * top * (0.75 - p.x * 0.28);
    vec3 glass = vec3(0.052 + 0.038 * top + 0.064 * bevel + 0.135 * softbox);
    glass += vec3(0.016, 0.012, 0.010) * u_tint + u_color * (0.013 + 0.035 * softbox);

    // 独立的流动薄膜。波峰透过深色玻璃，避免整圈泛白或遮住亮橙轨道。
    float lip = 0.94 + 0.78 * w * h1;
    float sheet = 0.968 + 0.91 * w * h2;
    float film = 0.36 * glow(r - lip, 0.014) + 0.31 * glow(r - sheet, 0.011)
               + 0.18 * glow(r - mix(lip, sheet, 0.5), 0.045);
    float glint = 0.22 * glow(r - lip + 0.012, 0.008) * top;
    float strength = u_tint * (0.35 + 0.65 * top) * (0.56 + 0.55 * w);
    vec3 light = u_color * (film * strength + shadow * 0.105 * u_tint) + glint * strength;
    float alpha = max(coverage, clamp(max(light.r, max(light.g, light.b)), 0.0, 1.0));
    gl_FragColor = vec4(glass * coverage + light, alpha);
    return;
  }
  float shadowAlpha = shadow * 0.13;
  vec3 shadowColor = mix(vec3(0.46, 0.54, 0.65), u_color, 0.35);

  // 球心留白。只在外侧出现随光线转动的折射和高光。
  float turn = t * 0.62;
  mat2 spin = mat2(cos(turn), sin(turn), -sin(turn), cos(turn));
  vec2 xy = p / max(1.0, r);
  vec3 n = vec3(spin * xy, sqrt(max(0.0, 1.0 - dot(xy, xy))));
  vec3 normal = waterNormal(n, t);
  vec3 light = vec3(spin * vec2(-0.45, 0.68), 0.58);
  float spec = pow(max(0.0, dot(normal, normalize(light))), 14.0);
  float fresnel = pow(1.0 - clamp(normal.z, 0.0, 1.0), 1.6);
  float wall = glow(d1 + 0.022, 0.085) + 0.65 * glow(d2 + 0.04, 0.116);
  float ridges = glow(d1, 0.013) + 0.68 * glow(d2, 0.016);
  float fold = glow(d1 + 0.045, 0.019) + 0.65 * glow(d2 + 0.057, 0.023);
  float tint = 0.026 + side * (0.075 + 0.33 * fresnel)
             + (wall * 0.17 + 0.20 * ridges) * (0.25 + 0.75 * w);
  vec3 rgb = mix(vec3(1.0), u_color, min(0.89, tint));
  float sheen = (spec * 0.86 + fold * (0.12 + w * 0.45)) * side;
  rgb = mix(rgb, vec3(1.0), min(0.82, sheen));
  float alpha = body * (0.88 + 0.12 * side);

  // 预乘透明度只做一次，防止白底出现灰边和矩形雾斑。
  gl_FragColor = vec4(rgb * alpha + shadowColor * shadowAlpha * (1.0 - alpha),
                      alpha + shadowAlpha * (1.0 - alpha));
}
`;

function compileShader(gl: WebGLRenderingContext, type: number, src: string): WebGLShader | null {
  const sh = gl.createShader(type);
  if (!sh) return null;
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    gl.deleteShader(sh);
    return null;
  }
  return sh;
}

export class XiaomiWaterGlRenderer {
  private readonly time: WebGLUniformLocation | null;
  private readonly wave: WebGLUniformLocation | null;
  private readonly color: WebGLUniformLocation | null;
  private readonly dark: WebGLUniformLocation | null;
  private readonly tint: WebGLUniformLocation | null;

  private constructor(
    private readonly gl: WebGLRenderingContext,
    private readonly program: WebGLProgram,
    private readonly buf: WebGLBuffer,
  ) {
    this.time = gl.getUniformLocation(program, 'u_time');
    this.wave = gl.getUniformLocation(program, 'u_wave');
    this.color = gl.getUniformLocation(program, 'u_color');
    this.dark = gl.getUniformLocation(program, 'u_dark');
    this.tint = gl.getUniformLocation(program, 'u_tint');
    gl.uniform4f(
      gl.getUniformLocation(program, 'u_bounds'),
      ORB_CX / ORB_CANVAS_SIZE,
      1 - ORB_CY / ORB_CANVAS_SIZE,
      ORB_RADIUS / ORB_CANVAS_SIZE,
      ORB_RADIUS * ORB_ASPECT / ORB_CANVAS_SIZE,
    );
  }

  static create(canvas: HTMLCanvasElement): XiaomiWaterGlRenderer | null {
    const gl = canvas.getContext('webgl', {
      alpha: true,
      antialias: false,
      depth: false,
      stencil: false,
      premultipliedAlpha: true,
      preserveDrawingBuffer: false,
      powerPreference: 'default',
    });
    if (!gl) return null;

    const vs = compileShader(gl, gl.VERTEX_SHADER, VERT_SRC);
    const fs = compileShader(gl, gl.FRAGMENT_SHADER, FRAG_SRC);
    if (!vs || !fs) {
      if (vs) gl.deleteShader(vs);
      if (fs) gl.deleteShader(fs);
      return null;
    }

    const program = gl.createProgram();
    if (!program) {
      gl.deleteShader(vs);
      gl.deleteShader(fs);
      return null;
    }
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    gl.deleteShader(vs);
    gl.deleteShader(fs);

    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      gl.deleteProgram(program);
      return null;
    }

    const buf = gl.createBuffer();
    if (!buf) {
      gl.deleteProgram(program);
      return null;
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]),
      gl.STATIC_DRAW,
    );

    const aPos = gl.getAttribLocation(program, 'a_pos');
    gl.useProgram(program);
    gl.enableVertexAttribArray(aPos);
    gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);

    return new XiaomiWaterGlRenderer(gl, program, buf);
  }

  render(t: number, wave: number, color: Rgb, dark: boolean, tint: number): void {
    const { gl } = this;
    gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
    gl.uniform1f(this.time, t);
    gl.uniform1f(this.wave, wave);
    gl.uniform1f(this.dark, dark ? 1 : 0);
    gl.uniform1f(this.tint, tint);
    gl.uniform3f(this.color, color[0] / 255, color[1] / 255, color[2] / 255);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
  }

  dispose(): void {
    const { gl } = this;
    gl.deleteBuffer(this.buf);
    gl.deleteProgram(this.program);
  }
}
