import { useAppBridge } from "@shopify/app-bridge-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useLoaderData, useSearchParams } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { authenticate } from "../shopify.server";
import { ExportLoadingOverlay } from "../export-loading-overlay.jsx";
import { buildArticlesSearchQuery, countArticlesMatchingSearch } from "../article-export.server.js";
import {
  DEFAULT_EXPORT_FIELD_KEYS,
  EXPORT_FIELD_DEFS,
  MAX_EXPORT_ARTICLES,
} from "../article-export-fields.js";

const PREVIEW_PAGE_SIZE = 30;

/** 避免嵌套后台里 navigation 长时间非 idle 导致整页控件误禁用 */
function createInitialSelectedFields () {
  /** @type {Record<string, boolean>} */
  const map = {};
  for (const d of EXPORT_FIELD_DEFS) {
    map[d.key] = DEFAULT_EXPORT_FIELD_KEYS.includes(d.key);
  }
  return map;
}

export const loader = async ({ request }) => {
  const { admin } = await authenticate.admin(request);
  const url = new URL(request.url);
  const blogGid = url.searchParams.get("blog") ?? "";
  const searchQuery = buildArticlesSearchQuery(blogGid || null);

  const [response, matchedArticleCount] = await Promise.all([
    admin.graphql(
      `#graphql
      query ExportPageData($blogsFirst: Int!, $previewFirst: Int!, $query: String) {
        blogs(first: $blogsFirst) {
          nodes {
            id
            title
            handle
          }
        }
        articles(first: $previewFirst, query: $query) {
          pageInfo {
            hasNextPage
          }
          edges {
            node {
              id
              title
              handle
              publishedAt
              blog {
                title
                handle
              }
            }
          }
        }
      }`,
      {
        variables: {
          blogsFirst: 50,
          previewFirst: PREVIEW_PAGE_SIZE,
          query: searchQuery,
        },
      },
    ),
    countArticlesMatchingSearch(admin, searchQuery).catch(() => undefined),
  ]);

  const json = await response.json();
  const errors = json.errors;
  const blogs = json.data?.blogs?.nodes ?? [];
  const articleEdges = json.data?.articles?.edges ?? [];
  const previewArticles = articleEdges.map((e) => ({
    id: e.node.id,
    title: e.node.title,
    handle: e.node.handle,
    publishedAt: e.node.publishedAt,
    blogTitle: e.node.blog?.title ?? "",
    blogHandle: e.node.blog?.handle ?? "",
  }));
  const previewHasMore = Boolean(json.data?.articles?.pageInfo?.hasNextPage);

  return {
    blogs,
    previewArticles,
    previewHasMore,
    blogGid,
    errors: errors ?? null,
    matchedArticleCount:
      errors?.length ? undefined : matchedArticleCount,
  };
};

export default function Index () {
  const shopify = useAppBridge();
  const {
    blogs,
    previewArticles,
    previewHasMore,
    blogGid,
    errors,
    matchedArticleCount,
  } = useLoaderData();
  const [, setSearchParams] = useSearchParams();

  const [selectedFields, setSelectedFields] = useState(createInitialSelectedFields);

  /** 用数组存勾选 id，避免 Set 在部分环境下触发更新异常 */
  const [selectedArticleIds, setSelectedArticleIds] = useState(() => []);
  const [exportError, setExportError] = useState(null);

  useEffect(() => {
    setSelectedArticleIds([]);
  }, [blogGid]);

  const toggleField = useCallback((key) => {
    setSelectedFields((prev) => ({ ...prev, [key]: !prev[key] }));
  }, []);

  const selectAllFields = useCallback((on) => {
    setSelectedFields(
      Object.fromEntries(EXPORT_FIELD_DEFS.map((d) => [d.key, on])),
    );
  }, []);

  const toggleArticle = useCallback((id) => {
    setSelectedArticleIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    );
  }, []);

  const selectAllPreview = useCallback(() => {
    setSelectedArticleIds(previewArticles.map((a) => a.id));
  }, [previewArticles]);

  const clearPreviewSelection = useCallback(() => {
    setSelectedArticleIds([]);
  }, []);

  const fieldKeysChosen = useMemo(() => {
    const keys = EXPORT_FIELD_DEFS.filter((d) => selectedFields[d.key] === true).map(
      (d) => d.key,
    );
    return keys;
  }, [selectedFields]);

  const [exporting, setExporting] = useState(false);

  const runExport = useCallback(
    async (exportMode) => {
      if (fieldKeysChosen.length === 0) {
        return;
      }
      setExporting(true);
      setExportError(null);
      try {
        await shopify.ready;
        const token = await shopify.idToken();

        const fd = new FormData();
        fd.set("intent", "export");
        fd.set("exportMode", exportMode);
        fd.set("fields", JSON.stringify(fieldKeysChosen));
        fd.set("blogId", blogGid ?? "");
        fd.set("selectedIds", JSON.stringify(selectedArticleIds));

        const res = await fetch("/app/export", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${token}`,
          },
          body: fd,
          credentials: "same-origin",
          redirect: "manual",
        });

        if (res.status >= 300 && res.status < 400) {
          const loc = res.headers.get("Location") ?? "";
          const locSuffix = loc.length > 0 ? ` → ${loc}` : "";
          setExportError(`导出请求被重定向 (${res.status}${locSuffix})，请刷新 App 后再试。`);
          return;
        }

        const ct = res.headers.get("Content-Type") ?? "";
        if (ct.includes("spreadsheetml")) {
          const blob = await res.blob();
          const blobUrl = URL.createObjectURL(blob);
          const a = document.createElement("a");
          a.href = blobUrl;
          const cd = res.headers.get("Content-Disposition");
          const m = cd?.match(/filename="([^"]+)"/);
          a.download = m?.[1] ?? "articles-export.xlsx";
          document.body.appendChild(a);
          a.click();
          a.remove();
          URL.revokeObjectURL(blobUrl);
        } else {
          const text = await res.text();
          let message = `导出失败 (HTTP ${res.status})`;
          try {
            const data = JSON.parse(text);
            if (data && typeof data.error === "string") {
              message = data.error;
            }
          } catch {
            if (text.length > 0 && text.length < 500) {
              message = text;
            }
          }
          setExportError(message);
        }
      } catch (err) {
        setExportError(err instanceof Error ? err.message : String(err));
      } finally {
        setExporting(false);
      }
    },
    [blogGid, fieldKeysChosen, selectedArticleIds, shopify],
  );

  /** 仅在客户端导出请求进行中锁定；勿用 useNavigation() 锁定（嵌入式 iframe 里 state 可能长期非 idle） */
  const interactionLocked = exporting;

  let exportSectionHeading = "导出";
  if (typeof matchedArticleCount === "number") {
    exportSectionHeading = `导出（共 ${matchedArticleCount} 篇）`;
  }

  return (
    <s-page heading="博客文章导出">
      <ExportLoadingOverlay open={exporting} />
      <s-section heading="说明">
        <s-paragraph>
          导出对象为 <s-text type="strong">Article（博文）</s-text>，一行一篇。权限：{" "}
          <s-text type="strong">read_content</s-text>。
          单次最多拉取 {MAX_EXPORT_ARTICLES} 篇；超出部分不会出现在文件中。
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

      <s-section heading="筛选 Blog（可选）">
        <s-paragraph>
          选择后，「导出全部」与下方预览仅包含该 Blog 下的文章；不选则包含全店所有博文。
        </s-paragraph>
        <select
          value={blogGid}
          onChange={(e) => {
            const v = e.target.value;
            setSearchParams(
              (prev) => {
                const next = new URLSearchParams(prev);
                if (!v) {
                  next.delete("blog");
                } else {
                  next.set("blog", v);
                }
                return next;
              },
              { replace: true },
            );
          }}
          disabled={interactionLocked}
          style={{ minWidth: 240, padding: "8px" }}
        >
          <option value="">全部 Blog</option>
          {blogs.map((b) => (
            <option key={b.id} value={b.id}>
              {b.title} ({b.handle})
            </option>
          ))}
        </select>
      </s-section>

      <s-section heading="导出列（勾选要出现在 Excel 中的字段，至少一列）">
        <s-stack direction="inline" gap="base">
          <s-button
            variant="tertiary"
            onClick={() => selectAllFields(true)}
            disabled={interactionLocked}
          >
            全选列
          </s-button>
          <s-button
            variant="tertiary"
            onClick={() => selectAllFields(false)}
            disabled={interactionLocked}
          >
            清空列
          </s-button>
        </s-stack>
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fill, minmax(120px, 1fr))",
            gap: "8px",
            marginTop: "12px",
          }}
        >
          {EXPORT_FIELD_DEFS.map((d) => (
            <label key={d.key} style={{ display: "flex", gap: "8px", alignItems: "center" }}>
              <input
                type="checkbox"
                checked={selectedFields[d.key]}
                onChange={() => toggleField(d.key)}
                disabled={interactionLocked}
              />
              <span>{d.label}</span>
            </label>
          ))}
        </div>
      </s-section>

      <s-section heading={exportSectionHeading}>
        {exportError && (
          <div style={{ marginBottom: 12 }}>
            <s-box padding="base" borderRadius="base" background="critical-subdued">
              <s-text type="strong">导出失败</s-text>
              <pre style={{ margin: "8px 0 0", fontSize: 12, overflow: "auto", whiteSpace: "pre-wrap" }}>
                {exportError}
              </pre>
            </s-box>
          </div>
        )}
        <div style={{ display: "flex", flexWrap: "wrap", gap: "12px", alignItems: "center", marginBottom: "8px" }}>
          <button
            type="button"
            onClick={() => runExport("all")}
            disabled={interactionLocked || fieldKeysChosen.length === 0}
            style={{
              padding: "4px 10px",
              fontSize: 13,
              fontWeight: 600,
              cursor:
                interactionLocked || fieldKeysChosen.length === 0 ? "not-allowed" : "pointer",
              opacity: interactionLocked || fieldKeysChosen.length === 0 ? 0.55 : 1,
              borderRadius: 4,
              border: "1px solid #202223",
              background: "#202223",
              color: "#fff",
            }}
          >
            {interactionLocked ? "正在导出…" : "导出全部符合条件"}
          </button>
          <button
            type="button"
            onClick={() => runExport("selected")}
            disabled={
              interactionLocked ||
              fieldKeysChosen.length === 0 ||
              selectedArticleIds.length === 0
            }
            style={{
              padding: "4px 10px",
              fontSize: 13,
              fontWeight: 600,
              cursor:
                interactionLocked ||
                  fieldKeysChosen.length === 0 ||
                  selectedArticleIds.length === 0
                  ? "not-allowed"
                  : "pointer",
              opacity:
                interactionLocked ||
                  fieldKeysChosen.length === 0 ||
                  selectedArticleIds.length === 0
                  ? 0.55
                  : 1,
              borderRadius: 4,
              border: "1px solid #babfc3",
              background: "#fff",
              color: "#202223",
            }}
          >
            {interactionLocked ? "正在导出…" : "仅导出已勾选"}
          </button>
        </div>
        <s-paragraph>
          <s-text tone="subdued" style={{ fontSize: 12 }}>
            「导出全部符合条件」：按上方 Blog 下拉筛选，在服务端分页拉取全部文章（最多 {MAX_EXPORT_ARTICLES}{" "}
            篇）。<br />「仅导出已勾选」：必须在下方文章预览中勾选，若没有勾选文章，该按钮会保持禁用。
          </s-text>
        </s-paragraph>
      </s-section>

      <s-section heading="文章预览（仅前若干条，用于勾选；导出全部时仍会在服务端拉取全部符合条件）">
        {previewHasMore && (
          <s-paragraph>
            <s-text tone="subdued">
              还有更多文章未在下方列表显示；使用「导出全部符合条件」可导出全部。
            </s-text>
          </s-paragraph>
        )}
        <s-stack direction="inline" gap="base">
          <s-button
            variant="tertiary"
            onClick={selectAllPreview}
            disabled={interactionLocked || previewArticles.length === 0}
          >
            全选本页预览
          </s-button>
          <s-button variant="tertiary" onClick={clearPreviewSelection} disabled={interactionLocked}>
            清空勾选
          </s-button>
        </s-stack>
        <div style={{ overflowX: "auto", marginTop: "12px" }}>
          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 14 }}>
            <thead>
              <tr style={{ textAlign: "left", borderBottom: "1px solid #ddd" }}>
                <th style={{ padding: 8 }} />
                <th style={{ padding: 8 }}>标题</th>
                <th style={{ padding: 8 }}>Blog</th>
                <th style={{ padding: 8 }}>发布时间</th>
              </tr>
            </thead>
            <tbody>
              {previewArticles.map((a) => (
                <tr key={a.id} style={{ borderBottom: "1px solid #eee" }}>
                  <td style={{ padding: 8 }}>
                    <input
                      type="checkbox"
                      checked={selectedArticleIds.includes(a.id)}
                      onChange={() => toggleArticle(a.id)}
                      disabled={interactionLocked}
                    />
                  </td>
                  <td style={{ padding: 8 }}>{a.title}</td>
                  <td style={{ padding: 8 }}>
                    {a.blogTitle}{" "}
                    <span style={{ color: "#666" }}>({a.blogHandle})</span>
                  </td>
                  <td style={{ padding: 8 }}>
                    {a.publishedAt ? new Date(a.publishedAt).toLocaleString() : "—"}
                  </td>
                </tr>
              ))}
              {previewArticles.length === 0 && (
                <tr>
                  <td colSpan={4} style={{ padding: 16 }}>
                    暂无文章（请确认店铺已有博文或放宽 Blog 筛选）。
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </s-section>

      <s-section slot="aside" heading="资源">
        <s-unordered-list>
          <s-list-item>
            <s-link
              href="https://shopify.dev/docs/api/admin-graphql/latest/queries/articles"
              target="_blank"
            >
              articles 查询
            </s-link>
          </s-list-item>
          <s-list-item>
            <s-link href="/app/files-export">商店文件导出</s-link>
          </s-list-item>
        </s-unordered-list>
      </s-section>
    </s-page>
  );
}

export const headers = (headersArgs) => {
  return boundary.headers(headersArgs);
};
