// 持ち主が選んだアクセント色から、読める色を作る（WCAG のコントラスト比）。

/** 明るい表示と暗い表示の下地（base.css の surface の 3 色） */
export const SURFACES = {
  light: ["#fff8ef", "#f8ecdd", "#efdfcb"],
  dark: ["#2a201b", "#342822", "#43342b"],
};

const channels = (hex: string) => [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16));

function luminance(hex: string): number {
  const [r, g, b] = channels(hex).map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

export function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
}

/** 色の上に置く文字の色（明るい色には濃い文字）。白も濃い茶も 4.5 に届かない中間の色では黒 */
export function readableOn(hex: string): string {
  const best = contrast("#ffffff", hex) >= contrast("#1c130d", hex) ? "#ffffff" : "#1c130d";
  return contrast(best, hex) >= 4.5 ? best : "#000000";
}

/** 下地の全部で 4.5 以上になるまで、色を黒（暗い表示では白）に寄せる。文字・枠に使う */
export function inkFor(accent: string, theme: keyof typeof SURFACES): string {
  const toward = theme === "light" ? 0 : 255;
  for (let step = 0; step <= 20; step++) {
    const mixed = channels(accent)
      .map((v) => Math.round(v + (toward - v) * (step / 20)).toString(16).padStart(2, "0"))
      .join("");
    const color = `#${mixed}`;
    if (SURFACES[theme].every((surface) => contrast(color, surface) >= 4.5)) return color;
  }
  return theme === "light" ? "#000000" : "#ffffff";
}
