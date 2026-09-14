import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import { WorkspacesService } from './workspaces.service.js';
import { InviteMemberDto, UpdateMemberRoleDto, UpdateWorkspaceDto } from './dto/workspace.dto.js';
import { CurrentUser, Public } from '../../common/decorators/auth.decorator.js';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard.js';

@UseGuards(JwtAuthGuard)
@Controller('workspaces')
export class WorkspacesController {
  constructor(private readonly workspacesService: WorkspacesService) {}

  /**
   * Consulter un espace de travail public par son slug
   */
  @Public()
  @Get('public/:slug')
  async getPublicWorkspace(@Param('slug') slug: string) {
    return await this.workspacesService.getPublicWorkspaceBySlug(slug);
  }

  /**
   * Récupérer les données de l'espace de travail actif de l'utilisateur
   */
  @Get('current')
  async getCurrentWorkspace(@CurrentUser('id') userId: string) {
    return await this.workspacesService.getCurrentWorkspace(userId);
  }

  /**
   * Mettre à jour les paramètres de l'espace (Nom, Slug, Domaine personnalisé selon plan)
   */
  @Patch('current')
  async updateCurrentWorkspace(
    @CurrentUser('id') userId: string,
    @Body() dto: UpdateWorkspaceDto,
  ) {
    return await this.workspacesService.updateCurrentWorkspace(userId, dto);
  }

  /**
   * Inviter un collaborateur (contrôlé par les quotas du plan : Free/Starter=0, Pro=1 invité, Business=3 sièges)
   */
  @Post('current/members')
  @HttpCode(HttpStatus.CREATED)
  async inviteMember(
    @CurrentUser('id') userId: string,
    @Body() dto: InviteMemberDto,
  ) {
    return await this.workspacesService.inviteMember(userId, dto);
  }

  /**
   * Retirer un collaborateur
   */
  @Delete('current/members/:id')
  async removeMember(
    @CurrentUser('id') userId: string,
    @Param('id') memberId: string,
  ) {
    return await this.workspacesService.removeMember(userId, memberId);
  }

  /**
   * Modifier le rôle d'un membre
   */
  @Patch('current/members/:id')
  async updateMemberRole(
    @CurrentUser('id') userId: string,
    @Param('id') memberId: string,
    @Body() dto: UpdateMemberRoleDto,
  ) {
    return await this.workspacesService.updateMemberRole(userId, memberId, dto);
  }
}
