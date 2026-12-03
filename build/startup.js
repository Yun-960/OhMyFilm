const locale = new URLSearchParams(location.search).get("locale") ?? navigator.language;
if (locale.toLowerCase().startsWith("zh")) {
  document.documentElement.lang = "zh-CN";
  document.querySelector("#studio-title").textContent = "AI 电影工作室";
  document.querySelector("#status").textContent = "正在打开工作室";
}
