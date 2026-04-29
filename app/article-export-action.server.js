import { authenticate } from "./shopify.server.js";
import {
  buildArticlesSearchQuery,
  buildArticlesWorkbookBuffer,
  fetchAllArticlesForExport,
  fetchArticlesByIds,
  fetchStorefrontOrigin,
} from "./article-export.server.js";

/** POST /app/export — 独立路由，避免对 /app 文档 POST 在 RR7 下返回 405 */
export async function articleExportAction({ request }) {
  const { admin, session } = await authenticate.admin(request);
  const formData = await request.formData();
  const intent = formData.get("intent");
  if (intent !== "export") {
    return Response.json({ error: "无效操作" }, { status: 400 });
  }

  const exportMode = String(formData.get("exportMode") ?? "");
  const blogId = String(formData.get("blogId") ?? "");
  let fieldKeys;
  try {
    fieldKeys = JSON.parse(String(formData.get("fields") ?? "[]"));
  } catch {
    return Response.json({ error: "fields 格式无效" }, { status: 400 });
  }
  if (!Array.isArray(fieldKeys) || fieldKeys.length === 0) {
    return Response.json({ error: "请至少选择一个导出字段" }, { status: 400 });
  }

  const searchQuery = buildArticlesSearchQuery(blogId || null);

  try {
    const storefrontOrigin =
      (await fetchStorefrontOrigin(admin)) || `https://${session.shop}`;
    let articles;
    if (exportMode === "all") {
      articles = await fetchAllArticlesForExport(admin, { searchQuery, storefrontOrigin });
    } else if (exportMode === "selected") {
      let selectedIds;
      try {
        selectedIds = JSON.parse(String(formData.get("selectedIds") ?? "[]"));
      } catch {
        return Response.json({ error: "selectedIds 格式无效" }, { status: 400 });
      }
      if (!Array.isArray(selectedIds) || selectedIds.length === 0) {
        return Response.json(
          { error: "请至少勾选一篇文章，或改用「导出全部符合条件」" },
          { status: 400 },
        );
      }
      articles = await fetchArticlesByIds(admin, selectedIds, { storefrontOrigin });
    } else {
      return Response.json({ error: "exportMode 无效" }, { status: 400 });
    }

    const buffer = await buildArticlesWorkbookBuffer(articles, fieldKeys);

    const shopSlug = session.shop.replace(/\.myshopify\.com$/, "").replace(/\./g, "-");
    const fname = `articles-${shopSlug}-${new Date().toISOString().slice(0, 10)}.xlsx`;

    return new Response(buffer, {
      status: 200,
      headers: {
        "Content-Type":
          "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": `attachment; filename="${encodeURIComponent(fname)}"`,
      },
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return Response.json({ error: message }, { status: 500 });
  }
}
