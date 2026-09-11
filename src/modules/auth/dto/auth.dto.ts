import { IsEmail, IsNotEmpty, IsOptional, IsString, MinLength } from 'class-validator';

export class RegisterDto {
  @IsEmail({}, { message: 'Veuillez renseigner une adresse email valide' })
  @IsNotEmpty({ message: "L'adresse email est requise" })
  email!: string;

  @IsString({ message: 'Le mot de passe doit être une chaîne de caractères' })
  @MinLength(8, { message: 'Le mot de passe doit contenir au moins 8 caractères' })
  password!: string;

  @IsString()
  @IsOptional()
  name?: string;
}

export class LoginDto {
  @IsEmail({}, { message: 'Veuillez renseigner une adresse email valide' })
  @IsNotEmpty({ message: "L'adresse email est requise" })
  email!: string;

  @IsString()
  @IsNotEmpty({ message: 'Le mot de passe est requis' })
  password!: string;
}

export class RefreshTokenDto {
  @IsString()
  @IsNotEmpty({ message: 'Le refresh token est requis' })
  refreshToken!: string;
}

export class VerifyEmailDto {
  @IsEmail({}, { message: 'Veuillez renseigner une adresse email valide' })
  @IsNotEmpty({ message: "L'adresse email est requise" })
  email!: string;

  @IsString({ message: 'Le code de vérification doit être une chaîne' })
  @IsNotEmpty({ message: 'Le code de vérification est requis' })
  code!: string;
}

export class ResendCodeDto {
  @IsEmail({}, { message: 'Veuillez renseigner une adresse email valide' })
  @IsNotEmpty({ message: "L'adresse email est requise" })
  email!: string;
}

