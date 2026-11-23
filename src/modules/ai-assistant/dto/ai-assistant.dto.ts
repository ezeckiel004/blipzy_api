import { IsArray, IsEnum, IsNotEmpty, IsOptional, IsString } from 'class-validator';

export enum AiGenerationMode {
  AUTO = 'auto',
  CHAT = 'chat',
  FORM = 'form',
  QR = 'qr',
  LINK = 'link',
}

export interface ChatHistoryMessage {
  role: 'user' | 'assistant';
  content: string;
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

  @IsArray()
  @IsOptional()
  history?: ChatHistoryMessage[];

  @IsOptional()
  context?: Record<string, any>;
}
