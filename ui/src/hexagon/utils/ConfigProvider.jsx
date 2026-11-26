import React, { createContext, useContext, useLayoutEffect } from "react";
import { designTokens } from "../tokens/designTokens.js";
import { themeVariables } from "../tokens/themeVariables.js";
import "../fonts/fonts.css";

const Context = createContext(null);

export function ConfigProvider({ children, theme }) {
  useLayoutEffect(() => {
    const root = document.documentElement;
    root.style.colorScheme = theme;
    for (const [name, value] of Object.entries(themeVariables(designTokens, theme))) {
      root.style.setProperty(name, value);
    }
    document.querySelector('meta[name="theme-color"]')?.setAttribute("content", designTokens.colors[theme].base);
  }, [theme]);

  return <Context.Provider value={{ theme, designTokens }}>{children}</Context.Provider>;
}

export const useDesignTokens = () => useContext(Context);
