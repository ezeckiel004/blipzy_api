import {
  IsBoolean,
  IsEnum,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
} from 'class-validator';
import { QrCodeType, QrDotStyle, QrCornerStyle } from '@prisma/client';

export class CreateQrCodeDto {
  @IsString({ message: 'Le titre est requis' })
  @IsNotEmpty({ message: 'Le titre ne peut pas etre vide' })
  title!: string;

  @IsEnum(QrCodeType, { message: 'Type de QR code non valide' })
  @IsOptional()
  type?: QrCodeType = QrCodeType.URL;

  @IsString({ message: 'Le contenu brut ou la configuration est requise' })
  @IsNotEmpty({ message: 'Le contenu ne peut pas etre vide' })
  content!: string;

  @IsString()
  @IsOptional()
  destinationUrl?: string;

  @IsBoolean()
  @IsOptional()
  isDynamic?: boolean = true;

  @IsString()
  @IsOptional()
  @Matches(/^[a-zA-Z0-9_-]+$/, {
    message: 'Le slug ne peut contenir que des lettres, chiffres, tirets et underscores',
  })
  slug?: string;

  @IsString()
  @IsOptional()
  foreground?: string = '#080B12';

  @IsString()
  @IsOptional()
  background?: string = '#FFFFFF';

  @IsEnum(QrDotStyle)
  @IsOptional()
  dotStyle?: QrDotStyle = QrDotStyle.SQUARE;

  @IsEnum(QrCornerStyle)
  @IsOptional()
  cornerStyle?: QrCornerStyle = QrCornerStyle.SQUARE;

  @IsString()
  @IsOptional()
  logoUrl?: string;

  @IsString()
  @IsOptional()
  errorCorrection?: string = 'M';

  @IsString()
  @IsOptional()
  password?: string;
}

export class UpdateQrCodeDto {
  @IsString()
  @IsOptional()
  title?: string;

  @IsString()
  @IsOptional()
  slug?: string;

  @IsString()
  @IsOptional()
  content?: string;

  @IsString()
  @IsOptional()
  destinationUrl?: string;

  @IsBoolean()
  @IsOptional()
  isActive?: boolean;

  @IsString()
  @IsOptional()
  foreground?: string;

  @IsString()
  @IsOptional()
  background?: string;

  @IsEnum(QrDotStyle)
  @IsOptional()
  dotStyle?: QrDotStyle;

  @IsEnum(QrCornerStyle)
  @IsOptional()
  cornerStyle?: QrCornerStyle;

  @IsString()
  @IsOptional()
  logoUrl?: string;

  @IsString()
  @IsOptional()
  errorCorrection?: string;

  @IsString()
  @IsOptional()
  password?: string;
}

export class VerifyQrPasswordDto {
  @IsString({ message: 'Le mot de passe est requis' })
  @IsNotEmpty({ message: 'Le mot de passe ne peut pas etre vide' })
  password!: string;
}
