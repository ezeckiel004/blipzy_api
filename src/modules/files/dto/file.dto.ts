import {
  IsBoolean,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  Min,
} from 'class-validator';
import { Type } from 'class-transformer';

export interface UploadedFilePayload {
  fieldname: string;
  originalname: string;
  encoding: string;
  mimetype: string;
  size: number;
  buffer: Buffer;
}

export class UploadFileDto {
  @IsString()
  @IsOptional()
  title?: string;

  @IsString()
  @IsOptional()
  @Matches(/^[a-zA-Z0-9_-]+$/, {
    message: 'Le slug ne peut contenir que des lettres, chiffres, tirets et underscores',
  })
  slug?: string;

  @IsString()
  @IsOptional()
  password?: string;

  @IsNumber()
  @Min(1)
  @IsOptional()
  @Type(() => Number)
  expiresInDays?: number;

  @IsNumber()
  @Min(1)
  @IsOptional()
  @Type(() => Number)
  maxDownloads?: number;
}

export class UpdateFileDto {
  @IsString()
  @IsOptional()
  title?: string;

  @IsString()
  @IsOptional()
  password?: string;

  @IsString()
  @IsOptional()
  expiresAt?: string;

  @IsNumber()
  @Min(1)
  @IsOptional()
  @Type(() => Number)
  maxDownloads?: number;

  @IsBoolean()
  @IsOptional()
  isActive?: boolean;
}

export class VerifyFilePasswordDto {
  @IsString({ message: 'Le mot de passe est requis' })
  @IsNotEmpty({ message: 'Le mot de passe ne peut pas être vide' })
  password!: string;
}

export class UploadAlbumDto {
  @IsString()
  @IsNotEmpty({ message: 'Le titre de l’album est requis' })
  title!: string;

  @IsString()
  @IsOptional()
  description?: string;

  @IsString()
  @IsOptional()
  @Matches(/^[a-zA-Z0-9_-]+$/, {
    message: 'Le slug ne peut contenir que des lettres, chiffres, tirets et underscores',
  })
  slug?: string;

  @IsString()
  @IsOptional()
  password?: string;

  @IsNumber()
  @Min(1)
  @IsOptional()
  @Type(() => Number)
  expiresInDays?: number;

  @IsNumber()
  @Min(1)
  @IsOptional()
  @Type(() => Number)
  maxDownloads?: number;
}

export class UpdateAlbumDto {
  @IsString()
  @IsOptional()
  title?: string;

  @IsString()
  @IsOptional()
  description?: string;

  @IsString()
  @IsOptional()
  password?: string;

  @IsString()
  @IsOptional()
  expiresAt?: string;

  @IsNumber()
  @Min(1)
  @IsOptional()
  @Type(() => Number)
  maxDownloads?: number;

  @IsBoolean()
  @IsOptional()
  isActive?: boolean;
}

