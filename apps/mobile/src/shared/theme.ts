/** 学屿设计 token（统一颜色/间距/字号，页面只引用这里的常量） */
export const colors = {
  bg: "#F7F8FA",
  surface: "#FFFFFF",
  primary: "#2F6BFF",
  primaryPressed: "#1F55D8",
  text: "#1A1F2B",
  textSecondary: "#6B7280",
  textTertiary: "#9CA3AF",
  border: "#E5E7EB",
  danger: "#EF4444",
  success: "#10B981",
  warning: "#F59E0B",
  mask: "rgba(17,24,39,0.55)",
} as const;

export const spacing = { xs: 4, sm: 8, md: 12, lg: 16, xl: 24, xxl: 32 } as const;

export const radius = { sm: 8, md: 12, lg: 16, full: 999 } as const;

export const fontSize = { xs: 12, sm: 14, md: 16, lg: 18, xl: 22, xxl: 28 } as const;
