import { IsNotEmpty, IsString, IsIn } from 'class-validator';

export class UpdateUserPlanDto {
  @IsString({ message: 'Le nom du plan est requis' })
  @IsNotEmpty()
  @IsIn(['FREE', 'STARTER', 'PRO'], {
    message: 'Le plan doit être FREE, STARTER ou PRO',
  })
  plan!: 'FREE' | 'STARTER' | 'PRO';
}

export class UpdateUserRoleDto {
  @IsString({ message: 'Le rôle est requis' })
  @IsNotEmpty()
  @IsIn(['USER', 'ADMIN'], {
    message: 'Le rôle doit être USER ou ADMIN',
  })
  role!: 'USER' | 'ADMIN';
}
