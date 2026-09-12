import {
  IsArray,
  IsBoolean,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
} from 'class-validator';

export interface FormFieldOption {
  label: string;
  value: string;
}

export interface FormFieldDefinition {
  id: string;
  label: string;
  type: 'text' | 'textarea' | 'email' | 'phone' | 'select' | 'radio' | 'checkbox' | 'file';
  required?: boolean;
  placeholder?: string;
  options?: string[]; // pour select ou radio
  helpText?: string;
}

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
  fieldsConfig!: FormFieldDefinition[];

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
  fieldsConfig?: FormFieldDefinition[];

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
}

export class SubmitFormDto {
  @IsNotEmpty({ message: 'Les données du formulaire sont requises' })
  data!: Record<string, any>;
}
