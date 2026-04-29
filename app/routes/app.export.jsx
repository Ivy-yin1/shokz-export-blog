import { redirect } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";

/**
 * 资源路由：不得有 default export UI，否则 RR7 会对 POST 走文档渲染并把 action 返回值塞进 HTML（xlsx 二进制会变成页面里的 actionData）。
 * 无 Component 时走 generateResourceResponse，POST 直接得到 attachment Response。
 */
export { articleExportAction as action } from "../article-export-action.server.js";

export const loader = async () => redirect("/app");

export const headers = (headersArgs) => {
  return boundary.headers(headersArgs);
};
