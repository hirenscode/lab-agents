// --- ATOMIC LABS DESIGN TOKENS ---
// Single source of truth for all styling values
//
// Platform-neutral: this file backs @hirenscode/hexagon-ui's own `.`
// export (its web components import it via ../index.js) *and* its
// `./tokens` and `./native` subpath exports (src/tokens/index.js
// re-exports these names unchanged; src/native's own components import
// this file directly, as siblings under the same package -- see
// packages/design-system/package.json's "exports" map). Values are
// CSS-shaped (rem strings, box-shadow strings, cubic-bezier strings)
// because that's what the web export has always shipped; see
// unitConversion.js for the pieces (spacing/sizing/radii) that convert
// mechanically to RN's plain-number dp units without hand-rolling a
// parallel copy of the numbers.

import { mergeTokens, validateCustomConfig } from './mergeTokens.js';
import { transformPaletteConfig } from './paletteGenerator.js';

const geistSans = '"Geist Sans", system-ui, sans-serif';

// Default design tokens - can be overridden by customize-ui.js
const defaultDesignTokens = {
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
      neonCyan: '#00F5D4',
      auroraPurple: '#A78BFA',
      solarOrange: '#FB923C',
      quantumLime: '#A3E635',
      plasmaPink: '#EC4899',
      carbonGray: '#9CA3AF',
      white: '#FFFFFF',
      black: '#000000',
      success: '#10B981',
      error: '#EF4444',
      warning: '#F59E0B',
      info: '#3B82F6',
      cosmicBlue: '#6366F1',
      stellarPink: '#EC4899',
      galacticGold: '#FBBF24',
      brandStart: '#7867f6',
      brandEnd: '#4e41d3',
      brandHighlight: 'rgba(255, 255, 255, .3)',
    },
  },
  typography: {
    fonts: {
      heading: geistSans,
      body: geistSans,
      mono: 'ui-monospace, SFMono-Regular, Consolas, monospace',
    },
    sizes: {
      xs: '0.75rem',    // 12px
      sm: '0.875rem',   // 14px
      ui: '0.9375rem',   // 15px
      base: '1rem',     // 16px
      lg: '1.125rem',   // 18px
      xl: '1.25rem',    // 20px
      '2xl': '1.5rem',  // 24px
      '3xl': '1.875rem', // 30px
      '4xl': '2.25rem',  // 36px
      '5xl': '3rem',     // 48px
      '6xl': '3.75rem',  // 60px
      '7xl': '4.5rem',   // 72px
    },
    weights: {
      light: 300,
      regular: 400,
      medium: 500,
      semibold: 600,
      bold: 700,
      extrabold: 800,
    },
    lineHeights: {
      tight: 1.25,
      normal: 1.5,
      reading: 1.6,
      relaxed: 1.75,
    }
  },
  spacing: {
    '0': '0',
    '1': '0.25rem',   // 4px
    '2': '0.5rem',    // 8px
    '3': '0.75rem',   // 12px
    '4': '1rem',      // 16px
    '5': '1.25rem',   // 20px
    '6': '1.5rem',    // 24px
    '8': '2rem',      // 32px
    '10': '2.5rem',   // 40px
    '12': '3rem',     // 48px
    '16': '4rem',     // 64px
    '20': '5rem',     // 80px
    '24': '6rem',     // 96px
    '32': '8rem',     // 128px
  },
  shadows: {
    none: '0 0 #0000',
    soft: '0 4px 8px',
    medium: '0 8px 20px',
    hard: '0 12px 28px',
    inner: 'inset 0 2px 4px 0',
    dialog: '0 14px 44px',
  },
  animation: {
    duration: {
      fast: '150ms',
      normal: '300ms',
      slow: '500ms',
    },
    easing: {
      ease: 'cubic-bezier(0.4, 0, 0.2, 1)',
      easeIn: 'cubic-bezier(0.4, 0, 1, 1)',
      easeOut: 'cubic-bezier(0, 0, 0.2, 1)',
      easeInOut: 'cubic-bezier(0.4, 0, 0.2, 1)',
    },
  },
  borderRadius: {
    none: '0',
    sm: '0.25rem',    // 4px
    base: '0.5rem',   // 8px
    md: '0.75rem',    // 12px
    lg: '1rem',       // 16px
    xl: '1.5rem',     // 24px
    '2xl': '2rem',    // 32px
    full: '9999px',
  },
  components: {
    button: {
      paddingX: '1.5rem',
      paddingY: '0.75rem',
      fontWeight: 600,
      borderRadius: '0.5rem',
      minHeight: '44px',
    },
    card: {
      borderRadius: '14px',
      padding: '1.5rem',
    },
    avatar: {
      size: '2.5rem',     // 40px
      mediumSize: '4rem',  // 64px
      largeSize: '6rem',   // 96px
    },
    input: {
      borderRadius: '0.5rem',
      paddingX: '1rem',
      paddingY: '0.75rem',
    },
    modal: {
      borderRadius: '1.5rem',
      padding: '2rem',
    },
    dropdown: {
      borderRadius: '0.75rem',
      padding: '0.5rem',
    },
    tooltip: {
      borderRadius: '0.5rem',
      padding: '0.5rem 0.75rem',
    }
  }
};

// Function to create customized design tokens
export function createDesignTokens(customConfig = {}) {
  if (Object.keys(customConfig).length === 0) {
    return defaultDesignTokens;
  }

  // Transform palette if provided
  const transformedConfig = transformPaletteConfig(customConfig);

  // Validate the transformed config
  validateCustomConfig(transformedConfig);

  // Log success message
  if (customConfig.palette) {
    console.log('✓ Hexagon UI: Custom palette applied successfully');
  } else {
    console.log('✓ Hexagon UI: Custom configuration applied');
  }

  return mergeTokens(defaultDesignTokens, transformedConfig);
}

// Export default design tokens (without customization)
export const designTokens = defaultDesignTokens;

// Export the default tokens for reference
export { defaultDesignTokens };
