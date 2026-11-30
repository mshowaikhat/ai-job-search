// One switching mechanism: data-theme on <html>, following the system setting until Settings offers a choice.
export function followSystemTheme() {
  const media = matchMedia("(prefers-color-scheme: dark)");
  const apply = () => {
    document.documentElement.dataset.theme = media.matches ? "dark" : "light";
  };
  apply();
  media.addEventListener("change", apply);
}
