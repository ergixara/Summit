import { createContext, useContext } from "react";

export type Theme = "light" | "dark";
export const AppearanceContext = createContext<{
  theme: Theme;
  setTheme: (theme: Theme) => void;
  date: string;
  setDate: (date: string) => void;
}>({ theme: "light", setTheme: () => {}, date: "", setDate: () => {} });

export const useAppearance = () => useContext(AppearanceContext);
