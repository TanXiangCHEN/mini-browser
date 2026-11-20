/**
 * 本地真实 embedding：ONNX Runtime (CPU) + paraphrase-multilingual-MiniLM-L12-v2 量化版。
 *
 * - 模型文件随项目放在 models/multilingual-minilm/，运行时不访问任何外部服务；
 * - 50 种语言、384 维、Mean pooling、L2 归一化，所以余弦相似度 = 点积；
 * - 首次加载有几百毫秒开销，demo / eval 启动时应先调用 warmupEmbedder()，
 *   避免把模型加载时间算进查询延迟。
 * - 这一版替换了原先 2048 维 FNV 符号哈希词袋；向量分布完全不同，
 *   MIN_VEC_SCORE 与已落盘的旧索引都必须重做。
 */
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { EmbeddingModel, FlagEmbedding, Pooling } from 'fastembed';

const MODEL_DIR = join(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  'models',
  'multilingual-minilm',
);
/** 相对 MODEL_DIR 的路径；CUSTOM 模式允许指向子目录 */
const MODEL_FILE = join('onnx', 'model_quantized.onnx');

/** 地址栏查询很短；文档也只取前 128 token，兼顾语义与推理耗时 */
const MAX_LENGTH = 128;
const MAX_CHARS = 1000;

export const EMBED_DIM = 384;

let modelPromise: Promise<FlagEmbedding> | null = null;

function getModel(): Promise<FlagEmbedding> {
  if (modelPromise === null) {
    const modelPath = join(MODEL_DIR, MODEL_FILE);
    if (!existsSync(modelPath)) {
      throw new Error(
        `缺少本地 embedding 模型：${modelPath}\n` +
          '请按 demo/README.md 把模型文件放到该目录（只在准备阶段需要联网，运行时完全本地）。',
      );
    }
    modelPromise = FlagEmbedding.init({
      model: EmbeddingModel.CUSTOM,
      modelAbsoluteDirPath: MODEL_DIR,
      modelName: MODEL_FILE,
      pooling: Pooling.Mean,
      maxLength: MAX_LENGTH,
      showDownloadProgress: false,
    }).catch((err: unknown) => {
      modelPromise = null; // 加载失败时允许后续重试
      throw err;
    });
  }
  return modelPromise;
}

function prepare(text: string): string {
  return typeof text === 'string' ? text.trim().slice(0, MAX_CHARS) : '';
}

/** 启动时预热：加载模型 + 跑一次真实推理，把一次性开销移出测量区间 */
export async function warmupEmbedder(): Promise<void> {
  await getModel();
  await embed('预热 embedding 模型');
}

/** 把一批文本编码成向量（批量推理，用于灌库，比逐条 await 快得多） */
export async function embedBatch(texts: readonly string[]): Promise<number[][]> {
  const model = await getModel();
  const inputs = texts.map(prepare);
  const out: number[][] = [];
  for await (const batch of model.embed(inputs, 32)) {
    for (const vector of batch) out.push(Array.from(vector));
  }
  return out;
}

export async function embed(text: string): Promise<number[]> {
  const input = prepare(text);
  if (input === '') return new Array<number>(EMBED_DIM).fill(0);
  const model = await getModel();
  for await (const batch of model.embed([input], 1)) {
    const vector = batch[0];
    if (vector) return Array.from(vector);
  }
  return new Array<number>(EMBED_DIM).fill(0);
}
