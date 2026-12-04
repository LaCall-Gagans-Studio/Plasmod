// 最初の描画の前にテーマと見た目の版（新版・旧版）を決めて、白→黒のちらつきを出さない（theme.ts と同じ決め方）
try {
  var t = localStorage.getItem("gh-theme");
  document.documentElement.dataset.theme = t === "dark" || (t !== "light" && matchMedia("(prefers-color-scheme: dark)").matches) ? "dark" : "light";
} catch (e) {
  document.documentElement.dataset.theme = matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}
try {
  document.documentElement.dataset.look = localStorage.getItem("gh-look") === "new" ? "new" : "old";
} catch (e) {
  document.documentElement.dataset.look = "old";
}
