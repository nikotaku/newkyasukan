/**
 * 依存ライブラリなしで作る2ページ以上のPDF（画像だけのレポート用）。
 *
 * 月次締めレポートは Canvas に描いたページを JPEG にして、そのまま PDF の各ページに貼る。
 * PDF の画像は /DCTDecode（JPEG）でそのまま入れられるので、再エンコードも追加ライブラリも要らない。
 *
 * ページの大きさは幅を A4（595.28pt）にそろえ、高さは画像の縦横比から決める。
 */

export interface PdfImagePage {
  /** JPEG のバイト列（canvas.toDataURL("image/jpeg") をデコードしたもの） */
  jpeg: Uint8Array;
  width: number;
  height: number;
}

const A4_WIDTH_PT = 595.28;

const encoder = new TextEncoder();

function ascii(text: string): Uint8Array {
  return encoder.encode(text);
}

function concat(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

/** PDF の文字列は UTF-16BE の16進で入れる（日本語のタイトル用） */
function pdfTextHex(text: string): string {
  let hex = "FEFF";
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    if (code > 0xffff) {
      const high = Math.floor((code - 0x10000) / 0x400) + 0xd800;
      const low = ((code - 0x10000) % 0x400) + 0xdc00;
      hex += high.toString(16).padStart(4, "0").toUpperCase();
      hex += low.toString(16).padStart(4, "0").toUpperCase();
    } else {
      hex += code.toString(16).padStart(4, "0").toUpperCase();
    }
  }
  return `<${hex}>`;
}

const round2 = (value: number) => Math.round(value * 100) / 100;

/** 1ページの画像を貼るPDFを作る。pages は1ページ目から順に渡す */
export function buildImagePdf(pages: PdfImagePage[], title = ""): Uint8Array {
  if (pages.length === 0) throw new Error("PDFにするページがありません");

  const chunks: Uint8Array[] = [];
  let length = 0;
  const offsets: number[] = [];
  const push = (part: Uint8Array | string) => {
    const bytes = typeof part === "string" ? ascii(part) : part;
    chunks.push(bytes);
    length += bytes.length;
  };
  const startObject = (id: number) => {
    offsets[id] = length;
    push(`${id} 0 obj\n`);
  };

  push("%PDF-1.4\n");

  // 1: カタログ / 2: ページツリー / 3〜: 各ページ（Page, Contents, Image の3つずつ）
  const pageObjectIds = pages.map((_, index) => 3 + index * 3);
  startObject(1);
  push("<< /Type /Catalog /Pages 2 0 R >>\nendobj\n");

  startObject(2);
  push(`<< /Type /Pages /Kids [${pageObjectIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pages.length} >>\nendobj\n`);

  pages.forEach((page, index) => {
    const pageId = 3 + index * 3;
    const contentId = pageId + 1;
    const imageId = pageId + 2;
    const pageWidth = A4_WIDTH_PT;
    const pageHeight = round2((A4_WIDTH_PT * page.height) / page.width);

    startObject(pageId);
    push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageWidth} ${pageHeight}] `
      + `/Resources << /XObject << /Im0 ${imageId} 0 R >> /ProcSet [/PDF /ImageC] >> `
      + `/Contents ${contentId} 0 R >>\nendobj\n`,
    );

    const content = `q\n${pageWidth} 0 0 ${pageHeight} 0 0 cm\n/Im0 Do\nQ\n`;
    startObject(contentId);
    push(`<< /Length ${content.length} >>\nstream\n${content}endstream\nendobj\n`);

    startObject(imageId);
    push(
      `<< /Type /XObject /Subtype /Image /Width ${page.width} /Height ${page.height} `
      + `/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${page.jpeg.length} >>\nstream\n`,
    );
    push(page.jpeg);
    push("\nendstream\nendobj\n");
  });

  const infoId = 3 + pages.length * 3;
  startObject(infoId);
  push(
    `<< /Title ${pdfTextHex(title || "月次締めレポート")} /Producer (newkyasukan) /Creator (newkyasukan) >>\nendobj\n`,
  );

  const xrefStart = length;
  let xref = `xref\n0 ${infoId + 1}\n0000000000 65535 f \n`;
  for (let id = 1; id <= infoId; id += 1) {
    xref += `${String(offsets[id] ?? 0).padStart(10, "0")} 00000 n \n`;
  }
  push(xref);
  push(`trailer\n<< /Size ${infoId + 1} /Root 1 0 R /Info ${infoId} 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`);

  return concat(chunks);
}

/** data URL（data:image/jpeg;base64,...）をバイト列にする */
export function dataUrlToBytes(dataUrl: string): Uint8Array {
  const base64 = dataUrl.slice(dataUrl.indexOf(",") + 1);
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}
