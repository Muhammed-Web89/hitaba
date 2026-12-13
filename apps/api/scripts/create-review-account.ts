/**
 * Google Play inceleme hesabını (review@hitaba.me) hazır hâle getirir: e-postası doğrulanmış, profili tamamlanmış
 * ve onaylı normal bir kullanıcı. İnceleyici giriş yapınca doğrudan uygulamanın içini görür; hesap hiçbir
 * kullanıcının akışında görünmez (matching.service REVIEW_EMAIL'i dışlar).
 *   REVIEW_PASSWORD=... npm run create-review -w @hitaba/api
 * Var olan hesapta şifre yenilenir, hesap yeniden açılır ve profil onaylı kalır.
 * Aynı şifre Play Console > Uygulama içeriği > Uygulama erişimi bölümüne yazılmalıdır.
 */
import '../src/config/load-env';
import { createPrismaClient } from '../src/prisma/client';
import { hashPassword } from '../src/common/crypto';
import { REVIEW_EMAIL } from '../src/config/production-checks';
import { PROFILE_STEP_ORDER } from '@hitaba/shared';

const password = process.env.REVIEW_PASSWORD ?? '';
if (password.length < 10) {
  console.error('REVIEW_PASSWORD must be at least 10 characters');
  process.exit(1);
}

async function main() {
  const prisma = createPrismaClient();
  const passwordHash = await hashPassword(password);
  const now = new Date();
  const profile = {
    displayName: 'Google Review',
    birthDate: new Date('1995-01-01'),
    country: 'UZ',
    city: 'Tashkent',
    nationality: 'UZ',
    languages: ['uz', 'en'],
    heightCm: 178,
    weightKg: 75,
    maritalStatus: 'NEVER_MARRIED' as const,
    polygamyAnswer: 'PREFER_NOT_TO_SAY' as const,
    aboutMe: 'Test account for the Google Play review team.',
    aboutSpouse: 'Test account for the Google Play review team.',
    acceptedRulesAt: now,
    completedSteps: PROFILE_STEP_ORDER.filter((s) => s !== 'screening'),
    moderationStatus: 'APPROVED' as const,
    submittedAt: now,
    approvedAt: now,
  };
  try {
    const u = await prisma.user.upsert({
      where: { email: REVIEW_EMAIL },
      update: {
        passwordHash,
        passwordChangedAt: now,
        tokenVersion: { increment: 1 },
        emailVerifiedAt: now,
        status: 'APPROVED',
        totpEnabledAt: null,
        totpSecretEnc: null,
        profile: { upsert: { create: profile, update: { moderationStatus: 'APPROVED', approvedAt: now } } },
      },
      create: {
        email: REVIEW_EMAIL,
        emailVerifiedAt: now,
        passwordHash,
        gender: 'MALE',
        role: 'USER',
        status: 'APPROVED',
        profile: { create: profile },
      },
      include: { profile: true },
    });
    console.log(`Review account ready: ${u.email} (status ${u.status}, profile ${u.profile?.moderationStatus})`);
  } finally {
    await prisma.$disconnect();
  }
}

void main();
