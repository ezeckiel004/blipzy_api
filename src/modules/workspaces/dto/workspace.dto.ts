import { IsEmail, IsNotEmpty, IsOptional, IsString, Matches, ValidateIf } from 'class-validator';

export class UpdateWorkspaceDto {
  @IsString({ message: "Le nom de l'espace de travail doit être une chaîne" })
  @IsOptional()
  name?: string;

  @IsString({ message: "Le slug de l'espace doit être une chaîne" })
  @IsOptional()
  @Matches(/^[a-z0-9-]+$/, {
    message: 'Le slug ne peut contenir que des lettres minuscules, chiffres et tirets',
  })
  slug?: string;

  @IsString()
  @IsOptional()
  @ValidateIf((o, v) => v !== null && v !== undefined)
  customDomain?: string | null;

  @IsString()
  @IsOptional()
  @ValidateIf((o, v) => v !== null && v !== undefined)
  logoUrl?: string | null;

  @IsString()
  @IsOptional()
  @ValidateIf((o, v) => v !== null && v !== undefined)
  brandColor?: string | null;

  @IsOptional()
  removeBranding?: boolean;

  @IsOptional()
  hideBranding?: boolean;

  @IsString()
  @IsOptional()
  @ValidateIf((o, v) => v !== null && v !== undefined)
  footerText?: string | null;
}

export class InviteMemberDto {
  @IsEmail({}, { message: 'Une adresse email valide est requise' })
  @IsNotEmpty({ message: "L'adresse email est requise" })
  email!: string;

  @IsString()
  @IsOptional()
  name?: string;

  @IsString()
  @IsNotEmpty({ message: 'Le rôle est requis (ADMIN, EDITOR, VIEWER)' })
  role!: 'ADMIN' | 'EDITOR' | 'VIEWER';
}

export class UpdateMemberRoleDto {
  @IsString()
  @IsNotEmpty({ message: 'Le rôle est requis' })
  role!: 'ADMIN' | 'EDITOR' | 'VIEWER';
}
