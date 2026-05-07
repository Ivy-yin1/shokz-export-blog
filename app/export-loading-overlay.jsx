import { useEffect } from "react";

const SPINNER_SHEET_ID = "export-loading-overlay-keyframes";

function ensureKeyframes () {
  if (typeof document === "undefined") {
    return;
  }
  if (document.getElementById(SPINNER_SHEET_ID)) {
    return;
  }
  const style = document.createElement("style");
  style.id = SPINNER_SHEET_ID;
  style.textContent = `
    @keyframes exportLoadingSpin {
      to { transform: rotate(360deg); }
    }
  `;
  document.head.appendChild(style);
}

/**
 * 导出/打包进行时全屏遮罩，提示勿中断。
 * @param {{ open: boolean }} props
 */
export function ExportLoadingOverlay ({ open }) {
  useEffect(() => {
    if (open) {
      ensureKeyframes();
    }
  }, [open]);

  useEffect(() => {
    if (!open) {
      return undefined;
    }
    const onBeforeUnload = (event) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [open]);

  useEffect(() => {
    if (!open) {
      return undefined;
    }
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prev;
    };
  }, [open]);

  if (!open) {
    return null;
  }

  return (
    <div
      role="status"
      aria-live="polite"
      aria-busy="true"
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 100000,
        background: "rgba(32, 34, 35, 0.5)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: 16,
      }}
    >
      <div
        style={{
          background: "#fff",
          borderRadius: 12,
          padding: "26px 24px",
          maxWidth: 440,
          width: "100%",
          boxShadow: "0 4px 20px rgba(0, 0, 0, 0.22)",
        }}
      >
        <div
          style={{
            width: 44,
            height: 44,
            margin: "0 auto 16px",
            border: "3px solid #dfe3e8",
            borderTopColor: "#202223",
            borderRadius: "50%",
            animation: "exportLoadingSpin 0.75s linear infinite",
          }}
        />
        <h2 style={{ margin: "0 0 10px", fontSize: 17, fontWeight: 600, color: "#202223", textAlign: "center" }}>
          正在导出
        </h2>
        <p style={{ margin: "0 0 10px", fontSize: 14, lineHeight: 1.55, color: "#444", textAlign: "center" }}>
          请勿<strong style={{ color: "#202223" }}>关闭或刷新</strong>本页面，否则可能导致导出失败或文件不完整。
        </p>
        <p style={{ margin: 0, fontSize: 13, lineHeight: 1.55, color: "#6d7175", textAlign: "center" }}>
          可暂时切换到<strong style={{ color: "#444" }}>其他浏览器标签</strong>，但请不要关闭本标签页。若在
          Shopify 后台内<strong style={{ color: "#444" }}>离开本应用</strong>（打开其他菜单），嵌入页可能被卸载，导出也会中断，建议留在本页直到完成。
        </p>
      </div>
    </div>
  );
}
