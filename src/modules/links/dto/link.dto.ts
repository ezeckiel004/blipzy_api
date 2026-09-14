import {
  IsBoolean,
  IsDateString,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUrl,
  Matches,
  Min,
} from 'class-validator';

export class CreateLinkDto {
  @IsUrl({}, { message: "L'URL d'origine doit être valide (ex: https://monsite.com)" })
  @IsNotEmpty({ message: "L'URL d'origine est requise" })
  originalUrl!: string;

  @IsString({ message: 'Le titre doit être une chaîne' })
  @IsOptional()
  title?: string;

  @IsString({ message: 'Le slug doit être une chaîne' })
  @IsOptional()
  @Matches(/^[a-zA-Z0-9_-]+$/, {
    message: 'Le slug ne peut contenir que des lettres, chiffres, tirets et underscores',
  })
  slug?: string;

  @IsDateString({}, { message: "La date d'expiration doit être valide" })
  @IsOptional()
  expiresAt?: string;

  @IsInt({ message: 'Le nombre maximum de clics doit être un entier' })
  @Min(1, { message: 'Le nombre de clics doit être au moins 1' })
  @IsOptional()
  maxClicks?: number;

  @IsString()
  @IsOptional()
  password?: string;

  @IsString()
  @IsOptional()
  utmSource?: string;

  @IsString()
  @IsOptional()
  utmMedium?: string;

  @IsString()
  @IsOptional()
  utmCampaign?: string;
}

export class UpdateLinkDto {
  @IsUrl({}, { message: "L'URL d'origine doit être valide" })
  @IsOptional()
  originalUrl?: string;

  @IsString({ message: 'Le titre doit être une chaîne' })
  @IsOptional()
  title?: string;

  @IsString({ message: 'Le slug doit être une chaîne' })
  @IsOptional()
  @Matches(/^[a-zA-Z0-9_-]+$/, {
    message: 'Le slug ne peut contenir que des lettres, chiffres, tirets et underscores',
  })
  slug?: string;

  @IsBoolean()
  @IsOptional()
  isActive?: boolean;

  @IsDateString()
  @IsOptional()
  expiresAt?: string | null;

  @IsInt()
  @IsOptional()
  maxClicks?: number | null;

  @IsString()
  @IsOptional()
  password?: string | null;

  @IsString()
  @IsOptional()
  utmSource?: string | null;

  @IsString()
  @IsOptional()
  utmMedium?: string | null;

  @IsString()
  @IsOptional()
  utmCampaign?: string | null;
}
