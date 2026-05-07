import archiver from "archiver";
import { Readable } from "node:stream";
import { finished } from "node:stream/promises";
import { MAX_EXPORT_FILES } from "./file-export-fields.js";
import {
  ESTIMATED_BYTES_WHEN_UNKNOWN,
  MAX_RAW_BYTES_PER_ZIP,
  SAFETY_MAX_FILES_PER_BATCH,
} from "./file-export-limits.server.js";

/** @typedef {{ admin: import("@shopify/shopify-app-react-router/server").AdminApiContext }} AdminParam */

const FILES_PAGE = `#graphql
  query FilesExportPage($first: Int!, $after: String, $query: String) {
    files(first: $first, after: $after, query: $query, sortKey: ID) {
      pageInfo {
        hasNextPage
        endCursor
      }
      edges {
        node {
          __typename
          id
          alt
          ... on GenericFile {
            url
          }
          ... on MediaImage {
            image {
              url
            }
          }
          ... on Video {
            originalSource {
              url
            }
            sources {
              url
            }
          }
        }
      }
    }
  }
`;

const PAGE_SIZE = 50;

/**
 * @param {string} urlString
 * @returns {{ lower: string; originalExt: string; stem: string } | null}
 */
export function parsePathExtension(urlString) {
  try {
    const u = new URL(urlString);
    const seg = u.pathname.split("/").filter(Boolean).pop() ?? "";
    const decoded = decodeURIComponent(seg);
    const dot = decoded.lastIndexOf(".");
    if (dot <= 0 || dot === decoded.length - 1) {
      return null;
    }
    const originalExt = decoded.slice(dot + 1);
    const lower = originalExt.toLowerCase();
    const stem = decoded.slice(0, dot);
    return { lower, originalExt, stem };
  } catch {
    return null;
  }
}

/**
 * @param {string} gid
 */
function numericIdFromGid(gid) {
  const m = String(gid).match(/\/(\d+)$/);
  return m ? m[1] : gid.replace(/[^a-zA-Z0-9_-]/g, "").slice(-12);
}

/**
 * @param {object} node
 * @returns {{ downloadUrl? : string; estimatedBytes: number }}
 */
function extractUrlAndEstimate(node) {
  const t = node?.__typename;
  let downloadUrl = "";
  let estimatedBytes = 0;

  if (t === "GenericFile" && node.url) {
    downloadUrl = String(node.url);
  } else if (t === "MediaImage" && node.image?.url) {
    downloadUrl = String(node.image.url);
  } else if (t === "Video") {
    const os = node.originalSource?.url;
    const src0 = node.sources?.[0]?.url;
    downloadUrl = os ? String(os) : src0 ? String(src0) : "";
  }

  if (!estimatedBytes) {
    estimatedBytes = ESTIMATED_BYTES_WHEN_UNKNOWN;
  }

  return { downloadUrl, estimatedBytes };
}

/**
 * @param {object} rawNode
 * @returns {null | {
 *   id: string;
 *   alt: string;
 *   downloadUrl: string;
 *   extLower: string;
 *   zipEntryName: string;
 *   estimatedBytes: number;
 * }}
 */
export function normalizeFileRecord(rawNode) {
  if (!rawNode?.id) {
    return null;
  }
  const { downloadUrl, estimatedBytes } = extractUrlAndEstimate(rawNode);
  if (!downloadUrl) {
    return null;
  }

  const parsed = parsePathExtension(downloadUrl);
  if (!parsed) {
    const nid = numericIdFromGid(rawNode.id);
    return {
      id: rawNode.id,
      alt: String(rawNode.alt ?? ""),
      downloadUrl,
      extLower: "bin",
      zipEntryName: `file-${nid}.bin`,
      estimatedBytes,
    };
  }

  const stem = parsed.stem.replace(/[^\w\u4e00-\u9fff.-]+/g, "_").slice(0, 120);
  const nid = numericIdFromGid(rawNode.id);
  const zipEntryName =
    stem.length > 0
      ? `${stem}.${parsed.originalExt}`
      : `file-${nid}.${parsed.originalExt}`;

  return {
    id: rawNode.id,
    alt: String(rawNode.alt ?? ""),
    downloadUrl,
    extLower: parsed.lower,
    zipEntryName,
    estimatedBytes,
  };
}

/**
 * @param {AdminParam["admin"]} admin
 * @param {{ shopifyFilesQuery: string | null; extensionLowerSet: Set<string> }} options
 */
export async function fetchAllMatchingFileRecords(admin, options) {
  const { shopifyFilesQuery, extensionLowerSet } = options;
  /** @type {NonNullable<ReturnType<typeof normalizeFileRecord>>[]} */
  const out = [];
  let after = null;
  let hasNext = true;

  while (hasNext && out.length < MAX_EXPORT_FILES) {
    const response = await admin.graphql(FILES_PAGE, {
      variables: {
        first: Math.min(PAGE_SIZE, MAX_EXPORT_FILES - out.length),
        after,
        query: shopifyFilesQuery,
      },
    });
    const json = await response.json();
    if (json.errors?.length) {
      throw new Error(json.errors.map((e) => e.message).join("; "));
    }

    const conn = json.data?.files;
    const edges = conn?.edges ?? [];
    for (const edge of edges) {
      const normalized = normalizeFileRecord(edge.node);
      if (!normalized) {
        continue;
      }
      if (!extensionLowerSet.has(normalized.extLower)) {
        continue;
      }
      out.push(normalized);
    }

    if (edges.length === 0) {
      break;
    }
    hasNext =
      Boolean(conn?.pageInfo?.hasNextPage) && out.length < MAX_EXPORT_FILES;
    after = conn?.pageInfo?.endCursor ?? null;
    if (!hasNext || !after) {
      break;
    }
  }

  return out;
}

/**
 * 拉取预览行，并在同一轮分页中统计当前关键字与后缀下的**精确**匹配总数（不按预览条数截断计数）。
 * @param {AdminParam["admin"]} admin
 * @param {{ shopifyFilesQuery: string | null; extensionLowerSet: Set<string>; first: number }} options
 *   `first`：预览表格最多展示的条数
 * @returns {Promise<{ rows: NonNullable<ReturnType<typeof normalizeFileRecord>>[]; errors: unknown[] | null; matchedFileCount?: number }>}
 */
export async function fetchFilePreviewPage(admin, options) {
  const { shopifyFilesQuery, extensionLowerSet, first: previewCap } = options;
  /** @type {NonNullable<ReturnType<typeof normalizeFileRecord>>[]} */
  const rows = [];
  /** @type {unknown[] | null} */
  let errors = null;
  let matchedFileCount = 0;
  let after = null;
  let fetchAgain = false;

  do {
    const response = await admin.graphql(FILES_PAGE, {
      variables: {
        first: 100,
        after,
        query: shopifyFilesQuery,
      },
    });
    const json = await response.json();
    if (json.errors?.length) {
      errors = json.errors;
      break;
    }

    const conn = json.data?.files;
    const edges = conn?.edges ?? [];

    for (const edge of edges) {
      const normalized = normalizeFileRecord(edge.node);
      if (!normalized || !extensionLowerSet.has(normalized.extLower)) {
        continue;
      }
      matchedFileCount += 1;
      if (rows.length < previewCap) {
        rows.push(normalized);
      }
    }

    const cursor = conn?.pageInfo?.endCursor ?? null;
    fetchAgain = Boolean(conn?.pageInfo?.hasNextPage && cursor);
    after = cursor;
  } while (fetchAgain);

  if (errors) {
    return { rows, errors };
  }

  return { rows, errors, matchedFileCount };
}

/**
 * @param {NonNullable<ReturnType<typeof normalizeFileRecord>>[]} records
 */
export function splitRecordsIntoBatchesByBytes(records) {
  /** @type {typeof records[]} */
  const batches = [];
  /** @type {typeof records} */
  let current = [];
  let sum = 0;

  for (const r of records) {
    const add = r.estimatedBytes || ESTIMATED_BYTES_WHEN_UNKNOWN;
    const wouldExceed =
      current.length > 0 && sum + add > MAX_RAW_BYTES_PER_ZIP;
    const safetyFull =
      current.length >= SAFETY_MAX_FILES_PER_BATCH;

    if (wouldExceed || safetyFull) {
      batches.push(current);
      current = [];
      sum = 0;
    }
    current.push(r);
    sum += add;
  }
  if (current.length > 0) {
    batches.push(current);
  }
  return batches;
}

/**
 * 同包内 zipEntryName 去重
 * @param {string} name
 * @param {Map<string, number>} used
 */
function uniqueZipName(name, used) {
  const n = name.replace(/[/\\]/g, "_");
  const c = used.get(n) ?? 0;
  used.set(n, c + 1);
  if (c === 0) {
    return n;
  }
  const dot = n.lastIndexOf(".");
  if (dot > 0) {
    const base = n.slice(0, dot);
    const ext = n.slice(dot + 1);
    return `${base}_${c + 1}.${ext}`;
  }
  return `${n}_${c + 1}`;
}

/**
 * 将 CDN 流式拉取并写入 ZIP，经 Web ReadableStream 输出（降低整包进内存的峰值）。
 * @param {NonNullable<ReturnType<typeof normalizeFileRecord>>[]} batchRecords
 * @returns {ReadableStream<Uint8Array>}
 */
export function createZipStreamingBody(batchRecords) {
  const archive = archiver("zip", { zlib: { level: 6 } });

  void (async () => {
    const usedNames = new Map();
    try {
      for (const rec of batchRecords) {
        const res = await fetch(rec.downloadUrl);
        if (!res.ok) {
          archive.destroy(
            new Error(
              `下载失败 ${res.status}: ${rec.downloadUrl.slice(0, 80)}`,
            ),
          );
          return;
        }
        if (!res.body) {
          archive.destroy(new Error(`无响应体: ${rec.zipEntryName}`));
          return;
        }
        const name = uniqueZipName(rec.zipEntryName, usedNames);
        archive.append(Readable.fromWeb(res.body), { name });
      }
      archive.finalize();
      await finished(archive);
    } catch (e) {
      const err = e instanceof Error ? e : new Error(String(e));
      archive.destroy(err);
    }
  })();

  return Readable.toWeb(archive);
}
