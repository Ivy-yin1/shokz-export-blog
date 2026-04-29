/** 单次导出硬上限（服务端分页与 UI 提示共用） */
export const MAX_EXPORT_ARTICLES = 10000;

/** Article 导出可选列（与 GraphQL normalize 字段 key 一致） */
export const EXPORT_FIELD_DEFS = [
  { key: "id", label: "Article ID" },
  { key: "title", label: "标题" },
  // { key: "handle", label: "URL handle" },
  { key: "relativePath", label: "相对地址 (blogs/...)" },
  { key: "articleUrl", label: "完整URL" },
  // { key: "blogTitle", label: "Blog 标题" },
  // { key: "blogHandle", label: "Blog handle" },
  // { key: "blogId", label: "Blog ID" },
  // { key: "authorName", label: "作者" },
  { key: "publishedAt", label: "发布时间" },
  // { key: "updatedAt", label: "更新时间" },
  // { key: "isPublished", label: "已发布" },
  // { key: "tags", label: "标签" },
  // { key: "summary", label: "摘要 (HTML)" },
  { key: "body", label: "正文 (HTML)" },
  // { key: "templateSuffix", label: "模板后缀" },
  // { key: "imageUrl", label: "特色图片 URL" },
  // { key: "imageAlt", label: "图片 Alt" },
  { key: "seoTitle", label: "Page title" },
  { key: "seoDescription", label: "Meta description" },
];

/** 默认勾选（常用列，不含长正文以减轻预览负担；用户可再勾选） */
export const DEFAULT_EXPORT_FIELD_KEYS = [
  "title",
  "articleUrl",
  "body",
  "seoTitle",
  "seoDescription",
];
