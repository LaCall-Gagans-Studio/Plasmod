// 白・黒の切り替え。自動ならスマホの設定に合わせる。選んだものはこの端末に覚える。
// 最初の描画の前に index.html の小さいスクリプトが同じ決め方で data-theme を付ける（白→黒のちらつきを出さない）
import { useEffect, useState } from "react";

export type ThemePref = "auto" | "light" | "dark";
const KEY = "gh-theme";
// テスト（DOM なし）で読み込んでも落ちないように、matchMedia が無いときは「白」扱い
const dark: Pick<MediaQueryList, "matches" | "addEventListener"> =
  typeof matchMedia === "function" ? matchMedia("(prefers-color-scheme: dark)") : { matches: false, addEventListener: () => {} };

export function themePref(): ThemePref {
  try {
    const v = localStorage.getItem(KEY);
    return v === "light" || v === "dark" ? v : "auto";
  } catch {
    return "auto";
  }
}

export function applyTheme(pref = themePref()) {
  const isDark = pref === "dark" || (pref === "auto" && dark.matches);
  document.documentElement.dataset.theme = isDark ? "dark" : "light";
  for (const m of document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')) {
    m.content = lookPref() === "new" ? (isDark ? "#050608" : "#F3F7FC") : isDark ? "#0D0D0F" : "#F7F6F2";
    m.removeAttribute("media");
  }
}

dark.addEventListener("change", () => applyTheme());

export function useTheme(): [ThemePref, (p: ThemePref) => void] {
  const [pref, setPref] = useState(themePref);
  useEffect(() => applyTheme(pref), [pref]);
  return [
    pref,
    (p) => {
      try {
        if (p === "auto") localStorage.removeItem(KEY);
        else localStorage.setItem(KEY, p);
      } catch {
        /* 覚えられないときも、今の画面には効かせる */
      }
      setPref(p);
    },
  ];
}

// 見た目の版。新版＝Hermes Desktop 風（白×青・角ばった形）、旧版＝これまでの生成り×ライム。
// 最初の描画の前に theme-init.js が同じ決め方で data-look を付ける。既定は旧版（Moss）
export type LookPref = "new" | "old";
const LOOK_KEY = "gh-look";

export function lookPref(): LookPref {
  try {
    return localStorage.getItem(LOOK_KEY) === "new" ? "new" : "old";
  } catch {
    return "old";
  }
}

/** いま新版か（描き分けが要る部品用。data-look を見る） */
export const isNewLook = () => typeof document !== "undefined" && document.documentElement.dataset.look === "new";

export function applyLook(pref = lookPref()) {
  document.documentElement.dataset.look = pref;
  applyTheme();
}

export function useLook(): [LookPref, (p: LookPref) => void] {
  const [pref, setPref] = useState(lookPref);
  // 切り替えは同じ画面のほかの部品（プロフィールカードなど）にも知らせる
  useEffect(() => {
    const on = () => setPref(lookPref());
    addEventListener("gh-look", on);
    return () => removeEventListener("gh-look", on);
  }, []);
  return [
    pref,
    (p) => {
      try {
        localStorage.setItem(LOOK_KEY, p);
      } catch {
        /* 覚えられないときも、今の画面には効かせる */
      }
      applyLook(p);
      setPref(p);
      dispatchEvent(new Event("gh-look"));
    },
  ];
}
