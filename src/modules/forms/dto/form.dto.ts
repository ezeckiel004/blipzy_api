import {
  IsArray,
  IsBoolean,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';

export interface FormFieldOption {
  label: string;
  value: string;
}

export class FormFieldDto {
  @IsString()
  @IsNotEmpty()
  id!: string;

  @IsString()
  @IsNotEmpty()
  label!: string;

  @IsString()
  @IsNotEmpty()
  type!: string;

  @IsBoolean()
  @IsOptional()
  required?: boolean;

  @IsString()
  @IsOptional()
  placeholder?: string;

  @IsArray()
  @IsOptional()
  options?: string[];

  @IsString()
  @IsOptional()
  helpText?: string;

  @IsOptional()
  min?: number;

  @IsOptional()
  max?: number;

  @IsString()
  @IsOptional()
  accept?: string;
}

export type FormFieldDefinition = FormFieldDto;

export class CreateFormDto {
  @IsString({ message: 'Le titre du formulaire est requis' })
  @IsNotEmpty({ message: 'Le titre ne peut pas être vide' })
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

  @IsArray({ message: 'La configuration des champs doit être un tableau' })
  @IsNotEmpty({ message: 'Au moins un champ est requis dans le formulaire' })
  @ValidateNested({ each: true })
  @Type(() => FormFieldDto)
  fieldsConfig!: FormFieldDto[];

  @IsString()
  @IsOptional()
  submitButtonText?: string;

  @IsString()
  @IsOptional()
  successMessage?: string;

  @IsString()
  @IsOptional()
  redirectUrl?: string;

  @IsBoolean()
  @IsOptional()
  isPublished?: boolean;

  @IsBoolean()
  @IsOptional()
  isExamMode?: boolean;

  @IsOptional()
  timeLimitMinutes?: number;

  @IsOptional()
  maxViolations?: number;

  @IsBoolean()
  @IsOptional()
  blockCopyPaste?: boolean;
}

export class UpdateFormDto {
  @IsString()
  @IsOptional()
  title?: string;

  @IsString()
  @IsOptional()
  description?: string;

  @IsArray()
  @IsOptional()
  @ValidateNested({ each: true })
  @Type(() => FormFieldDto)
  fieldsConfig?: FormFieldDto[];

  @IsString()
  @IsOptional()
  submitButtonText?: string;

  @IsString()
  @IsOptional()
  successMessage?: string;

  @IsString()
  @IsOptional()
  redirectUrl?: string;

  @IsBoolean()
  @IsOptional()
  isPublished?: boolean;

  @IsBoolean()
  @IsOptional()
  isExamMode?: boolean;

  @IsOptional()
  timeLimitMinutes?: number;

  @IsOptional()
  maxViolations?: number;

  @IsBoolean()
  @IsOptional()
  blockCopyPaste?: boolean;
}

export class ExamViolationEventDto {
  @IsString()
  @IsOptional()
  type?: string;

  @IsString()
  @IsOptional()
  timestamp?: string;

  @IsString()
  @IsOptional()
  message?: string;
}

export class ExamMetricsDto {
  @IsOptional()
  tabSwitchCount?: number;

  @IsBoolean()
  @IsOptional()
  isDisqualified?: boolean;

  @IsOptional()
  durationSeconds?: number;

  @IsArray()
  @IsOptional()
  @ValidateNested({ each: true })
  @Type(() => ExamViolationEventDto)
  violations?: ExamViolationEventDto[];
}

export class SubmitFormDto {
  @IsNotEmpty({ message: 'Les données du formulaire sont requises' })
  data!: Record<string, any>;

  @IsOptional()
  @ValidateNested()
  @Type(() => ExamMetricsDto)
  examMetrics?: ExamMetricsDto;
}
