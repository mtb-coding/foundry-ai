import fs from 'fs';
import path from 'path';

export interface GgufHeaderMetadata {
  chatTemplate?: string;
  architecture?: string;
  parameterSize?: string;
  nCtxTrain?: number;
  hasVisionKeys?: boolean;
  tags?: string[];
}

export interface ScannedGgufEntry {
  filePath: string;
  fileName: string;
  sizeBytes: number;
  isVision: boolean;
  hasMmproj: boolean;
  mmprojFile?: string;
  chatTemplate?: string;
  nCtxTrain?: number;
  architecture?: string;
  parameterSize?: string;
}

const GGUF_MAGIC = 0x46554747; // "GGUF" little-endian
const MAX_METADATA_READ_BYTES = 4 * 1024 * 1024; // 4 MB safety cap per header
const MAX_KV_COUNT = 4096;
const MAX_STRING_BYTES = 128 * 1024; // Chat templates are typically 1–32 KB

// GGUF metadata value types (https://github.com/ggml-org/ggml/blob/master/docs/gguf.md)
const GGUF_TYPE_UINT8 = 0;
const GGUF_TYPE_INT8 = 1;
const GGUF_TYPE_UINT16 = 2;
const GGUF_TYPE_INT16 = 3;
const GGUF_TYPE_UINT32 = 4;
const GGUF_TYPE_INT32 = 5;
const GGUF_TYPE_FLOAT32 = 6;
const GGUF_TYPE_BOOL = 7;
const GGUF_TYPE_STRING = 8;
const GGUF_TYPE_ARRAY = 9;
const GGUF_TYPE_UINT64 = 10;
const GGUF_TYPE_INT64 = 11;
const GGUF_TYPE_FLOAT64 = 12;

const SCALAR_SIZES: Record<number, number> = {
  [GGUF_TYPE_UINT8]: 1,
  [GGUF_TYPE_INT8]: 1,
  [GGUF_TYPE_BOOL]: 1,
  [GGUF_TYPE_UINT16]: 2,
  [GGUF_TYPE_INT16]: 2,
  [GGUF_TYPE_UINT32]: 4,
  [GGUF_TYPE_INT32]: 4,
  [GGUF_TYPE_FLOAT32]: 4,
  [GGUF_TYPE_UINT64]: 8,
  [GGUF_TYPE_INT64]: 8,
  [GGUF_TYPE_FLOAT64]: 8,
};

const VISION_KEY_REGEX = /(?:^|\.)(?:vision|mmproj)\.|^clip\.|image_token_id|visual\./i;
const VISION_ARCH_REGEX = /^(?:clip|llava|qwen\d*vl|qwen35vl|gemma3|gemma4|mllama|pixtral|internvl|minicpmv|moondream|molmo|smolvlm|phi4mm)/i;

/**
 * Buffered sequential reader over an open file descriptor that only reads header
 * chunks and skips large arrays (such as tokenizer vocab lists) in-place.
 */
class BufferedFdReader {
  private fd: number;
  private fileSize: number;
  private chunk: Buffer;
  private chunkStart = 0;
  private chunkLen = 0;
  private pos = 0;
  private readTotal = 0;

  constructor(fd: number, fileSize: number, initialChunkSize = 65536) {
    this.fd = fd;
    this.fileSize = fileSize;
    this.chunk = Buffer.allocUnsafe(initialChunkSize);
  }

  private ensure(need: number): boolean {
    if (this.pos + need > this.fileSize) return false;
    if (this.pos >= this.chunkStart && this.pos + need <= this.chunkStart + this.chunkLen) {
      return true;
    }
    if (this.readTotal >= MAX_METADATA_READ_BYTES) return false;

    const targetSize = Math.max(this.chunk.length, Math.min(need, MAX_STRING_BYTES + 64));
    if (targetSize > this.chunk.length) {
      this.chunk = Buffer.allocUnsafe(targetSize);
    }
    const maxReadable = Math.min(
      this.chunk.length,
      this.fileSize - this.pos,
      Math.max(0, MAX_METADATA_READ_BYTES - this.readTotal)
    );
    if (maxReadable < need) return false;
    const bytesRead = fs.readSync(this.fd, this.chunk, 0, maxReadable, this.pos);
    this.chunkStart = this.pos;
    this.chunkLen = bytesRead;
    this.readTotal += bytesRead;
    return bytesRead >= need;
  }

  skip(bytes: number): boolean {
    if (bytes < 0 || !Number.isSafeInteger(bytes)) return false;
    if (this.pos + bytes > this.fileSize) return false;
    this.pos += bytes;
    return true;
  }

  readU8(): number | null {
    if (!this.ensure(1)) return null;
    const v = this.chunk.readUInt8(this.pos - this.chunkStart);
    this.pos += 1;
    return v;
  }

  readU32(): number | null {
    if (!this.ensure(4)) return null;
    const v = this.chunk.readUInt32LE(this.pos - this.chunkStart);
    this.pos += 4;
    return v;
  }

  readI32(): number | null {
    if (!this.ensure(4)) return null;
    const v = this.chunk.readInt32LE(this.pos - this.chunkStart);
    this.pos += 4;
    return v;
  }

  readU64Number(): number | null {
    if (!this.ensure(8)) return null;
    const big = this.chunk.readBigUInt64LE(this.pos - this.chunkStart);
    this.pos += 8;
    if (big > BigInt(Number.MAX_SAFE_INTEGER)) return null;
    return Number(big);
  }

  readString(keep: boolean): string | null | undefined {
    const len = this.readU64Number();
    if (len === null || len > 16 * 1024 * 1024) return undefined;
    if (!keep || len > MAX_STRING_BYTES) {
      return this.skip(len) ? null : undefined;
    }
    if (this.pos + len > this.fileSize) return undefined;
    if (this.pos >= this.chunkStart && this.pos + len <= this.chunkStart + this.chunkLen) {
      const start = this.pos - this.chunkStart;
      const str = this.chunk.toString('utf8', start, start + len);
      this.pos += len;
      return str;
    }
    if (this.readTotal + len > MAX_METADATA_READ_BYTES) {
      return this.skip(len) ? null : undefined;
    }
    const buf = Buffer.allocUnsafe(len);
    const got = fs.readSync(this.fd, buf, 0, len, this.pos);
    if (got < len) return undefined;
    this.pos += len;
    this.readTotal += got;
    return buf.toString('utf8');
  }
}

function skipGgufValue(reader: BufferedFdReader, valueType: number, depth = 0): boolean {
  if (depth > 4) return false;
  const scalar = SCALAR_SIZES[valueType];
  if (scalar !== undefined) {
    return reader.skip(scalar);
  }
  if (valueType === GGUF_TYPE_STRING) {
    return reader.readString(false) !== undefined;
  }
  if (valueType === GGUF_TYPE_ARRAY) {
    const elemType = reader.readU32();
    const count = reader.readU64Number();
    if (elemType === null || count === null || count > 2_000_000) return false;
    const elemScalar = SCALAR_SIZES[elemType];
    if (elemScalar !== undefined) {
      return reader.skip(count * elemScalar);
    }
    for (let i = 0; i < count; i++) {
      if (!skipGgufValue(reader, elemType, depth + 1)) return false;
    }
    return true;
  }
  return false;
}

/**
 * Parses GGUF v2/v3 metadata header from an in-memory Buffer (useful for tests
 * and small buffers) or from an open file via `readGgufHeaderFromFile`.
 */
export function parseGgufMetadataFromBuffer(buf: Buffer): GgufHeaderMetadata {
  const out: GgufHeaderMetadata = {};
  if (buf.length < 24) return out;
  const magic = buf.readUInt32LE(0);
  if (magic !== GGUF_MAGIC) return out;
  const version = buf.readUInt32LE(4);
  if (version < 2 || version > 3) return out;
  const kvCountBig = buf.readBigUInt64LE(16);
  const kvCount = kvCountBig > BigInt(MAX_KV_COUNT) ? MAX_KV_COUNT : Number(kvCountBig);
  let pos = 24;

  const readU32 = () => {
    if (pos + 4 > buf.length) return null;
    const v = buf.readUInt32LE(pos);
    pos += 4;
    return v;
  };
  const readI32 = () => {
    if (pos + 4 > buf.length) return null;
    const v = buf.readInt32LE(pos);
    pos += 4;
    return v;
  };
  const readU64 = () => {
    if (pos + 8 > buf.length) return null;
    const big = buf.readBigUInt64LE(pos);
    pos += 8;
    return big > BigInt(Number.MAX_SAFE_INTEGER) ? null : Number(big);
  };
  const readStr = (keep: boolean): string | null | undefined => {
    const len = readU64();
    if (len === null || pos + len > buf.length) return undefined;
    const str = keep && len <= MAX_STRING_BYTES ? buf.toString('utf8', pos, pos + len) : null;
    pos += len;
    return str;
  };
  const skipVal = (t: number, depth = 0): boolean => {
    if (depth > 4) return false;
    const s = SCALAR_SIZES[t];
    if (s !== undefined) {
      if (pos + s > buf.length) return false;
      pos += s;
      return true;
    }
    if (t === GGUF_TYPE_STRING) return readStr(false) !== undefined;
    if (t === GGUF_TYPE_ARRAY) {
      const et = readU32();
      const cnt = readU64();
      if (et === null || cnt === null || cnt > 2_000_000) return false;
      const es = SCALAR_SIZES[et];
      if (es !== undefined) {
        if (pos + cnt * es > buf.length) return false;
        pos += cnt * es;
        return true;
      }
      for (let i = 0; i < cnt; i++) {
        if (!skipVal(et, depth + 1)) return false;
      }
      return true;
    }
    return false;
  };

  for (let i = 0; i < kvCount; i++) {
    const key = readStr(true);
    if (!key) break;
    const valType = readU32();
    if (valType === null) break;

    if (VISION_KEY_REGEX.test(key)) {
      out.hasVisionKeys = true;
    }

    if (key === 'tokenizer.chat_template' && valType === GGUF_TYPE_STRING) {
      const tpl = readStr(true);
      if (tpl === undefined) break;
      if (tpl && tpl.trim()) out.chatTemplate = tpl;
      continue;
    }
    if (key === 'general.architecture' && valType === GGUF_TYPE_STRING) {
      const arch = readStr(true);
      if (arch === undefined) break;
      if (arch && arch.trim()) {
        out.architecture = arch.trim();
        if (VISION_ARCH_REGEX.test(out.architecture)) out.hasVisionKeys = true;
      }
      continue;
    }
    if (key === 'general.size_label' && valType === GGUF_TYPE_STRING) {
      const size = readStr(true);
      if (size === undefined) break;
      if (size && size.trim()) out.parameterSize = size.trim();
      continue;
    }
    if (key.endsWith('.context_length') && (valType === GGUF_TYPE_UINT32 || valType === GGUF_TYPE_INT32)) {
      const n = valType === GGUF_TYPE_UINT32 ? readU32() : readI32();
      if (n === null) break;
      if (n >= 512 && (!out.nCtxTrain || n > out.nCtxTrain)) out.nCtxTrain = Math.round(n);
      continue;
    }
    if (key === 'general.tags' && valType === GGUF_TYPE_ARRAY) {
      const et = readU32();
      const cnt = readU64();
      if (et === null || cnt === null || cnt > 200) break;
      if (et === GGUF_TYPE_STRING) {
        const tags: string[] = [];
        let ok = true;
        for (let j = 0; j < cnt; j++) {
          const t = readStr(true);
          if (t === undefined) {
            ok = false;
            break;
          }
          if (t) tags.push(t.trim().toLowerCase());
        }
        if (!ok) break;
        if (tags.length > 0) out.tags = tags;
        if (tags.some((t) => /^(?:vision|multimodal|image-text-to-text|vlm)$/.test(t))) {
          out.hasVisionKeys = true;
        }
        continue;
      }
      if (SCALAR_SIZES[et] !== undefined) {
        pos += cnt * SCALAR_SIZES[et];
        continue;
      }
      break;
    }

    if (!skipVal(valType)) break;
  }

  return out;
}

/**
 * Reads GGUF v2/v3 header metadata directly from disk without loading model weights.
 */
export function readGgufHeaderFromFile(filePath: string): GgufHeaderMetadata {
  const out: GgufHeaderMetadata = {};
  let fd: number | null = null;
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile() || stat.size < 24) return out;
    fd = fs.openSync(filePath, 'r');
    const reader = new BufferedFdReader(fd, stat.size);

    const magic = reader.readU32();
    if (magic !== GGUF_MAGIC) return out;
    const version = reader.readU32();
    if (version === null || version < 2 || version > 3) return out;
    if (reader.readU64Number() === null) return out; // tensor_count
    const kvCountRaw = reader.readU64Number();
    if (kvCountRaw === null) return out;
    const kvCount = Math.min(kvCountRaw, MAX_KV_COUNT);

    for (let i = 0; i < kvCount; i++) {
      const key = reader.readString(true);
      if (!key) break;
      const valType = reader.readU32();
      if (valType === null) break;

      if (VISION_KEY_REGEX.test(key)) {
        out.hasVisionKeys = true;
      }

      if (key === 'tokenizer.chat_template' && valType === GGUF_TYPE_STRING) {
        const tpl = reader.readString(true);
        if (tpl === undefined) break;
        if (tpl && tpl.trim()) out.chatTemplate = tpl;
        continue;
      }
      if (key === 'general.architecture' && valType === GGUF_TYPE_STRING) {
        const arch = reader.readString(true);
        if (arch === undefined) break;
        if (arch && arch.trim()) {
          out.architecture = arch.trim();
          if (VISION_ARCH_REGEX.test(out.architecture)) out.hasVisionKeys = true;
        }
        continue;
      }
      if (key === 'general.size_label' && valType === GGUF_TYPE_STRING) {
        const size = reader.readString(true);
        if (size === undefined) break;
        if (size && size.trim()) out.parameterSize = size.trim();
        continue;
      }
      if (key.endsWith('.context_length') && (valType === GGUF_TYPE_UINT32 || valType === GGUF_TYPE_INT32)) {
        const n = valType === GGUF_TYPE_UINT32 ? reader.readU32() : reader.readI32();
        if (n === null) break;
        if (n >= 512 && (!out.nCtxTrain || n > out.nCtxTrain)) out.nCtxTrain = Math.round(n);
        continue;
      }
      if (key === 'general.tags' && valType === GGUF_TYPE_ARRAY) {
        const et = reader.readU32();
        const cnt = reader.readU64Number();
        if (et === null || cnt === null || cnt > 200) break;
        if (et === GGUF_TYPE_STRING) {
          const tags: string[] = [];
          let ok = true;
          for (let j = 0; j < cnt; j++) {
            const t = reader.readString(true);
            if (t === undefined) {
              ok = false;
              break;
            }
            if (t) tags.push(t.trim().toLowerCase());
          }
          if (!ok) break;
          if (tags.length > 0) out.tags = tags;
          if (tags.some((t) => /^(?:vision|multimodal|image-text-to-text|vlm)$/.test(t))) {
            out.hasVisionKeys = true;
          }
          continue;
        }
        if (SCALAR_SIZES[et] !== undefined) {
          if (!reader.skip(cnt * SCALAR_SIZES[et])) break;
          continue;
        }
        break;
      }

      if (!skipGgufValue(reader, valType)) break;
    }
    return out;
  } catch {
    return out;
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore close errors
      }
    }
  }
}

export function isMmprojFilename(filename: string): boolean {
  const base = path.basename(filename).toLowerCase();
  return base.endsWith('.gguf') && /(?:^|[-_.])mmproj(?:[-_.]|$)/.test(base);
}

function normalizeModelStem(raw: string): string {
  return path
    .basename(raw)
    .toLowerCase()
    .replace(/\.gguf$/i, '')
    .replace(/-\d{5}-of-\d{5}$/i, '')
    .replace(/(?:^|[-_.])mmproj(?:[-_.]|$)/g, '-')
    .replace(/(?:^|[-_.])(?:model|f16|f32|bf16|q[2-8]_[a-z0-9_]+|iq[1-4]_[a-z0-9_]+|ud[-_]q[0-9a-z_]+)(?=$|[-_.])/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/**
 * Matches a GGUF model file against available `mmproj*.gguf` projector files in the
 * same directory (or sibling folder). Pairs unambiguously when names share a stem
 * or when a dedicated folder holds a single model alongside an `mmproj` file.
 */
export function findMatchingMmprojFile(
  modelFilePath: string,
  mmprojFiles: string[],
  modelsInSameDirCount = 1
): string | null {
  if (mmprojFiles.length === 0) return null;
  const modelDir = path.dirname(modelFilePath);
  const modelStem = normalizeModelStem(modelFilePath);
  const modelTokens = new Set(modelStem.split('-').filter((t) => t.length >= 2));

  // First prefer mmproj files in the exact same directory
  const sameDir = mmprojFiles.filter((p) => path.dirname(p) === modelDir);
  if (sameDir.length === 0) return null;

  // If this folder is dedicated to one model and has one mmproj, pair them directly
  // (covers generic filenames like `mmproj-F16.gguf` or `mmproj-model-f16.gguf`)
  if (modelsInSameDirCount === 1 && sameDir.length === 1) {
    return sameDir[0];
  }

  let best: { file: string; score: number } | null = null;
  for (const mmPath of sameDir) {
    const mmStem = normalizeModelStem(mmPath);
    if (mmStem && modelStem && (mmStem === modelStem || modelStem.includes(mmStem) || mmStem.includes(modelStem))) {
      const score = mmStem === modelStem ? 100 : Math.min(mmStem.length, modelStem.length) + 10;
      if (!best || score > best.score) best = { file: mmPath, score };
      continue;
    }
    const mmTokens = mmStem.split('-').filter((t) => t.length >= 2);
    if (mmTokens.length === 0) continue;
    let hits = 0;
    for (const t of mmTokens) {
      if (modelTokens.has(t)) hits++;
    }
    if (hits >= 1 && hits === mmTokens.length) {
      const score = hits * 5;
      if (!best || score > best.score) best = { file: mmPath, score };
    }
  }

  return best ? best.file : null;
}

/**
 * Matches a llama-server router model ID (e.g. `ornith-1.5-9b`, `ornith-1.5-9b.gguf`,
 * or `Author/Repo:Q4_K_M`) against scanned `.gguf` entries on disk.
 */
export function matchModelIdToScannedFile(
  modelId: string,
  entries: ScannedGgufEntry[]
): ScannedGgufEntry | undefined {
  const cleanId = (modelId || '').trim().toLowerCase();
  if (!cleanId) return undefined;
  const noExt = cleanId.replace(/\.gguf$/i, '');
  const baseId = path.basename(noExt).replace(/:\S+$/, '');

  // 1) Exact filename or stem match
  for (const entry of entries) {
    const fLower = entry.fileName.toLowerCase();
    const fNoExt = fLower.replace(/\.gguf$/i, '');
    if (fLower === cleanId || fNoExt === noExt || fNoExt === baseId) {
      return entry;
    }
  }

  // 2) Normalized basename/relative suffix match (handles subdirectories & quant tags)
  const normId = normalizeModelStem(cleanId);
  if (!normId) return undefined;
  for (const entry of entries) {
    if (normalizeModelStem(entry.fileName) === normId) {
      return entry;
    }
  }
  return undefined;
}
