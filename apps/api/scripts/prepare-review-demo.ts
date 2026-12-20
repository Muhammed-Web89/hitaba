/**
 * Google Play inceleme hesabına (review@hitaba.me) demo bir sohbet hazırlar. İnceleyici erkek hesapla girer; gerçek
 * bir kadının onayını beklemeden sohbet ekranını, mesaj göndermeyi, şikayet ve engellemeyi deneyebilsin diye:
 *  - review-partner@hitaba.me: onaylı, şifresiz (giriş yapılamaz), kimsenin akışında görünmeyen demo kadın hesabı;
 *  - ikisi arasında karşılıklı beğeni, onaylı eşleşme ve açık bir sohbet (sessizlikten kapanmaz, bkz. chat.service);
 *  - inceleme hesabına birkaç ücretsiz jeton (cüzdan ekranı boş görünmesin).
 * Şifreye dokunmaz; tekrar çalıştırılabilir. Kapanmış ya da silinmiş sohbeti yeniden açar.
 *   npm run review-demo -w @hitaba/api
 */
import '../src/config/load-env';
import { createPrismaClient } from '../src/prisma/client';
import { REVIEW_EMAIL, REVIEW_PARTNER_EMAIL } from '../src/config/production-checks';
import { PROFILE_STEP_ORDER } from '@hitaba/shared';

const REVIEW_CONNECTS = 5;
const WELCOME =
  'Assalomu alaykum! This is a demo conversation prepared for the Google Play review team. ' +
  'You can send messages, report or block this profile, and share a mahram (guardian) contact from the ⋮ menu. ' +
  'No real person reads this chat.';

async function main() {
  const prisma = createPrismaClient();
  const now = new Date();
  try {
    const review = await prisma.user.findUnique({ where: { email: REVIEW_EMAIL } });
    if (!review) throw new Error(`${REVIEW_EMAIL} not found: run create-review first`);

    const partner = await prisma.user.upsert({
      where: { email: REVIEW_PARTNER_EMAIL },
      update: { status: 'APPROVED', profile: { update: { moderationStatus: 'APPROVED' } } },
      create: {
        email: REVIEW_PARTNER_EMAIL,
        emailVerifiedAt: now,
        passwordHash: null,
        gender: 'FEMALE',
        role: 'USER',
        status: 'APPROVED',
        locale: 'en',
        profile: {
          create: {
            displayName: 'Demo (Hitaba)',
            birthDate: new Date('1997-01-01'),
            country: 'UZ',
            city: 'Tashkent',
            nationality: 'UZ',
            languages: ['uz', 'en'],
            heightCm: 162,
            weightKg: 55,
            maritalStatus: 'NEVER_MARRIED',
            polygamyAnswer: 'PREFER_NOT_TO_SAY',
            aboutMe: 'Demo profile for the Google Play review team. No real person uses this account.',
            aboutSpouse: 'Demo profile for the Google Play review team.',
            acceptedRulesAt: now,
            completedSteps: PROFILE_STEP_ORDER.filter((s) => s !== 'screening'),
            moderationStatus: 'APPROVED',
            submittedAt: now,
            approvedAt: now,
          },
        },
      },
    });

    await prisma.like.upsert({
      where: { fromId_toId: { fromId: review.id, toId: partner.id } },
      update: {},
      create: { fromId: review.id, toId: partner.id },
    });
    await prisma.like.upsert({
      where: { fromId_toId: { fromId: partner.id, toId: review.id } },
      update: {},
      create: { fromId: partner.id, toId: review.id },
    });

    const existing = await prisma.match.findFirst({ where: { maleId: review.id, femaleId: partner.id }, include: { chat: true } });
    const match = existing
      ? await prisma.match.update({
          where: { id: existing.id },
          data: { stage: 'CHAT_OPEN', femaleApprovedAt: existing.femaleApprovedAt ?? now, closedAt: null, closedById: null },
        })
      : await prisma.match.create({ data: { maleId: review.id, femaleId: partner.id, stage: 'CHAT_OPEN', femaleApprovedAt: now } });

    const chat = existing?.chat
      ? await prisma.chat.update({
          where: { id: existing.chat.id },
          data: { status: 'ACTIVE', pausedReason: null, closeReason: null, closedAt: null, closedById: null, lastActivityAt: now },
        })
      : await prisma.chat.create({ data: { matchId: match.id, openedById: review.id, connectSpent: 0, lastActivityAt: now } });

    if (!(await prisma.message.count({ where: { chatId: chat.id } }))) {
      await prisma.message.create({ data: { chatId: chat.id, kind: 'SYSTEM', text: 'chat_opened' } });
      await prisma.message.create({ data: { chatId: chat.id, senderId: partner.id, text: WELCOME } });
    }

    const balance = (await prisma.user.findUniqueOrThrow({ where: { id: review.id } })).connectBalance;
    if (balance < REVIEW_CONNECTS) {
      const add = REVIEW_CONNECTS - balance;
      await prisma.$transaction([
        prisma.user.update({ where: { id: review.id }, data: { connectBalance: { increment: add } } }),
        prisma.connectTx.create({ data: { userId: review.id, amount: add, type: 'BONUS', note: 'play_review' } }),
      ]);
    }

    console.log(`Review demo ready: chat ${chat.id} (${chat.status}), review connects ≥ ${REVIEW_CONNECTS}`);
  } finally {
    await prisma.$disconnect();
  }
}

void main();
