/** 图片 / 视频 / 文档，仅 UI 分组；筛选一律按小写后缀 */
export const EXTENSION_GROUPS = [
  {
    id: "image",
    label: "图片",
    exts: ["png", "jpg", "jpeg", "webp", "gif", "svg"],
  },
  {
    id: "video",
    label: "视频",
    exts: ["mp4", "webm", "mov", "m4v"],
  },
  {
    id: "doc",
    label: "文档与其他",
    exts: ["pdf"],
  },
];

/** @type {Set<string>} */
export const ALL_KNOWN_EXTENSIONS_LOWER = new Set(
  EXTENSION_GROUPS.flatMap((g) => g.exts),
);

/** 默认勾选常见图片后缀 */
export const DEFAULT_SELECTED_EXTENSIONS = [
  "png",
  "jpg",
  "jpeg",
  "webp",
  "gif",
  "svg",
];

/** 防止 GraphQL 无限拉取 */
export const MAX_EXPORT_FILES = 10_000;

/** 列表预览条数 */
export const PREVIEW_PAGE_SIZE = 30;
