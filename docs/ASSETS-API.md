# 图片原图与预览图契约

日期：2026-10-12。本批为上一批冻结后的新增代码，应单独验收。Vite 与 Fastify 共用接口。所有接口要求当前工作空间会话；成员和管理员均可上传与读取本工作空间图片。

## 最小前端契约

- `POST /api/assets`，JSON `{dataUrl:string}` → `200 {asset:Asset}`。dataUrl 是 PNG、JPEG 或 WebP 原图。相同原图重复调用复用结果。
- `GET /api/assets/:id` → `{asset:Asset}`。
- `GET /api/assets/:id/original` → 原始图片字节。
- `GET /api/assets/:id/preview` → 纠正方向、等比缩放后的 PNG 预览图。

```ts
type Asset = {
  id: string;
  mime: 'image/png' | 'image/jpeg' | 'image/webp';
  size: number;
  sha256: string;
  width: number; // 原图编码尺寸，未改变原图
  height: number;
  originalUrl: string;
  preview: {
    mime: 'image/png';
    width: number;
    height: number;
    size: number;
    sha256: string;
    version: string;
    url: string;
  };
};
```

上传成功后，前端可用 asset.preview.url 展示图片。Data 中 image 与图片 Extra.value 继续保留原 dataUrl。前端不能用预览字节替换原图。现有 POST PDF 输入和历史 PDF 不变，渲染器本批不改。

## 标准化与存储

单图原字节上限 10 MiB；上传 JSON 上限 14 MiB。解码确认真实格式，限制 40,000,000 像素，拒绝动画/多帧、损坏或类型不匹配的图片。预览应用 EXIF 方向，最长边不超过 1600 像素，不放大小图，等比缩放，保留透明度，移除 EXIF 等元数据。预览编码为 PNG。

数据库保留原图 bytea 与 SHA-256，另存版本化预览 bytea、尺寸及 SHA-256。保存草稿时也会标准化其中的原图；新旧 Data 不增加字段，不改原图字节。旧资产若尚无预览，读取或重复上传时补建预览，不重写原图，也不修改历史 PDF。

原图与当前预览在 PostgreSQL 中备份恢复。preview.version 包含标准化规则、Sharp 与 libvips 版本。后续标准化规则升级应增加 preview.version，保留已有预览版本。资产 id 沿用既有 dataUrl 哈希，不接受客户端指定工作空间。

格式错误/解码失败 400；无会话 401；跨站写入 403；无本空间资产 404；超限 413；非 JSON 415；处理繁忙 429；数据库或标准化服务不可用 503。错误为 `{error:string}`。没有远程图片 URL 抓取或自动图片翻译。

旧资产损坏时，预览生成返回 400，原始字节仍可按原图地址取回。原图读取不依赖预览生成成功。

实现依据：[Sharp 方向处理](https://sharp.pixelplumbing.com/api-operation/)及[等比缩放](https://sharp.pixelplumbing.com/api-resize/)。验收以本批实际像素和字节检查为准。
