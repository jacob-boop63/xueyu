import { describe, expect, it } from "vitest";
import sharp from "sharp";
import { scanDocument } from "../modules/files/scan.js";
import { buildTestApp, multipartBody, registerUser } from "./helpers.js";

/** 生成一张“深色桌面 + 斜放白纸（带条纹模拟文字）”的合成照片 */
async function makeSyntheticPhoto(): Promise<Buffer> {
  const W = 1000;
  const H = 800;
  const lines: string[] = [];
  for (let i = 0; i < 8; i++) {
    lines.push(`<rect x="190" y="${160 + i * 46}" width="${420 - (i % 3) * 60}" height="14" rx="3" fill="#2b2b2b"/>`);
  }
  const svg = `<svg width="${W}" height="${H}" xmlns="http://www.w3.org/2000/svg">
    <rect width="100%" height="100%" fill="#33373d"/>
    <g transform="rotate(-8 500 400)">
      <rect x="150" y="90" width="700" height="620" fill="#f4f2ec"/>
      ${lines.join("")}
    </g>
  </svg>`;
  return sharp(Buffer.from(svg)).jpeg({ quality: 85 }).toBuffer();
}

describe("文档扫描预处理 scanDocument", () => {
  it("能检测斜放纸页并透视裁切成近似纸页尺寸，输出灰度增强 JPEG", async () => {
    const photo = await makeSyntheticPhoto();
    const res = await scanDocument(photo, { autoCrop: true, enhance: true });

    expect(res.cropped).toBe(true);
    expect(res.cropQuad).not.toBeNull();
    // 纸页 700x620（比例约 1.13），裁切后长宽比应接近
    const ratio = res.width / res.height;
    expect(ratio).toBeGreaterThan(1.0);
    expect(ratio).toBeLessThan(1.3);
    // 输出是合法灰度 JPEG，且没有把深色桌面带进来（四角应偏亮）
    const meta = await sharp(res.buffer).metadata();
    expect(meta.format).toBe("jpeg");
    // 扫描件应为灰度观感：R/G/B 通道均值基本一致（JPEG 编码可能仍按 3 通道存储）
    const stats = await sharp(res.buffer).stats();
    expect(Math.abs(stats.channels[0]!.mean - stats.channels[1]!.mean)).toBeLessThan(3);
    expect(Math.abs(stats.channels[1]!.mean - stats.channels[2]!.mean)).toBeLessThan(3);
    // 主体应为亮底（白纸），深色桌面已被裁掉：平均亮度应明显偏高
    expect(stats.channels[0]!.mean).toBeGreaterThan(160);
    // 处理耗时合理（CI 上宽松些）
    expect(res.durationMs).toBeLessThan(10_000);
  });

  it("整张纯白（无可裁纸页）时安全降级：不裁切、不报错", async () => {
    const white = await sharp({ create: { width: 400, height: 300, channels: 3, background: "#ffffff" } })
      .jpeg()
      .toBuffer();
    const res = await scanDocument(white, {});
    expect(res.cropped).toBe(false);
    expect(res.width).toBe(400);
    expect(res.height).toBe(300);
  });

  it("rotate=90 会顺时针旋转（宽高互换）；enhance=false 保留彩色", async () => {
    const photo = await makeSyntheticPhoto();
    const res = await scanDocument(photo, { rotate: 90, autoCrop: false, enhance: false });
    expect(res.cropped).toBe(false);
    expect(res.width).toBe(800);
    expect(res.height).toBe(1000);
    const meta = await sharp(res.buffer).metadata();
    expect(meta.space).toBe("srgb");
  });

  it("损坏/非图片字节抛出明确错误", async () => {
    await expect(scanDocument(Buffer.from("not-an-image"))).rejects.toThrow();
  });
});

describe("POST /api/v1/files/:id/scan（路由）", () => {
  it("上传原图 → 扫描 → 返回新 fileId（增强图）并可读取；未登录 401、越权 404", async () => {
    const app = await buildTestApp();
    try {
      const { token } = await registerUser(app, "scan@example.com");
      const { token: otherToken } = await registerUser(app, "scan-other@example.com");
      const auth = { authorization: `Bearer ${token}` };

      const photo = await makeSyntheticPhoto();
      const { boundary, body } = multipartBody("p.jpg", "image/jpeg", photo);
      const up = await app.inject({
        method: "POST",
        url: "/api/v1/files/direct",
        headers: { ...auth, "content-type": `multipart/form-data; boundary=${boundary}` },
        payload: body,
      });
      expect(up.statusCode).toBe(200);
      const origId = up.json().data.id as string;

      // 未登录 401
      const noAuth = await app.inject({ method: "POST", url: `/api/v1/files/${origId}/scan`, payload: {} });
      expect(noAuth.statusCode).toBe(401);
      // 越权 404
      const other = await app.inject({
        method: "POST",
        url: `/api/v1/files/${origId}/scan`,
        headers: { authorization: `Bearer ${otherToken}` },
        payload: {},
      });
      expect(other.statusCode).toBe(404);

      // 正常扫描
      const res = await app.inject({ method: "POST", url: `/api/v1/files/${origId}/scan`, headers: auth, payload: {} });
      expect(res.statusCode).toBe(200);
      const data = res.json().data as { fileId: string; width: number; height: number; cropped: boolean };
      expect(data.fileId).toBeTruthy();
      expect(data.fileId).not.toBe(origId);
      expect(data.cropped).toBe(true);
      expect(data.width).toBeGreaterThan(300);

      // 新文件可读回（签名 URL 能取到）
      const urlRes = await app.inject({ method: "GET", url: `/api/v1/files/${data.fileId}/url`, headers: auth });
      expect(urlRes.statusCode).toBe(200);
    } finally {
      await app.close();
    }
  });
});
