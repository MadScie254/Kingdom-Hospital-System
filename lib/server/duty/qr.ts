import qrcode from "qrcode-generator";

/** A QR code as an SVG path, one unit for each module, with runs of dark modules joined. */
export function qrPath(text: string): { size: number; path: string } {
  const qr = qrcode(0, "M");
  qr.addData(text);
  qr.make();
  const size = qr.getModuleCount();
  let path = "";
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if (!qr.isDark(r, c)) continue;
      let w = 1;
      while (c + w < size && qr.isDark(r, c + w)) w++;
      path += `M${c} ${r}h${w}v1h-${w}z`;
      c += w - 1;
    }
  }
  return { size, path };
}
