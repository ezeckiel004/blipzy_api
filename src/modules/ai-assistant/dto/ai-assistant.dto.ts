import { IsEnum, IsNotEmpty, IsOptional, IsString } from 'class-validator';

export enum AiGenerationMode {
  AUTO = 'auto',
  FORM = 'form',
  QR = 'qr',
  LINK = 'link',
}

export class GenerateAiDto {
  @IsString()
  @IsNotEmpty({ message: 'Le prompt est requis.' })
  prompt: string;

  @IsEnum(AiGenerationMode)
  @IsOptional()
  mode?: AiGenerationMode = AiGenerationMode.AUTO;

  @IsString()
  @IsOptional()
  language?: string;

  @IsOptional()
  context?: Record<string, any>;
}
