import { createDesignTokens } from "@hirenscode/hexagon-ui/tokens";

const geistSans = '"Geist Sans", system-ui, sans-serif';

export const themeOverrides = {
  colors: {
    dark: {
      base: '#141624',
      cardBg: '#1d2032',
      surfaceSubtle: '#252941',
      textPrimary: '#f0f1fb',
      textSecondary: '#b5bbd2',
      shadow: 'rgba(0, 0, 0, .20)',
      border: '#353952',
      borderStrong: '#505670',
      inputBg: '#1d2032',
      primary: '#6759e7',
      primaryText: '#c7bdff',
      primarySurface: '#323059',
      focusRing: '#c7bdff',
      success: '#233f37',
      successText: '#a0e6c1',
      error: '#462932',
      errorText: '#ffc2c9',
      errorBorder: '#704151',
      warning: '#4d3d2e',
      warningText: '#f8d494',
      info: '#283953',
      infoText: '#b4d4ff',
      neutral: '#32374d',
      neutralText: '#c5cce4',
    },
    light: {
      base: '#f6f7fa',
      cardBg: '#ffffff',
      surfaceSubtle: '#f9f9fc',
      textPrimary: '#181a2e',
      textSecondary: '#5c6478',
      shadow: 'rgba(36, 36, 77, .075)',
      border: '#e2e5ee',
      borderStrong: '#d3d7e4',
      inputBg: '#ffffff',
      primary: '#5146d9',
      primaryText: '#4e42cf',
      primarySurface: '#edeaff',
      focusRing: '#4e42cf',
      success: '#e6f6ee',
      successText: '#166249',
      error: '#fff2f3',
      errorText: '#a52a38',
      errorBorder: '#f0c8cd',
      warning: '#fff2d5',
      warningText: '#84530a',
      info: '#eaf2ff',
      infoText: '#224d93',
      neutral: '#eff1f6',
      neutralText: '#4d556b',
    },
    accent: {
      primary: '#5146d9',
      brandStart: '#7867f6',
      brandEnd: '#4e41d3',
      brandHighlight: 'rgba(255, 255, 255, .3)',
    },
  },
  typography: {
    fonts: { heading: geistSans, body: geistSans, mono: "ui-monospace, SFMono-Regular, Consolas, monospace" },
    sizes: { ui: "0.9375rem" },
    lineHeights: { reading: 1.6 },
  },
  components: {
    card: { padding: "1.25rem", borderRadius: "0.875rem" },
  },
};

export const consoleTokens = createDesignTokens(themeOverrides);

export function themeVariables(tokens, theme) {
  const colors = tokens.colors[theme];
  const { accent } = tokens.colors;
  const { fonts, sizes, weights, lineHeights } = tokens.typography;
  const variables = {
    "--bg": colors.base,
    "--surface": colors.cardBg,
    "--surface-2": colors.surfaceSubtle,
    "--text": colors.textPrimary,
    "--muted": colors.textSecondary,
    "--line": colors.border,
    "--line-strong": colors.borderStrong,
    "--input-bg": colors.inputBg,
    "--accent": colors.primary,
    "--accent-text": colors.primaryText,
    "--accent-soft": colors.primarySurface,
    "--focus-ring": colors.focusRing,
    "--red": colors.errorText,
    "--red-surface": colors.error,
    "--red-line": colors.errorBorder,
    "--neutral-surface": colors.neutral,
    "--brand-start": accent.brandStart,
    "--brand-end": accent.brandEnd,
    "--brand-highlight": accent.brandHighlight,
    "--brand-mark": accent.white,
  };
  for (const [group, values] of Object.entries({
    "font": fonts,
    "font-size": sizes,
    "font-weight": weights,
    "line-height": lineHeights,
  })) {
    for (const [name, value] of Object.entries(values)) variables[`--${group}-${name}`] = value;
  }
  return variables;
}
