// 告知バナーの文字の書体（Google Fonts）。バナーを作る画面を開いたときだけ読み、描く前に使う文字の分を読み終えるのを待つ。
const FONT_CSS =
  "https://fonts.googleapis.com/css2?family=Great+Vibes&family=Playfair+Display:ital,wght@0,600;1,700&family=Shippori+Mincho+B1:wght@700;800&display=swap";

let cssPromise: Promise<void> | null = null;

function loadCss() {
  cssPromise ??= new Promise<void>((resolve) => {
    if (document.querySelector("link[data-shift-banner-fonts]")) return resolve();
    const link = document.createElement("link");
    link.rel = "stylesheet";
    link.href = FONT_CSS;
    link.dataset.shiftBannerFonts = "1";
    link.onload = () => resolve();
    link.onerror = () => resolve();
    document.head.appendChild(link);
  });
  return cssPromise;
}

/** バナーに使う文字の書体を読み込む（8秒で打ち切り。読めなくても代わりの書体で描く） */
export async function loadBannerFonts(texts: string[]) {
  await loadCss();
  const sample = texts.join("") || "あ";
  const loads = Promise.all([
    document.fonts.load(`800 100px "Shippori Mincho B1"`, sample),
    document.fonts.load(`700 100px "Shippori Mincho B1"`, sample),
    document.fonts.load(`400 100px "Great Vibes"`, sample.replace(/[^A-Za-z&\s]/g, "") || "A"),
    document.fonts.load(`italic 700 100px "Playfair Display"`, "0123456789/"),
    document.fonts.load(`600 100px "Playfair Display"`, "0123456789:-"),
  ]).catch(() => undefined);
  await Promise.race([loads, new Promise((resolve) => setTimeout(resolve, 8000))]);
}
