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
