import { Injectable, Logger } from '@nestjs/common';
import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  DeleteObjectCommand,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import * as fs from 'fs';
import * as path from 'path';
import { Readable } from 'stream';

@Injectable()
export class R2StorageService {
  private readonly logger = new Logger(R2StorageService.name);
  private s3Client: S3Client | null = null;
  private bucketName: string;
  private isR2Configured = false;
  private localStorageDir: string;

  constructor() {
    const accountId = process.env.CLOUDFLARE_R2_ACCOUNT_ID?.trim();
    const accessKeyId = process.env.CLOUDFLARE_R2_ACCESS_KEY_ID?.trim();
    const secretAccessKey = process.env.CLOUDFLARE_R2_SECRET_ACCESS_KEY?.trim();
    this.bucketName = process.env.CLOUDFLARE_R2_BUCKET_NAME?.trim() || 'blipzy-files';
    this.localStorageDir = path.resolve(process.cwd(), 'uploads');

    if (accountId && accessKeyId && secretAccessKey) {
      this.s3Client = new S3Client({
        region: 'auto',
        endpoint: `https://${accountId}.r2.cloudflarestorage.com`,
        credentials: {
          accessKeyId,
          secretAccessKey,
        },
      });
      this.isR2Configured = true;
      this.logger.log(`Cloudflare R2 configuré avec succès sur le bucket « ${this.bucketName} »`);
    } else {
      this.logger.warn(
        `Cloudflare R2 non configuré (variables manquantes dans .env). Fallback activé sur stockage local (${this.localStorageDir})`,
      );
      if (!fs.existsSync(this.localStorageDir)) {
        fs.mkdirSync(this.localStorageDir, { recursive: true });
      }
    }
  }

  async uploadFile(key: string, buffer: Buffer, mimeType: string): Promise<{ key: string; publicUrl?: string }> {
    if (this.isR2Configured && this.s3Client) {
      await this.s3Client.send(
        new PutObjectCommand({
          Bucket: this.bucketName,
          Key: key,
          Body: buffer,
          ContentType: mimeType,
        }),
      );

      const publicBaseUrl = process.env.CLOUDFLARE_R2_PUBLIC_URL?.trim();
      const publicUrl = publicBaseUrl ? `${publicBaseUrl.replace(/\/$/, '')}/${key}` : undefined;

      return { key, publicUrl };
    }

    // Fallback local storage
    const targetPath = path.join(this.localStorageDir, key);
    const parentDir = path.dirname(targetPath);
    if (!fs.existsSync(parentDir)) {
      fs.mkdirSync(parentDir, { recursive: true });
    }
    await fs.promises.writeFile(targetPath, buffer);
    return { key };
  }

  async getPresignedDownloadUrl(
    key: string,
    originalName: string,
    expiresIn = 3600,
    disposition: 'attachment' | 'inline' = 'attachment',
  ): Promise<string | null> {
    if (this.isR2Configured && this.s3Client) {
      const command = new GetObjectCommand({
        Bucket: this.bucketName,
        Key: key,
        ResponseContentDisposition: `${disposition}; filename="${encodeURIComponent(originalName)}"`,
      });
      return await getSignedUrl(this.s3Client, command, { expiresIn });
    }
    return null;
  }

  async getFileStream(key: string): Promise<{
    stream: Readable;
    contentLength?: number;
    contentType?: string;
  }> {
    if (this.isR2Configured && this.s3Client) {
      const response = await this.s3Client.send(
        new GetObjectCommand({
          Bucket: this.bucketName,
          Key: key,
        }),
      );

      return {
        stream: response.Body as Readable,
        contentLength: response.ContentLength,
        contentType: response.ContentType,
      };
    }

    // Fallback local storage
    const targetPath = path.join(this.localStorageDir, key);
    if (!fs.existsSync(targetPath)) {
      throw new Error('Fichier introuvable sur le stockage local.');
    }

    const stat = await fs.promises.stat(targetPath);
    const stream = fs.createReadStream(targetPath);

    return {
      stream,
      contentLength: stat.size,
    };
  }

  async deleteFile(key: string): Promise<void> {
    if (this.isR2Configured && this.s3Client) {
      try {
        await this.s3Client.send(
          new DeleteObjectCommand({
            Bucket: this.bucketName,
            Key: key,
          }),
        );
      } catch (err) {
        this.logger.error(`Erreur suppression R2 (${key}):`, err);
      }
      return;
    }

    // Fallback local storage
    const targetPath = path.join(this.localStorageDir, key);
    if (fs.existsSync(targetPath)) {
      await fs.promises.unlink(targetPath).catch(() => {});
    }
  }
}
