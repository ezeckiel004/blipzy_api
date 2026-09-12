import { PrismaClient } from '@prisma/client';
import * as bcrypt from 'bcrypt';

const prisma = new PrismaClient();

async function main() {
  const adminEmail = 'kantchiezeckiel@gmail.com'.toLowerCase().trim();
  const rawPassword = 'BlipzyAdmin2026!#';
  const passwordHash = await bcrypt.hash(rawPassword, 12);

  const existing = await prisma.user.findUnique({
    where: { email: adminEmail },
  });

  if (existing) {
    const updated = await prisma.user.update({
      where: { email: adminEmail },
      data: {
        role: 'ADMIN',
        isEmailVerified: true,
        passwordHash,
        name: existing.name || 'Ezeckiel Kantchie (Admin)',
      },
    });
    console.log(`✅ Administrateur existant mis à jour : ${updated.email} (Rôle : ${updated.role})`);
  } else {
    const created = await prisma.user.create({
      data: {
        email: adminEmail,
        name: 'Ezeckiel Kantchie (Admin)',
        role: 'ADMIN',
        plan: 'PRO',
        isEmailVerified: true,
        passwordHash,
      },
    });
    console.log(`✅ Administrateur créé avec succès : ${created.email} (Rôle : ${created.role})`);
  }
}

main()
  .catch((e) => {
    console.error('❌ Erreur lors de la configuration admin :', e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
