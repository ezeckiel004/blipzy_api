import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  UseGuards,
} from '@nestjs/common';
import { AdminService } from './admin.service.js';
import { UpdateUserPlanDto, UpdateUserRoleDto } from './dto/admin.dto.js';
import { CurrentUser } from '../../common/decorators/auth.decorator.js';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard.js';

@UseGuards(JwtAuthGuard)
@Controller('admin')
export class AdminController {
  constructor(private readonly adminService: AdminService) {}

  /**
   * Lister tous les utilisateurs
   */
  @Get('users')
  async getAllUsers(@CurrentUser('id') callerId: string) {
    return await this.adminService.getAllUsers(callerId);
  }

  /**
   * Modifier le plan d'un utilisateur (ex: FREE -> STARTER ou PRO)
   */
  @Patch('users/:id/plan')
  async updateUserPlan(
    @CurrentUser('id') callerId: string,
    @Param('id') targetUserId: string,
    @Body() dto: UpdateUserPlanDto,
  ) {
    return await this.adminService.updateUserPlan(callerId, targetUserId, dto);
  }

  /**
   * Modifier le rôle d'un utilisateur
   */
  @Patch('users/:id/role')
  async updateUserRole(
    @CurrentUser('id') callerId: string,
    @Param('id') targetUserId: string,
    @Body() dto: UpdateUserRoleDto,
  ) {
    return await this.adminService.updateUserRole(callerId, targetUserId, dto);
  }

  /**
   * Supprimer un utilisateur
   */
  @Delete('users/:id')
  async deleteUser(
    @CurrentUser('id') callerId: string,
    @Param('id') targetUserId: string,
  ) {
    return await this.adminService.deleteUser(callerId, targetUserId);
  }
}
