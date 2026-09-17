import { IsEmail, IsNotEmpty, IsOptional, IsString, Matches } from 'class-validator';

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
  customDomain?: string;

  @IsString()
  @IsOptional()
  logoUrl?: string;

  @IsString()
  @IsOptional()
  brandColor?: string;

  @IsOptional()
  removeBranding?: boolean;

  @IsOptional()
  hideBranding?: boolean;

  @IsString()
  @IsOptional()
  footerText?: string;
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
