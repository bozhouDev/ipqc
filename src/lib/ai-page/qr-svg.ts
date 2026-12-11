/**
 * 零依赖纯前端 QR Code 生成器（ISO/IEC 18004，Byte 模式，纠错等级 M，支持版本 1–6）。
 * 用于在浏览器本地直接将短链接（如 https://ipqc.cc/cli?m=<token>，最多 106 字节）编成可扫 SVG，
 * 绝不调用任何外部二维码接口，避免会话令牌外泄。
 */

interface QrVersionSpec {
  version: number;
  size: number;
  dataCodewords: number;
  ecPerBlock: number;
  blockCount: number;
  align: number[];
}

// ISO/IEC 18004 ECC Level M（15% 纠错率）版本 1-6 规范表
const VERSION_SPECS: readonly QrVersionSpec[] = [
  { version: 1, size: 21, dataCodewords: 16, ecPerBlock: 10, blockCount: 1, align: [] },
  { version: 2, size: 25, dataCodewords: 28, ecPerBlock: 16, blockCount: 1, align: [6, 18] },
  { version: 3, size: 29, dataCodewords: 44, ecPerBlock: 26, blockCount: 1, align: [6, 22] },
  { version: 4, size: 33, dataCodewords: 64, ecPerBlock: 18, blockCount: 2, align: [6, 26] },
  { version: 5, size: 37, dataCodewords: 86, ecPerBlock: 24, blockCount: 2, align: [6, 30] },
  { version: 6, size: 41, dataCodewords: 108, ecPerBlock: 16, blockCount: 4, align: [6, 34] },
];

// GF(256) 对数/指数表（本原多项式 x^8 + x^4 + x^3 + x^2 + 1 = 0x11D）
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i += 1) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i += 1) {
    GF_EXP[i] = GF_EXP[i - 255];
  }
})();

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function rsGeneratorPoly(degree: number): Uint8Array {
  let poly = new Uint8Array([1]);
  for (let i = 0; i < degree; i += 1) {
    const next = new Uint8Array(poly.length + 1);
    const factor = GF_EXP[i];
    for (let j = 0; j < poly.length; j += 1) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], factor);
    }
    poly = next;
  }
  return poly;
}

function rsEncodeBlock(data: Uint8Array, ecLen: number): Uint8Array {
  const gen = rsGeneratorPoly(ecLen);
  const rem = new Uint8Array(ecLen);
  for (let i = 0; i < data.length; i += 1) {
    const factor = data[i] ^ rem[0];
    for (let j = 0; j < ecLen - 1; j += 1) {
      rem[j] = rem[j + 1];
    }
    rem[ecLen - 1] = 0;
    if (factor !== 0) {
      for (let j = 0; j < ecLen; j += 1) {
        rem[j] ^= gfMul(gen[j + 1], factor);
      }
    }
  }
  return rem;
}

function pushBits(bits: number[], value: number, len: number): void {
  for (let i = len - 1; i >= 0; i -= 1) {
    bits.push((value >>> i) & 1);
  }
}

function encodeDataCodewords(bytes: Uint8Array, spec: QrVersionSpec): Uint8Array {
  const bits: number[] = [];
  // Byte mode indicator = 0100
  pushBits(bits, 0b0100, 4);
  // Character count indicator (8 bits for V1-V9)
  pushBits(bits, bytes.length, 8);
  for (let i = 0; i < bytes.length; i += 1) {
    pushBits(bits, bytes[i], 8);
  }

  const maxBits = spec.dataCodewords * 8;
  const termLen = Math.min(4, maxBits - bits.length);
  for (let i = 0; i < termLen; i += 1) bits.push(0);
  while (bits.length % 8 !== 0) bits.push(0);

  const out = new Uint8Array(spec.dataCodewords);
  let byteIdx = 0;
  for (let i = 0; i < bits.length; i += 8) {
    let v = 0;
    for (let b = 0; b < 8; b += 1) {
      v = (v << 1) | bits[i + b];
    }
    out[byteIdx++] = v;
  }
  const padBytes = [0xec, 0x11];
  let p = 0;
  while (byteIdx < spec.dataCodewords) {
    out[byteIdx++] = padBytes[p++ & 1];
  }
  return out;
}

function buildFinalBitStream(data: Uint8Array, spec: QrVersionSpec): number[] {
  const blockDataLen = Math.floor(spec.dataCodewords / spec.blockCount);
  const dataBlocks: Uint8Array[] = [];
  const ecBlocks: Uint8Array[] = [];
  let offset = 0;
  for (let b = 0; b < spec.blockCount; b += 1) {
    const chunk = data.subarray(offset, offset + blockDataLen);
    offset += blockDataLen;
    dataBlocks.push(chunk);
    ecBlocks.push(rsEncodeBlock(chunk, spec.ecPerBlock));
  }

  const codewords: number[] = [];
  for (let i = 0; i < blockDataLen; i += 1) {
    for (let b = 0; b < spec.blockCount; b += 1) {
      codewords.push(dataBlocks[b][i]);
    }
  }
  for (let i = 0; i < spec.ecPerBlock; i += 1) {
    for (let b = 0; b < spec.blockCount; b += 1) {
      codewords.push(ecBlocks[b][i]);
    }
  }

  const bits: number[] = [];
  for (const cw of codewords) {
    pushBits(bits, cw, 8);
  }
  return bits;
}

function createEmptyGrid(size: number): { modules: number[][]; isFunc: boolean[][] } {
  const modules: number[][] = [];
  const isFunc: boolean[][] = [];
  for (let r = 0; r < size; r += 1) {
    modules.push(new Array(size).fill(0));
    isFunc.push(new Array(size).fill(false));
  }
  return { modules, isFunc };
}

function setFunc(
  modules: number[][],
  isFunc: boolean[][],
  r: number,
  c: number,
  val: number,
): void {
  const size = modules.length;
  if (r < 0 || c < 0 || r >= size || c >= size) return;
  modules[r][c] = val;
  isFunc[r][c] = true;
}

function placeFinder(modules: number[][], isFunc: boolean[][], top: number, left: number): void {
  for (let dr = -1; dr <= 7; dr += 1) {
    for (let dc = -1; dc <= 7; dc += 1) {
      const r = top + dr;
      const c = left + dc;
      if (r < 0 || c < 0 || r >= modules.length || c >= modules.length) continue;
      const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
      const isBorder = dr === 0 || dr === 6 || dc === 0 || dc === 6;
      const isCenter = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
      setFunc(modules, isFunc, r, c, inOuter && (isBorder || isCenter) ? 1 : 0);
    }
  }
}

function placeAlignment(modules: number[][], isFunc: boolean[][], centerR: number, centerC: number): void {
  for (let dr = -2; dr <= 2; dr += 1) {
    for (let dc = -2; dc <= 2; dc += 1) {
      const dist = Math.max(Math.abs(dr), Math.abs(dc));
      setFunc(modules, isFunc, centerR + dr, centerC + dc, dist === 2 || dist === 0 ? 1 : 0);
    }
  }
}

function formatBitsForMaskM(mask: number): number {
  // ECC level M = 00 -> 5-bit format data = (0b00 << 3) | mask = mask
  const data = mask & 0x7;
  let rem = data << 10;
  for (let i = 14; i >= 10; i -= 1) {
    if ((rem >>> i) & 1) {
      rem ^= 0x537 << (i - 10);
    }
  }
  return ((data << 10) | rem) ^ 0x5412;
}

function writeFormatInfo(modules: number[][], isFunc: boolean[][], mask: number): void {
  const size = modules.length;
  const bits = formatBitsForMaskM(mask);

  // Copy 1: around top-left finder
  const seq1: Array<[number, number]> = [
    [8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8],
    [7, 8], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8],
  ];
  for (let i = 0; i < 15; i += 1) {
    const bit = (bits >>> (14 - i)) & 1;
    const [r, c] = seq1[i];
    setFunc(modules, isFunc, r, c, bit);
  }

  // Copy 2: bottom-left (col 8) & top-right (row 8)
  for (let i = 0; i < 7; i += 1) {
    const bit = (bits >>> (14 - i)) & 1;
    setFunc(modules, isFunc, size - 1 - i, 8, bit);
  }
  for (let i = 7; i < 15; i += 1) {
    const bit = (bits >>> (14 - i)) & 1;
    setFunc(modules, isFunc, 8, size - 15 + i, bit);
  }
}

function maskCondition(mask: number, r: number, c: number): boolean {
  switch (mask) {
    case 0: return (r + c) % 2 === 0;
    case 1: return r % 2 === 0;
    case 2: return c % 3 === 0;
    case 3: return (r + c) % 3 === 0;
    case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
    case 5: return ((r * c) % 2) + ((r * c) % 3) === 0;
    case 6: return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
    case 7: return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
    default: return false;
  }
}

function computePenalty(modules: number[][]): number {
  const n = modules.length;
  let penalty = 0;

  // Rule 1: adjacent modules in row/col of same color
  for (let r = 0; r < n; r += 1) {
    let runColor = modules[r][0];
    let runLen = 1;
    for (let c = 1; c < n; c += 1) {
      if (modules[r][c] === runColor) {
        runLen += 1;
      } else {
        if (runLen >= 5) penalty += 3 + (runLen - 5);
        runColor = modules[r][c];
        runLen = 1;
      }
    }
    if (runLen >= 5) penalty += 3 + (runLen - 5);
  }
  for (let c = 0; c < n; c += 1) {
    let runColor = modules[0][c];
    let runLen = 1;
    for (let r = 1; r < n; r += 1) {
      if (modules[r][c] === runColor) {
        runLen += 1;
      } else {
        if (runLen >= 5) penalty += 3 + (runLen - 5);
        runColor = modules[r][c];
        runLen = 1;
      }
    }
    if (runLen >= 5) penalty += 3 + (runLen - 5);
  }

  // Rule 2: 2x2 blocks of same color
  for (let r = 0; r < n - 1; r += 1) {
    for (let c = 0; c < n - 1; c += 1) {
      const v = modules[r][c];
      if (v === modules[r][c + 1] && v === modules[r + 1][c] && v === modules[r + 1][c + 1]) {
        penalty += 3;
      }
    }
  }

  // Rule 3: finder-like patterns 1:1:3:1:1 with 4 light modules on either side (+40 each)
  const patA = [1, 0, 1, 1, 1, 0, 1, 0, 0, 0, 0];
  const patB = [0, 0, 0, 0, 1, 0, 1, 1, 1, 0, 1];
  for (let r = 0; r < n; r += 1) {
    for (let c = 0; c <= n - 11; c += 1) {
      let matchA = true;
      let matchB = true;
      for (let k = 0; k < 11; k += 1) {
        if (modules[r][c + k] !== patA[k]) matchA = false;
        if (modules[r][c + k] !== patB[k]) matchB = false;
        if (!matchA && !matchB) break;
      }
      if (matchA || matchB) penalty += 40;
    }
  }
  for (let c = 0; c < n; c += 1) {
    for (let r = 0; r <= n - 11; r += 1) {
      let matchA = true;
      let matchB = true;
      for (let k = 0; k < 11; k += 1) {
        if (modules[r + k][c] !== patA[k]) matchA = false;
        if (modules[r + k][c] !== patB[k]) matchB = false;
        if (!matchA && !matchB) break;
      }
      if (matchA || matchB) penalty += 40;
    }
  }

  // Rule 4: dark/light balance
  let dark = 0;
  for (let r = 0; r < n; r += 1) {
    for (let c = 0; c < n; c += 1) {
      if (modules[r][c]) dark += 1;
    }
  }
  const percent = (dark * 100) / (n * n);
  const k = Math.floor(Math.abs(percent - 50) / 5);
  penalty += k * 10;

  return penalty;
}

export interface QrMatrixResult {
  version: number;
  /** 不含静区的模块边长 */
  size: number;
  /** 含四周静区的 SVG viewBox 边长 */
  viewBoxSize: number;
  quietZone: number;
  matrix: boolean[][];
  /** 单条 SVG path d 字符串（仅绘制黑色模块） */
  pathD: string;
}

/**
 * 将 UTF-8 字符串编码为标准 QR Code 矩阵与 SVG 路径（ECC Level M，版本 1–6）。
 * 超出 106 字节返回 null。
 */
export function generateQrCode(text: string, quietZone = 4): QrMatrixResult | null {
  const bytes = new TextEncoder().encode(text);
  const spec = VERSION_SPECS.find((s) => bytes.length <= s.dataCodewords - 2);
  if (!spec) return null;

  const data = encodeDataCodewords(bytes, spec);
  const bits = buildFinalBitStream(data, spec);
  const size = spec.size;

  const { modules, isFunc } = createEmptyGrid(size);

  // 1. 三个定位符 + 间隔白边
  placeFinder(modules, isFunc, 0, 0);
  placeFinder(modules, isFunc, 0, size - 7);
  placeFinder(modules, isFunc, size - 7, 0);

  // 2. 时序线
  for (let i = 8; i < size - 8; i += 1) {
    setFunc(modules, isFunc, 6, i, i % 2 === 0 ? 1 : 0);
    setFunc(modules, isFunc, i, 6, i % 2 === 0 ? 1 : 0);
  }

  // 3. 校正图形（V2+）
  for (const r of spec.align) {
    for (const c of spec.align) {
      const overlapsFinder =
        (r < 9 && c < 9) ||
        (r < 9 && c >= size - 8) ||
        (r >= size - 8 && c < 9);
      if (!overlapsFinder) {
        placeAlignment(modules, isFunc, r, c);
      }
    }
  }

  // 4. 固定暗点与格式信息占位
  setFunc(modules, isFunc, size - 8, 8, 1);
  writeFormatInfo(modules, isFunc, 0);

  // 5. 按之字形放置数据比特流（跳过第 6 列）
  let bitIdx = 0;
  let upward = true;
  for (let rightCol = size - 1; rightCol >= 1; rightCol -= 2) {
    if (rightCol === 6) rightCol = 5;
    for (let step = 0; step < size; step += 1) {
      const r = upward ? size - 1 - step : step;
      for (let dc = 0; dc < 2; dc += 1) {
        const c = rightCol - dc;
        if (!isFunc[r][c]) {
          modules[r][c] = bitIdx < bits.length ? bits[bitIdx++] : 0;
        }
      }
    }
    upward = !upward;
  }

  // 6. 评估 8 种掩码并选择惩罚分最低者
  let bestMask = 0;
  let bestPenalty = Number.POSITIVE_INFINITY;
  let bestGrid: number[][] = modules;

  for (let mask = 0; mask < 8; mask += 1) {
    const candidate = modules.map((row) => [...row]);
    for (let r = 0; r < size; r += 1) {
      for (let c = 0; c < size; c += 1) {
        if (!isFunc[r][c] && maskCondition(mask, r, c)) {
          candidate[r][c] ^= 1;
        }
      }
    }
    writeFormatInfo(candidate, isFunc.map((row) => [...row]), mask);
    const p = computePenalty(candidate);
    if (p < bestPenalty) {
      bestPenalty = p;
      bestMask = mask;
      bestGrid = candidate;
    }
  }
  void bestMask;

  // 7. 构造布尔矩阵与单 path SVG（逐行合并连续暗块以减小路径体积）
  const matrix: boolean[][] = [];
  const parts: string[] = [];
  for (let r = 0; r < size; r += 1) {
    const rowBool: boolean[] = [];
    let c = 0;
    while (c < size) {
      if (bestGrid[r][c] === 1) {
        const start = c;
        while (c < size && bestGrid[r][c] === 1) {
          rowBool.push(true);
          c += 1;
        }
        const len = c - start;
        parts.push(`M${start + quietZone} ${r + quietZone}h${len}v1h-${len}z`);
      } else {
        rowBool.push(false);
        c += 1;
      }
    }
    matrix.push(rowBool);
  }

  return {
    version: spec.version,
    size,
    viewBoxSize: size + quietZone * 2,
    quietZone,
    matrix,
    pathD: parts.join(''),
  };
}
