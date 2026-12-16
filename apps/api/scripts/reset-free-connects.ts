/**
 * Hediye jetonları (hoş geldin + lansman) geri alır; satın alınan, kanal ödülü ve elle verilen jetonlar kalır.
 * Yeni bakiye = min(bakiye, satın alınan + hediye olmayan bonuslar). Fark PENALTY (note: free_reset) olarak yazılır.
 *   npm run reset-free -w @hitaba/api            # yalnızca sayar
 *   APPLY=1 npm run reset-free -w @hitaba/api    # uygular
 */
import '../src/config/load-env';
import { createPrismaClient } from '../src/prisma/client';
import { REVIEW_EMAIL } from '../src/config/production-checks';

const FREE_NOTES = ['welcome', 'launch_free'];
const apply = process.env.APPLY === '1';
const prisma = createPrismaClient();

async function main() {
  const users = await prisma.user.findMany({
    where: { connectBalance: { gt: 0 }, NOT: { email: REVIEW_EMAIL } },
    select: { id: true, connectBalance: true },
  });
  const plan: { id: string; from: number; to: number }[] = [];
  for (const u of users) {
    const txs = await prisma.connectTx.findMany({ where: { userId: u.id, type: { in: ['PURCHASE', 'BONUS'] } }, select: { type: true, amount: true, note: true } });
    const allowed = txs.filter((t) => !(t.type === 'BONUS' && FREE_NOTES.includes(t.note ?? ''))).reduce((s, t) => s + t.amount, 0);
    const to = Math.max(0, Math.min(u.connectBalance, allowed));
    if (to < u.connectBalance) plan.push({ id: u.id, from: u.connectBalance, to });
  }
  const removed = plan.reduce((s, p) => s + p.from - p.to, 0);
  console.log(`users with balance: ${users.length}; to reset: ${plan.length}; coins removed: ${removed}; kept partially: ${plan.filter((p) => p.to > 0).length}`);
  if (!apply) return;
  let done = 0;
  for (const p of plan) {
    const diff = p.from - p.to;
    await prisma.$transaction(async (tx) => {
      const res = await tx.user.updateMany({ where: { id: p.id, connectBalance: p.from }, data: { connectBalance: p.to } });
      if (res.count === 0) return; // bakiye bu arada değişti: atla
      await tx.connectTx.create({ data: { userId: p.id, amount: -diff, type: 'PENALTY', note: 'free_reset' } });
      done++;
    });
  }
  console.log(`applied: ${done}`);
}

main().finally(() => prisma.$disconnect());
