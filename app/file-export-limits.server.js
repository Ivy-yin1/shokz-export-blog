import process from "node:process";

const envZipBytes = parseInt(process.env.MAX_RAW_BYTES_PER_ZIP ?? "", 10);

/** 单包原始字节软上限（未压缩累计）；可用环境变量 MAX_RAW_BYTES_PER_ZIP 覆盖 */
export const MAX_RAW_BYTES_PER_ZIP =
  Number.isFinite(envZipBytes) && envZipBytes > 0
    ? envZipBytes
    : 300 * 1024 * 1024;

/** 未知体积时的估算，用于分包（避免全部落在同一包） */
export const ESTIMATED_BYTES_WHEN_UNKNOWN = 2 * 1024 * 1024;

/** 极端防护：单包最多条目数 */
export const SAFETY_MAX_FILES_PER_BATCH = 8000;
