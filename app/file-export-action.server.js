import { authenticate } from "./shopify.server.js";
import { ALL_KNOWN_EXTENSIONS_LOWER } from "./file-export-fields.js";
import {
  createZipStreamingBody,
  fetchAllMatchingFileRecords,
  splitRecordsIntoBatchesByBytes,
} from "./file-export.server.js";

/**
 * @param {FormData} formData
 * @returns {Set<string> | null}
 */
function parseExtensionsFromForm(formData) {
  let raw;
  try {
    raw = JSON.parse(String(formData.get("extensions") ?? "[]"));
  } catch {
    return null;
  }
  if (!Array.isArray(raw)) {
    return null;
  }
  const set = new Set();
  for (const x of raw) {
    const e = String(x).trim().toLowerCase();
    if (ALL_KNOWN_EXTENSIONS_LOWER.has(e)) {
      set.add(e);
    }
  }
  return set;
}

/** POST /app/files-export/zip */
export async function fileExportZipAction({ request }) {
  const { admin, session } = await authenticate.admin(request);
  const formData = await request.formData();
  const intent = String(formData.get("intent") ?? "");

  const extensionLowerSet = parseExtensionsFromForm(formData);
  if (!extensionLowerSet || extensionLowerSet.size === 0) {
    return Response.json(
      { error: "请至少选择一种要导出的文件后缀" },
      { status: 400 },
    );
  }

  const q = String(formData.get("q") ?? "").trim();
  const shopifyFilesQuery = q.length > 0 ? q : null;

  if (intent === "plan") {
    try {
      const records = await fetchAllMatchingFileRecords(admin, {
        shopifyFilesQuery,
        extensionLowerSet,
      });
      const batches = splitRecordsIntoBatchesByBytes(records);
      return Response.json({
        totalFiles: records.length,
        batchCount: batches.length,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return Response.json({ error: message }, { status: 500 });
    }
  }

  if (intent !== "zip") {
    return Response.json({ error: "无效操作" }, { status: 400 });
  }

  const batchIndex = parseInt(String(formData.get("batchIndex") ?? "-1"), 10);
  if (!Number.isFinite(batchIndex) || batchIndex < 0) {
    return Response.json({ error: "batchIndex 无效" }, { status: 400 });
  }

  try {
    const records = await fetchAllMatchingFileRecords(admin, {
      shopifyFilesQuery,
      extensionLowerSet,
    });
    if (records.length === 0) {
      return Response.json(
        { error: "没有符合当前条件的文件" },
        { status: 400 },
      );
    }
    const batches = splitRecordsIntoBatchesByBytes(records);
    if (batchIndex >= batches.length) {
      return Response.json({ error: "batchIndex 超出范围" }, { status: 400 });
    }
    const body = createZipStreamingBody(batches[batchIndex]);
    const shopSlug = session.shop
      .replace(/\.myshopify\.com$/, "")
      .replace(/\./g, "-");
    const day = new Date().toISOString().slice(0, 10);
    const part = `${batchIndex + 1}-of-${batches.length}`;
    const fname = `shop-files-${shopSlug}-${day}-part-${part}.zip`;

    return new Response(body, {
      status: 200,
      headers: {
        "Content-Type": "application/zip",
        "Content-Disposition": `attachment; filename="${fname}"`,
      },
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return Response.json({ error: message }, { status: 500 });
  }
}
