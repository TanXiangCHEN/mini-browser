/**
 * 本地真实 embedding：ONNX Runtime (CPU) + BAAI/bge-small-zh-v1.5 量化版。
 *
 * - 模型文件随项目放在 models/bge-small-zh-v1.5/，运行时不访问任何外部服务；
 * - 512 维、Mean pooling、L2 归一化，所以余弦相似度 = 点积；
 * - 首次加载有几百毫秒开销，demo / eval 启动时应先调用 warmupEmbedder()，
 *   避免把模型加载时间算进查询延迟。
 *
 * 换模型的代价（已处理）：向量分布与维度都变了，旧库里的 384 维向量会被
 * 模型指纹判定为过期并清空（见 persistentStore.applyEmbedModelFingerprint），
 * 语义通道随页面重新入库逐步重建；阈值按语种分别标定，见 vecConfig.ts。
 */
import { existsSync, readFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { EmbeddingModel, FlagEmbedding, Pooling } from 'fastembed';

/**
 * 模型目录可被 OMNIBOX_MODEL_DIR 覆盖：打包版把模型放在 engine/models 下，
 * 源码模式不设该变量时仍走项目根的 models/，行为完全不变。
 */
const MODEL_DIR = process.env.OMNIBOX_MODEL_DIR
  ? resolve(process.env.OMNIBOX_MODEL_DIR)
  : join(dirname(fileURLToPath(import.meta.url)), '..', 'models', 'bge-small-zh-v1.5');
/** 相对 MODEL_DIR 的路径；CUSTOM 模式允许指向子目录 */
const MODEL_FILE = join('onnx', 'model_quantized.onnx');

/** 地址栏查询很短；文档也只取前 128 token，兼顾语义与推理耗时 */
const MAX_LENGTH = 128;
const MAX_CHARS = 1000;

/**
 * 向量维度取自模型的 config.json（hidden_size），不再写死 384。
 *
 * 为什么改：384 这个数字只在「空输入返回零向量」时用到，看似无害，
 * 但它同时被当成「当前模型的维度」写进了注释和说明。做模型 A/B 时
 * （如 bge-small-zh 是 512 维），写死会让空输入产生长度不符的零向量，
 * 进而在量化/余弦里得到「维度不匹配 → 0 分」的静默错误。
 * 读不到配置时回退 512（现行 bge 模型维度）；真正加载时仍会因缺文件而报错。
 */
function readEmbedDim(): number {
  try {
    const cfg = JSON.parse(readFileSync(join(MODEL_DIR, 'config.json'), 'utf8')) as {
      hidden_size?: number;
    };
    const dim = Number(cfg.hidden_size);
    return Number.isFinite(dim) && dim > 0 ? dim : 512;
  } catch {
    return 512;
  }
}

export const EMBED_DIM = readEmbedDim();

/** 模型指纹：目录名 + 维度。换模型 / 换维度都会让旧向量失效并被清空。 */
export const EMBED_MODEL_ID = `${basename(MODEL_DIR)}@${EMBED_DIM}`;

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
