import ExcelJS from "exceljs";
import { EXPORT_FIELD_DEFS, MAX_EXPORT_ARTICLES } from "./article-export-fields.js";

/** @typedef {{ admin: import("@shopify/shopify-app-react-router/server").AdminApiContext }} AdminParam */

export { EXPORT_FIELD_DEFS } from "./article-export-fields.js";

const ARTICLE_FRAGMENT = `
  fragment ArticleExport on Article {
    id
    title
    handle
    body
    summary
    tags
    publishedAt
    updatedAt
    isPublished
    templateSuffix
    author {
      name
    }
    blog {
      id
      title
      handle
    }
    image {
      url
      altText
    }
    seoTitleMF: metafield(namespace: "global", key: "title_tag") {
      value
    }
    seoDescriptionMF: metafield(namespace: "global", key: "description_tag") {
      value
    }
  }
`;

const QUERY_ARTICLES_PAGE = `
  ${ARTICLE_FRAGMENT}
  query ArticlesExportPage($first: Int!, $after: String, $query: String) {
    articles(first: $first, after: $after, query: $query) {
      pageInfo {
        hasNextPage
        endCursor
      }
      edges {
        node {
          ...ArticleExport
        }
      }
    }
  }
`;

const QUERY_ARTICLES_BY_IDS = `
  ${ARTICLE_FRAGMENT}
  query ArticlesByIds($ids: [ID!]!) {
    nodes(ids: $ids) {
      ... on Article {
        ...ArticleExport
      }
    }
  }
`;

const PAGE_SIZE = 50;

/** 仅 id；与前台「导出全部」同源 searchQuery，分页得到精确匹配篇数 */
const QUERY_ARTICLES_COUNT_PAGE = `#graphql
  query ArticlesMatchingCountPage($first: Int!, $after: String, $query: String) {
    articles(first: $first, after: $after, query: $query) {
      pageInfo {
        hasNextPage
        endCursor
      }
      edges {
        node {
          id
        }
      }
    }
  }
`;

const COUNT_PAGE_FIRST = 100;

/**
 * Excel（含 .xlsx）单单元格最多 32767 个字符；超长字符串写入会被截断，
 * 表现为正文/HTML 在某处突然结束（常见于超长 HTML 属性内的编辑器碎片）。
 */
const EXCEL_CELL_MAX_CHARS = 32767;

/**
 * @param {string} text
 * @returns {string[]}
 */
function chunkStringForExcelCell(text) {
  const str = String(text ?? "");
  if (str.length <= EXCEL_CELL_MAX_CHARS) {
    return [str];
  }
  const chunks = [];
  let offset = 0;
  while (offset < str.length) {
    chunks.push(str.slice(offset, offset + EXCEL_CELL_MAX_CHARS));
    offset += EXCEL_CELL_MAX_CHARS;
  }
  return chunks;
}

const QUERY_SHOP_STOREFRONT_ORIGIN = `
  query ShopStorefrontOrigin {
    shop {
      primaryDomain {
        url
      }
      myshopifyDomain
    }
  }
`;

/**
 * 用于拼装文章前台完整 URL：优先店铺主域名（Shopify 后台绑定的域名），否则 myshopify 子域。
 * GraphQL 失败或当前 App 无读 Shop 权限时返回空串，由调用方用 session.shop 回退。
 * @param {AdminParam["admin"]} admin
 * @returns {Promise<string>}
 */
export async function fetchStorefrontOrigin(admin) {
  try {
    const response = await admin.graphql(QUERY_SHOP_STOREFRONT_ORIGIN);
    const json = await response.json();
    if (json.errors?.length) {
      return "";
    }
    const shop = json.data?.shop;
    const primaryUrl = shop?.primaryDomain?.url;
    const myShopifyDomain = shop?.myshopifyDomain ?? "";
    if (primaryUrl && /^https?:\/\//i.test(primaryUrl.trim())) {
      return primaryUrl.trim().replace(/\/+$/, "");
    }
    if (myShopifyDomain.length > 0) {
      return `https://${myShopifyDomain}`;
    }
  } catch {
    /* 网络或权限不足时由调用方回退 */
  }
  return "";
}

/**
 * @param {string} storefrontOrigin https://xxx 无尾随斜杠
 * @param {string} relativePath blogs/foo/bar
 */
function buildArticleUrl(storefrontOrigin, relativePath) {
  if (!storefrontOrigin || !relativePath) {
    return "";
  }
  const base = storefrontOrigin.replace(/\/+$/, "");
  const path = relativePath.replace(/^\/+/, "");
  return `${base}/${path}`;
}

/** 摘要/HTML 转成纯文本，供未自定义 SEO 描述时回退 */
function plainTextFromHtml(html) {
  if (!html) {
    return "";
  }
  return String(html)
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * @param {object} raw
 * @param {string} storefrontOrigin https://域名，无前缀斜杠路径拼接用
 */
function normalizeArticle(raw, storefrontOrigin) {
  if (!raw || !raw.id) {
    return null;
  }
  const blog = raw.blog ?? {};
  const title = raw.title ?? "";
  const summary = raw.summary ?? "";
  const customSeoTitle = String(raw.seoTitleMF?.value ?? "").trim();
  const customSeoDesc = String(raw.seoDescriptionMF?.value ?? "").trim();
  const relativePath = blog.handle
    ? `blogs/${blog.handle}/${raw.handle ?? ""}`
    : "";
  return {
    id: raw.id,
    title,
    handle: raw.handle ?? "",
    relativePath,
    blogTitle: blog.title ?? "",
    blogHandle: blog.handle ?? "",
    blogId: blog.id ?? "",
    authorName: raw.author?.name ?? "",
    publishedAt: raw.publishedAt ?? "",
    updatedAt: raw.updatedAt ?? "",
    isPublished: raw.isPublished ? "是" : "否",
    tags: Array.isArray(raw.tags)
      ? raw.tags.join(", ")
      : String(raw.tags ?? ""),
    summary,
    body: raw.body ?? "",
    templateSuffix: raw.templateSuffix ?? "",
    imageUrl: raw.image?.url ?? "",
    imageAlt: raw.image?.altText ?? "",
    /** 仅在后台「搜索引擎优化」保存过或为 metafield 时有值；否则与搜索引擎默认一致，回退标题/摘要文本 */
    seoTitle: customSeoTitle || title,
    seoDescription:
      customSeoDesc ||
      plainTextFromHtml(summary) ||
      plainTextFromHtml(raw.body ?? ""),
    articleUrl: buildArticleUrl(storefrontOrigin ?? "", relativePath),
  };
}

/**
 * @param {ReturnType<typeof normalizeArticle>} article
 * @param {string[]} keys
 */
export function articleToRow(article, keys) {
  if (!article) {
    return [];
  }
  /** @type {Record<string, string>} */
  const map = {
    id: article.id,
    title: article.title,
    handle: article.handle,
    relativePath: article.relativePath,
    articleUrl: article.articleUrl,
    blogTitle: article.blogTitle,
    blogHandle: article.blogHandle,
    blogId: article.blogId,
    authorName: article.authorName,
    publishedAt: article.publishedAt,
    updatedAt: article.updatedAt,
    isPublished: article.isPublished,
    tags: article.tags,
    summary: article.summary,
    body: article.body,
    templateSuffix: article.templateSuffix,
    imageUrl: article.imageUrl,
    imageAlt: article.imageAlt,
    seoTitle: article.seoTitle,
    seoDescription: article.seoDescription,
  };
  return keys.map((key) =>
    Object.prototype.hasOwnProperty.call(map, key) ? String(map[key]) : "",
  );
}

/** @param {string | null | undefined} blogGid */
export function buildArticlesSearchQuery(blogGid) {
  if (!blogGid) {
    return null;
  }
  const match = String(blogGid).match(/(\d+)\s*$/);
  const numericId = match ? match[1] : null;
  if (!numericId) {
    return null;
  }
  return `blog_id:${numericId}`;
}

/**
 * 与「导出全部符合条件」相同的 `articles(query:)` 条件，分页扫完连接得到的**精确篇数**。
 * @param {AdminParam["admin"]} admin
 * @param {string | null | undefined} searchQuery {@link buildArticlesSearchQuery}
 * @returns {Promise<number | undefined>} GraphQL 报错时返回 undefined
 */
export async function countArticlesMatchingSearch(admin, searchQuery) {
  let total = 0;
  let after = null;
  let fetchAgain = false;

  do {
    const response = await admin.graphql(QUERY_ARTICLES_COUNT_PAGE, {
      variables: {
        first: COUNT_PAGE_FIRST,
        after,
        query: searchQuery ?? null,
      },
    });
    const json = await response.json();
    if (json.errors?.length) {
      return undefined;
    }
    const conn = json.data?.articles;
    const edges = conn?.edges ?? [];
    total += edges.length;
    const cursor = conn?.pageInfo?.endCursor ?? null;
    fetchAgain = Boolean(conn?.pageInfo?.hasNextPage && cursor);
    after = cursor;
  } while (fetchAgain);

  return total;
}

/**
 * @param {AdminParam["admin"]} admin
 * @param {{ searchQuery: string | null; storefrontOrigin?: string }} options
 */
export async function fetchAllArticlesForExport(admin, options) {
  const { searchQuery, storefrontOrigin } = options;
  const all = [];
  let hasNextPage = true;
  let after = null;

  while (hasNextPage) {
    if (all.length >= MAX_EXPORT_ARTICLES) {
      break;
    }
    const response = await admin.graphql(QUERY_ARTICLES_PAGE, {
      variables: {
        first: Math.min(PAGE_SIZE, MAX_EXPORT_ARTICLES - all.length),
        after,
        query: searchQuery,
      },
    });
    const json = await response.json();
    if (json.errors?.length) {
      throw new Error(json.errors.map((e) => e.message).join("; "));
    }
    const conn = json.data?.articles;
    const edges = conn?.edges ?? [];
    for (const edge of edges) {
      const normalized = normalizeArticle(edge.node, storefrontOrigin);
      if (normalized) {
        all.push(normalized);
      }
    }
    if (edges.length === 0) {
      break;
    }
    hasNextPage = Boolean(conn?.pageInfo?.hasNextPage) && all.length < MAX_EXPORT_ARTICLES;
    after = conn?.pageInfo?.endCursor ?? null;
    if (!hasNextPage || !after) {
      break;
    }
  }

  return all;
}

/**
 * @param {AdminParam["admin"]} admin
 * @param {string[]} articleGids
 * @param {{ storefrontOrigin?: string }} options
 */
export async function fetchArticlesByIds(admin, articleGids, options = {}) {
  const { storefrontOrigin } = options;
  const unique = [...new Set(articleGids)].filter(Boolean);
  /** @type {Map<string, NonNullable<ReturnType<typeof normalizeArticle>>>} */
  const byId = new Map();
  const chunkSize = 25;

  for (let i = 0; i < unique.length; i += chunkSize) {
    const chunk = unique.slice(i, i + chunkSize);
    const response = await admin.graphql(QUERY_ARTICLES_BY_IDS, {
      variables: { ids: chunk },
    });
    const json = await response.json();
    if (json.errors?.length) {
      throw new Error(json.errors.map((e) => e.message).join("; "));
    }
    const nodes = json.data?.nodes ?? [];
    for (const node of nodes) {
      const normalized = normalizeArticle(node, storefrontOrigin);
      if (normalized) {
        byId.set(normalized.id, normalized);
      }
    }
  }

  return unique.map((id) => byId.get(id)).filter(Boolean);
}

/**
 * @param {ReturnType<typeof normalizeArticle>[]} rows
 * @param {string[]} fieldKeys
 * @returns {Promise<Buffer>}
 */
export async function buildArticlesWorkbookBuffer(rows, fieldKeys) {
  const defs = EXPORT_FIELD_DEFS.filter((d) => fieldKeys.includes(d.key));
  if (defs.length === 0) {
    throw new Error("请至少选择一个导出字段");
  }

  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("Articles", {
    views: [{ state: "frozen", ySplit: 1 }],
  });

  sheet.addRow(defs.map((d) => d.label));

  const keys = defs.map((d) => d.key);
  /** 首行为表头；合并区间行列号为 1-based（ExcelJS）。超长正文等多段列勿合并（Excel 仍按左上角一格 ≤32767 字符计）。 */
  let nextDataRow = 2;

  for (const article of rows) {
    const rowStrings = articleToRow(article, keys);
    const chunkedColumns = rowStrings.map((cell) => chunkStringForExcelCell(cell));
    const maxSubRows = Math.max(
      1,
      ...chunkedColumns.map((chunks) => chunks.length),
    );

    const articleFirstRow = nextDataRow;

    for (let sub = 0; sub < maxSubRows; sub++) {
      const rowValues = chunkedColumns.map((chunks) => {
        if (chunks.length === 1) {
          return sub === 0 ? chunks[0] : "";
        }
        return chunks[sub] ?? "";
      });
      sheet.addRow(rowValues);
      nextDataRow++;
    }

    const articleLastRow = nextDataRow - 1;
    if (articleLastRow > articleFirstRow) {
      for (let colIdx = 0; colIdx < chunkedColumns.length; colIdx++) {
        if (chunkedColumns[colIdx].length === 1) {
          const startCol = colIdx + 1;
          sheet.mergeCells(
            articleFirstRow,
            startCol,
            articleLastRow,
            startCol,
          );
        }
      }
    }
  }

  const buffer = await workbook.xlsx.writeBuffer();
  return Buffer.from(buffer);
}
