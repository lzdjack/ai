// 发给模型的图（docs/06 §17.1 第 17 条）：转正、缩小、换格式都在工作线程里做，原图不动。
import { createNodePiImages } from '@earendil-works/pi-durable/images/pi-images/node';

export interface FittedImage {
  /** base64 */
  data: string;
  mimeType: string;
}

let images: ReturnType<typeof createNodePiImages> | undefined;

/** 缩到长边不超过 `side` 像素、base64 不超过 `maxBytes` 字节；认不出或缩不下来是 undefined */
export async function fitImage(
  bytes: Uint8Array,
  mimeType: string,
  o: { side: number; maxBytes: number },
): Promise<FittedImage | undefined> {
  images ??= createNodePiImages();
  const r = await (
    await images
  ).prepare(bytes, mimeType, { maxWidth: o.side, maxHeight: o.side, maxBytes: o.maxBytes });
  return r && { data: r.data, mimeType: r.mimeType };
}
