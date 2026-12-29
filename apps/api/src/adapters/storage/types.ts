/** 对象存储适配器接口：本地 MinIO 与生产云 OSS/S3 共用，Provider 可替换 */
export interface StorageAdapter {
  /** 适配器名称（日志/健康检查显示，不含密钥） */
  readonly name: string;
  /** 健康检查：bucket 是否存在/可访问 */
  healthy(): Promise<boolean>;
  /**
   * 生成预签名上传 URL（PUT）。
   * @param key 对象 key（不含 bucket）
   * @param contentType 内容类型（必须与上传时 Content-Type 一致，否则签名失败）
   */
  presignPut(key: string, contentType: string, expiresInSec: number): Promise<string>;
  /** 生成预签名读取 URL（GET），用于临时给移动端/OCR 提供图片 */
  presignGet(key: string, expiresInSec: number): Promise<string>;
  /** 服务端上传（multipart 直传路径用；也用于导出文件写入） */
  putObject(key: string, body: Buffer, contentType: string): Promise<void>;
  /** 服务端下载（OCR/AI 读取图片字节） */
  getObject(key: string): Promise<Buffer>;
  /** 删除对象 */
  deleteObject(key: string): Promise<void>;
  /** 服务端复制（复制原图到导出等场景可选） */
  copyObject?(sourceKey: string, destKey: string): Promise<void>;
}
