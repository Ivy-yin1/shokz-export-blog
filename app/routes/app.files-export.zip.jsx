import { redirect } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";

/**
 * 资源路由：POST 直接返回 zip，勿加 default UI。
 */
export { fileExportZipAction as action } from "../file-export-action.server.js";

export const loader = async () => redirect("/app/files-export");

export const headers = (headersArgs) => {
  return boundary.headers(headersArgs);
};
