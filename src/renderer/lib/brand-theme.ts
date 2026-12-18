import { theme, type ThemeConfig } from "antd";

/** Shared desktop and browser brand. Dark mode preserves the monochrome palette. */
export function brandTheme(dark = false): ThemeConfig {
  const primary = dark ? "#2dd4bf" : "#0f766e";
  const primaryText = dark ? "#062d2a" : "#ffffff";
  const primarySoft = dark ? "rgba(45, 212, 191, 0.12)" : "#e9f8f5";
  const surface = dark ? "#1a1d21" : "#ffffff";
  const control = dark ? "#202328" : "#f1f3f5";
  const line = dark ? "#30343a" : "#e3e6e9";
  const text = dark ? "#e7e9ec" : "#1a1a1a";
  const muted = dark ? "#9ca3aa" : "#6b7280";

  return {
    algorithm: dark ? theme.darkAlgorithm : theme.defaultAlgorithm,
    token: {
      colorPrimary: primary,
      colorLink: primary,
      colorBgContainer: dark ? "#1a1a1a" : "#ffffff",
      colorBgElevated: dark ? "#242424" : "#ffffff",
      colorBgLayout: dark ? "#141414" : "#f5f5f5",
      colorBorder: line,
      colorText: text,
      colorTextSecondary: muted,
      controlItemBgActive: dark ? "rgba(255,255,255,0.08)" : "rgba(0,0,0,0.04)",
      controlItemBgActiveHover: dark ? "rgba(255,255,255,0.12)" : "rgba(0,0,0,0.06)",
      borderRadius: 8,
      controlHeight: 32,
      controlHeightSM: 28,
      controlHeightLG: 36,
      fontFamily: '"Noto Sans SC", "Segoe UI Variable Text", "Microsoft YaHei UI", "Segoe UI", sans-serif',
      fontSize: 14,
      fontSizeSM: 12,
      fontSizeLG: 16,
      lineHeight: 1.5,
      fontWeightStrong: 600,
    },
    components: {
      Button: {
        fontWeight: 500,
        primaryColor: primaryText,
        primaryShadow: "none",
        defaultShadow: "none",
        dangerShadow: "none",
        defaultBg: surface,
        defaultColor: text,
        defaultBorderColor: line,
        defaultHoverBg: control,
        defaultHoverColor: text,
        defaultHoverBorderColor: dark ? "#4a5057" : "#cfd5db",
        defaultActiveBg: control,
        defaultActiveColor: text,
        defaultActiveBorderColor: primary,
        contentFontSize: 13,
        contentFontSizeSM: 12,
      },
      Input: {
        activeBorderColor: primary,
        hoverBorderColor: dark ? "#4a5057" : "#cfd5db",
        activeShadow: dark ? "0 0 0 2px rgba(45, 212, 191, 0.16)" : "0 0 0 2px rgba(15, 118, 110, 0.12)",
      },
      Select: {
        optionSelectedBg: primarySoft,
        optionSelectedColor: text,
        optionActiveBg: control,
      },
      Segmented: {
        trackBg: control,
        trackPadding: 2,
        itemColor: muted,
        itemHoverColor: text,
        itemHoverBg: dark ? "#282c31" : "#e8ebee",
        itemActiveBg: dark ? "#30353b" : "#ffffff",
        itemSelectedBg: surface,
        itemSelectedColor: text,
      },
      Table: { rowHoverBg: dark ? "rgba(255,255,255,0.03)" : "rgba(0,0,0,0.015)" },
    },
  };
}
