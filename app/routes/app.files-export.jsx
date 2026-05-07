import { useAppBridge } from "@shopify/app-bridge-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  useLoaderData,
  useNavigation,
  useSearchParams,
} from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { authenticate } from "../shopify.server";
import { ExportLoadingOverlay } from "../export-loading-overlay.jsx";
import {
  ALL_KNOWN_EXTENSIONS_LOWER,
  DEFAULT_SELECTED_EXTENSIONS,
  EXTENSION_GROUPS,
  MAX_EXPORT_FILES,
  PREVIEW_PAGE_SIZE,
} from "../file-export-fields.js";
import { MAX_RAW_BYTES_PER_ZIP } from "../file-export-limits.server.js";
import { fetchFilePreviewPage } from "../file-export.server.js";

function parseExtSearchParam (raw) {
  if (!raw || typeof raw !== "string") {
    return null;
  }
  const parts = raw
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter((e) => ALL_KNOWN_EXTENSIONS_LOWER.has(e));
  return parts.length > 0 ? parts : null;
}

/** 合法后缀数组去重并按字母序排序（与勾选、URL、loader 对齐） */
function sortExts (arr) {
  return [...new Set(arr)]
    .filter((e) => ALL_KNOWN_EXTENSIONS_LOWER.has(e))
    .sort();
}

/** 勾选变更写入 URL 的防抖毫秒数，避免连续点选触发多次预览查询 */
const EXT_DEBOUNCE_MS = 650;

export const loader = async ({ request }) => {
  const { admin } = await authenticate.admin(request);
  const url = new URL(request.url);
  const q = (url.searchParams.get("q") ?? "").trim();
  const extList =
    parseExtSearchParam(url.searchParams.get("ext")) ??
    DEFAULT_SELECTED_EXTENSIONS;
  const extensionLowerSet = new Set(extList);
  const shopifyFilesQuery = q.length > 0 ? q : null;

  const { rows, errors, matchedFileCount } = await fetchFilePreviewPage(admin, {
    shopifyFilesQuery,
    extensionLowerSet,
    first: PREVIEW_PAGE_SIZE,
  });

  const previewRows = rows.map((r) => ({
    id: r.id,
    alt: r.alt,
    extLower: r.extLower,
    name: r.zipEntryName,
  }));

  return {
    q,
    extList,
    previewRows,
    errors: errors ?? null,
    matchedFileCount: errors?.length ? undefined : matchedFileCount,
    maxExportFiles: MAX_EXPORT_FILES,
    rawBytesPerZipMb: Math.round(MAX_RAW_BYTES_PER_ZIP / (1024 * 1024)),
  };
};

export default function FilesExportPage () {
  const shopify = useAppBridge();
  const {
    q: qFromLoader,
    extList: extFromLoader,
    previewRows,
    errors,
    matchedFileCount,
    maxExportFiles,
    rawBytesPerZipMb,
  } = useLoaderData();
  const navigation = useNavigation();
  const busyNav =
    navigation.state === "loading" || navigation.state === "submitting";

  const [searchParams, setSearchParams] = useSearchParams();
  const [qInput, setQInput] = useState(qFromLoader);
  const [exportError, setExportError] = useState(null);
  const [planInfo, setPlanInfo] = useState(null);
  const [exporting, setExporting] = useState(false);

  const extParam = searchParams.get("ext");
  const urlExtsNormalized = useMemo(
    () => parseExtSearchParam(extParam) ?? DEFAULT_SELECTED_EXTENSIONS,
    [extParam],
  );
  const urlExtsKey = useMemo(
    () => [...urlExtsNormalized].sort().join(","),
    [urlExtsNormalized],
  );

  const [localExts, setLocalExts] = useState(() => sortExts(extFromLoader));

  useEffect(() => {
    setQInput(qFromLoader);
  }, [qFromLoader]);

  useEffect(() => {
    setLocalExts(sortExts(extFromLoader));
  }, [urlExtsKey]);

  useEffect(() => {
    const sortedLocal = sortExts(localExts);
    const localKey = sortedLocal.join(",");
    if (localKey === urlExtsKey) {
      return undefined;
    }
    const timerId = globalThis.setTimeout(() => {
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          next.set("ext", sortedLocal.join(","));
          return next;
        },
        { replace: true },
      );
    }, EXT_DEBOUNCE_MS);
    return () => globalThis.clearTimeout(timerId);
  }, [localExts, urlExtsKey, setSearchParams]);

  const toggleExt = useCallback((ext) => {
    const lower = ext.toLowerCase();
    if (!ALL_KNOWN_EXTENSIONS_LOWER.has(lower)) {
      return;
    }
    setLocalExts((prev) => {
      const set = new Set(prev);
      if (set.has(lower)) {
        set.delete(lower);
      } else {
        set.add(lower);
      }
      return sortExts([...set]);
    });
  }, []);

  const applySearch = useCallback(() => {
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        const v = qInput.trim();
        if (!v) {
          next.delete("q");
        } else {
          next.set("q", v);
        }
        return next;
      },
      { replace: true },
    );
  }, [qInput, setSearchParams]);

  /** 相对路径，避免 SSR 执行 useMemo 时访问 window */
  const zipUrl = "/app/files-export/zip";

  const postZipEndpoint = useCallback(
    async (formPayload) => {
      await shopify.ready;
      const token = await shopify.idToken();
      const res = await fetch(zipUrl, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
        body: formPayload,
        credentials: "same-origin",
        redirect: "manual",
      });
      return res;
    },
    [shopify, zipUrl],
  );

  const runPlan = useCallback(async () => {
    setExportError(null);
    setPlanInfo(null);
    if (localExts.length === 0) {
      setExportError("请至少选择一种要导出的文件后缀");
      return;
    }
    setExporting(true);
    try {
      const fd = new FormData();
      fd.set("intent", "plan");
      fd.set("extensions", JSON.stringify(localExts));
      fd.set("q", qFromLoader);
      const res = await postZipEndpoint(fd);
      const text = await res.text();
      if (!res.ok) {
        let message = `计算失败 (HTTP ${res.status})`;
        try {
          const data = JSON.parse(text);
          if (data && typeof data.error === "string") {
            message = data.error;
          }
        } catch { /* ignore */ }
        setExportError(message);
        return;
      }
      const data = JSON.parse(text);
      setPlanInfo({
        totalFiles: data.totalFiles,
        batchCount: data.batchCount,
      });
    } catch (err) {
      setExportError(err instanceof Error ? err.message : String(err));
    } finally {
      setExporting(false);
    }
  }, [postZipEndpoint, qFromLoader, localExts]);

  const downloadOneBatch = useCallback(
    async (batchIndex, batchCount) => {
      const fd = new FormData();
      fd.set("intent", "zip");
      fd.set("batchIndex", String(batchIndex));
      fd.set("extensions", JSON.stringify(localExts));
      fd.set("q", qFromLoader);
      const res = await postZipEndpoint(fd);
      if (res.status >= 300 && res.status < 400) {
        throw new Error("导出请求被重定向，请刷新后再试");
      }
      const ct = res.headers.get("Content-Type") ?? "";
      if (ct.includes("application/zip") || ct.includes("application/x-zip")) {
        const blob = await res.blob();
        const blobUrl = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = blobUrl;
        const cd = res.headers.get("Content-Disposition");
        const m = cd?.match(/filename="([^"]+)"/);
        const fallback = `shop-files-part-${batchIndex + 1}-of-${batchCount}.zip`;
        a.download = m?.[1] ?? fallback;
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(blobUrl);
        return;
      }
      const text = await res.text();
      let message = `下载失败 (HTTP ${res.status})`;
      try {
        const data = JSON.parse(text);
        if (data && typeof data.error === "string") {
          message = data.error;
        }
      } catch { /* ignore */ }
      throw new Error(message);
    },
    [postZipEndpoint, qFromLoader, localExts],
  );

  const downloadAllBatches = useCallback(async () => {
    setExportError(null);
    if (localExts.length === 0) {
      setExportError("请至少选择一种要导出的文件后缀");
      return;
    }
    setExporting(true);
    try {
      const fd = new FormData();
      fd.set("intent", "plan");
      fd.set("extensions", JSON.stringify(localExts));
      fd.set("q", qFromLoader);
      const planRes = await postZipEndpoint(fd);
      const planText = await planRes.text();
      if (!planRes.ok) {
        let message = `计算分包失败 (HTTP ${planRes.status})`;
        try {
          const data = JSON.parse(planText);
          if (data && typeof data.error === "string") {
            message = data.error;
          }
        } catch { /* ignore */ }
        setExportError(message);
        return;
      }
      const { totalFiles, batchCount } = JSON.parse(planText);
      if (totalFiles === 0) {
        setExportError("没有符合当前条件的文件");
        return;
      }
      setPlanInfo({ totalFiles, batchCount });
      for (let i = 0; i < batchCount; i += 1) {
        await downloadOneBatch(i, batchCount);
      }
    } catch (err) {
      setExportError(err instanceof Error ? err.message : String(err));
    } finally {
      setExporting(false);
    }
  }, [downloadOneBatch, postZipEndpoint, qFromLoader, localExts]);

  const interactionLocked = exporting || busyNav;

  let exportSectionHeading = "导出";
  if (typeof matchedFileCount === "number") {
    exportSectionHeading = `导出（共 ${matchedFileCount} 个文件）`;
  }

  return (
    <s-page heading="商店文件导出">
      <ExportLoadingOverlay open={exporting} />
      <s-section heading="说明">
        <s-paragraph>
          按<strong>后缀多选</strong>与<strong>关键字</strong>（对应 Shopify 后台 Files
          的搜索语法）筛选；后缀匹配<strong>不区分大小写</strong>，ZIP
          内文件名中的扩展名与源 URL 一致。
        </s-paragraph>
        <s-paragraph>
          预览列表仅展示前 {PREVIEW_PAGE_SIZE}{" "}
          条匹配结果；<strong>导出会包含当前筛选下的全部匹配文件</strong>（最多{" "}
          {maxExportFiles} 个），按每包约{" "}
          <s-text type="strong">{rawBytesPerZipMb} MB</s-text>{" "}
          原始体积分包为多个 ZIP，请依次下载；大批量打包可能较慢，请勿关闭页面。
        </s-paragraph>
        {errors && (
          <s-box
            padding="base"
            borderRadius="base"
            background="critical-subdued"
          >
            <s-text type="strong">API 错误</s-text>
            <pre style={{ margin: "8px 0 0", fontSize: 12, overflow: "auto" }}>
              {JSON.stringify(errors, null, 2)}
            </pre>
          </s-box>
        )}
      </s-section>

      <s-section heading="关键字搜索">
        <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
          <input
            type="search"
            value={qInput}
            onChange={(e) => setQInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                applySearch();
              }
            }}
            placeholder="例如文件名片段、与后台 Files 搜索一致"
            disabled={interactionLocked}
            style={{ minWidth: 280, padding: "8px", flex: "1 1 200px" }}
          />
          <s-button
            variant="primary"
            onClick={applySearch}
            disabled={interactionLocked}
          >
            搜索
          </s-button>
        </div>
      </s-section>

      <s-section heading="导出后缀（按分组多选）">
        {EXTENSION_GROUPS.map((g) => (
          <div key={g.id} style={{ marginBottom: 16 }}>
            <s-text type="strong">{g.label}</s-text>
            <div
              style={{
                display: "flex",
                flexWrap: "wrap",
                gap: "12px",
                marginTop: 8,
              }}
            >
              {g.exts.map((ext) => (
                <label
                  key={ext}
                  style={{ display: "flex", gap: 6, alignItems: "center" }}
                >
                  <input
                    type="checkbox"
                    checked={localExts.includes(ext)}
                    onChange={() => toggleExt(ext)}
                    disabled={interactionLocked}
                  />
                  <span>.{ext}</span>
                </label>
              ))}
            </div>
          </div>
        ))}
      </s-section>

      <s-section heading={exportSectionHeading}>
        {exportError && (
          <div style={{ marginBottom: 12 }}>
            <s-box padding="base" borderRadius="base" background="critical-subdued">
              <s-text type="strong">错误</s-text>
              <pre
                style={{
                  margin: "8px 0 0",
                  fontSize: 12,
                  overflow: "auto",
                  whiteSpace: "pre-wrap",
                }}
              >
                {exportError}
              </pre>
            </s-box>
          </div>
        )}
        {planInfo && (
          <s-paragraph>
            当前条件约 <s-text type="strong">{planInfo.totalFiles}</s-text>{" "}
            个文件，分 <s-text type="strong">{planInfo.batchCount}</s-text>{" "}
            个 ZIP。请点击「下载全部 ZIP」或先「仅计算分包」再逐包下载（后续可扩展）。
          </s-paragraph>
        )}
        <s-stack direction="inline" gap="base">
          <s-button
            variant="primary"
            onClick={downloadAllBatches}
            disabled={interactionLocked || localExts.length === 0}
          >
            下载全部 ZIP（串行）
          </s-button>
          <s-button
            variant="secondary"
            onClick={runPlan}
            disabled={interactionLocked || localExts.length === 0}
          >
            仅计算分包
          </s-button>
        </s-stack>
      </s-section>

      <s-section heading="预览（可能不完整）">
        <s-paragraph>
          下列为当前关键字与后缀下预览；若条数少于总数，仍以导出为准。
        </s-paragraph>
        <div style={{ overflowX: "auto" }}>
          <table
            style={{ width: "100%", borderCollapse: "collapse", fontSize: 14 }}
          >
            <thead>
              <tr style={{ textAlign: "left", borderBottom: "1px solid #ddd" }}>
                <th style={{ padding: 8 }}>文件名</th>
                <th style={{ padding: 8 }}>后缀</th>
                <th style={{ padding: 8 }}>Alt</th>
              </tr>
            </thead>
            <tbody>
              {previewRows.map((row) => (
                <tr key={row.id} style={{ borderBottom: "1px solid #eee" }}>
                  <td style={{ padding: 8 }}>{row.name}</td>
                  <td style={{ padding: 8 }}>.{row.extLower}</td>
                  <td style={{ padding: 8 }}>{row.alt || "—"}</td>
                </tr>
              ))}
              {previewRows.length === 0 && (
                <tr>
                  <td colSpan={3} style={{ padding: 16 }}>
                    暂无匹配文件（可调整关键字或后缀）。
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </s-section>
    </s-page>
  );
}

export const headers = (headersArgs) => {
  return boundary.headers(headersArgs);
};
